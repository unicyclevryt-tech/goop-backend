// More Goop Chat extras for signed-in members:
//   game save backups, game tournaments with brackets, custom emoji per club, chat preferences (read receipts),
//   the daily coin wheel, trading shop items with friends, the coin leaderboard and richest-player badge,
//   movie nights, the Goop radio, shared manga reading lists and the staff analytics page.
//
//   GET  save-backup                          -> {data, time} | {data:null}
//   POST save-backup      {data}              -> {time}           JSON text, up to 400 KB
//   GET  tournaments                          -> {tournaments:[...], games}
//   POST tournament-create {name, game, size} -> {id}
//   POST tournament-join  {id, leave?}        -> {joined}
//   POST tournament-start {id}                -> {ok}             host or staff
//   POST tournament-report {id, round, match, winner} -> {done?, pending?}
//   POST tournament-delete {id}               -> {ok}             host (before it starts) or staff
//   POST club-emoji       {club, name, image, remove?} -> {name}
//   GET  prefs / POST prefs {receipts}        -> {receipts}
//   GET  wheel / POST wheel                   -> {spunToday, prize?, segments, index?}
//   GET  trades                               -> {incoming, outgoing}
//   POST trade-offer      {to, give, want?, coins?} -> {id}
//   POST trade-answer     {id, accept}        -> {ok}
//   GET  coin-leaderboard                     -> {top:[{label,handle,coins}], me:{rank,coins}, richest}
//   GET  movie-nights / POST movie-night {title, details?, starts, link?, remove?} / POST movie-night-rsvp {event, going}
//   GET  radio / POST radio-request {videoId,title,artist} / POST radio-duration {id,duration} / POST radio-skip {id}
//   POST manga-list-share {name, items:[{id,title}]} -> {code}     (GET /api/manga-list/<code> is public, in server.mjs)
//   GET  analytics                            -> staff only: activity by hour and day, top games, members
import { randomUUID } from 'node:crypto';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, logCoins, ITEMS } from './economy.mjs';
import { postAsGoop } from './hundred.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);
const str = (v, n) => typeof v === 'string' && v.length && v.length <= n ? v : fail(400, 'Invalid input.');
const coinsOf = async uid => Number((await one('SELECT coins FROM wallets WHERE uid=?', uid))?.coins || 0);
const byItem = Object.fromEntries(ITEMS.map(i => [i.id, i]));
async function setting(key, fallback) { const r = await one('SELECT value FROM site_settings WHERE key=?', key); try { return r ? JSON.parse(r.value) : fallback; } catch { return fallback; } }
async function saveSetting(key, value) { await run('INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)); }
async function userBy(nameOrId) {
  const v = String(nameOrId || '').trim().replace(/^@/, '').slice(0, 80);
  return v ? await one('SELECT id,label,handle FROM users WHERE id=? OR handle=?', v, v.toLowerCase()) : null;
}

// ---------- Activity counts for the staff analytics page (no personal data: just totals per hour) ----------
export async function countActivity(kind) {
  const now = Date.now();
  await run('INSERT INTO activity_hours(day,hour,kind,n) VALUES(?,?,?,1) ON CONFLICT(day,hour,kind) DO UPDATE SET n=n+1', today(), Math.floor((now % DAY) / HOUR), kind);
}
export async function countActivityNow(kind) { try { await withStore(true, () => countActivity(kind)); } catch {} }
async function analytics(u) {
  if (!permissions(u.staff || 0).reports) fail(403, 'Staff only.');
  const since = today() - 13;
  const rows = await all('SELECT day,hour,kind,n FROM activity_hours WHERE day>=?', since);
  await run('DELETE FROM activity_hours WHERE day<?', today() - 60);
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, msgs: 0, plays: 0 }));
  const days = Array.from({ length: 14 }, (_, i) => ({ day: since + i, msgs: 0, plays: 0, joins: 0 }));
  for (const r of rows) {
    const d = days[Number(r.day) - since], n = Number(r.n), k = r.kind === 'msg' ? 'msgs' : r.kind === 'play' ? 'plays' : r.kind === 'join' ? 'joins' : null;
    if (!k) continue;
    if (d) d[k] += n;
    if (k !== 'joins' && Number(r.day) >= today() - 6) hours[Number(r.hour)][k] += n;
  }
  let topGames = [];
  try { topGames = (await all('SELECT source,name,sum(plays) AS n FROM game_plays WHERE day>=? GROUP BY source,name ORDER BY n DESC LIMIT 10', today() - 6)).map(r => ({ source: r.source, name: r.name, plays: Number(r.n) })); } catch {}
  const members = Number((await one('SELECT count(*) AS n FROM users')).n);
  const activeToday = Number((await one('SELECT count(*) AS n FROM user_activity WHERE day=?', today())).n);
  const activeWeek = Number((await one('SELECT count(DISTINCT uid) AS n FROM user_activity WHERE day>=?', today() - 6)).n);
  return { hours, days: days.map(d => ({ ...d, date: new Date(d.day * DAY).toISOString().slice(0, 10) })), topGames, members, activeToday, activeWeek };
}

// ---------- Game save backups ----------
async function saveBackup(u, d) {
  rate('save-backup:' + u.id, 20, HOUR);
  if (typeof d.data !== 'string' || !d.data.length) fail(400, 'Nothing to back up.');
  if (d.data.length > 400000) fail(413, 'That backup is too big (the limit is 400 KB).');
  try { const v = JSON.parse(d.data); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; } catch { fail(400, 'Backups must be JSON.'); }
  const time = Date.now();
  await run('INSERT INTO save_backups(uid,data,time) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET data=excluded.data,time=excluded.time', u.id, d.data, time);
  return { time };
}

// ---------- Tournaments with brackets (for the online games) ----------
const T_GAMES = { chess: 'Chess', connect4: 'Connect 4', checkers: 'Checkers', tictactoe: 'Tic-Tac-Toe', battleship: 'Battleship', mancala: 'Mancala', dots: 'Dots and boxes', other: 'Any game' };
const PRIZE = [150, 50], BIG_PRIZE = [500, 200];
function buildBracket(players) {
  const list = [...players].sort(() => Math.random() - .5);
  let size = 2; while (size < list.length) size *= 2;
  const half = size / 2, rounds = [];
  rounds.push(Array.from({ length: half }, (_, i) => ({ a: list[i] || null, b: list[i + half] || null, w: null, claim: null })));
  for (let n = half / 2; n >= 1; n /= 2) rounds.push(Array.from({ length: n }, () => ({ a: null, b: null, w: null, claim: null })));
  settle(rounds);
  return rounds;
}
// Byes win straight away, and winners move up to the next round.
function settle(rounds) {
  for (let r = 0; r < rounds.length; r++) {
    rounds[r].forEach((m, i) => {
      if (!m.w && r === 0 && m.a && !m.b) m.w = m.a;
      if (m.w && rounds[r + 1]) { const next = rounds[r + 1][Math.floor(i / 2)]; next[i % 2 ? 'b' : 'a'] = m.w; }
    });
  }
}
async function tournamentList(u) {
  const rows = await all("SELECT * FROM tournaments WHERE status<>'done' OR created>? ORDER BY status='done', created DESC LIMIT 30", Date.now() - 14 * DAY);
  const ids = new Set();
  const players = {};
  for (const t of rows) { players[t.id] = (await all('SELECT uid FROM tourney_players WHERE tid=? ORDER BY time', t.id)).map(r => r.uid); players[t.id].forEach(x => ids.add(x)); ids.add(t.owner); }
  const names = {};
  if (ids.size) for (const r of await all(`SELECT id,label,handle FROM users WHERE id IN (${[...ids].map(() => '?').join(',')})`, ...ids)) names[r.id] = { label: r.label, handle: r.handle };
  const staff = permissions(u.staff || 0).kick;
  const big = new Set((await all('SELECT tid FROM tourney_big')).map(r => r.tid));
  return {
    games: T_GAMES, prize: PRIZE, bigPrize: BIG_PRIZE, staff,
    tournaments: rows.map(t => ({ id: t.id, big: big.has(t.id), name: t.name, game: t.game, gameLabel: T_GAMES[t.game] || t.game, size: Number(t.size), status: t.status, created: Number(t.created),
      host: names[t.owner]?.label || 'Someone', mine: t.owner === u.id, canManage: t.owner === u.id || staff, joined: players[t.id].includes(u.id),
      players: players[t.id].map(id => ({ id, ...(names[id] || { label: 'Someone' }) })), bracket: t.bracket ? JSON.parse(t.bracket) : null, winner: t.winner ? names[t.winner]?.label || 'Someone' : null })),
    names, me: u.id,
  };
}
async function tournament(id) { const t = await one('SELECT * FROM tournaments WHERE id=?', str(id, 20)); if (!t) fail(404, 'That tournament is gone.'); return t; }
async function tournamentPost(action, u, d) {
  const staff = permissions(u.staff || 0).kick;
  if (action === 'tournament-create') {
    rate('tourney-create:' + u.id, 3, DAY);
    if (u.muted > Date.now()) fail(403, 'You cannot do that while muted.');
    const name = clean(d.name, 'name', 40);
    if (!T_GAMES[d.game]) fail(400, 'Pick a game.');
    const size = Number(d.size); if (![4, 8, 16].includes(size)) fail(400, 'Pick 4, 8 or 16 players.');
    if (Number((await one("SELECT count(*) AS n FROM tournaments WHERE owner=? AND status<>'done'", u.id)).n) >= 1 && !staff) fail(409, 'Finish your other tournament first.');
    if (Number((await one("SELECT count(*) AS n FROM tournaments WHERE status<>'done'")).n) >= 30) fail(409, 'There are lots of tournaments going already. Join one!');
    const id = shortId();
    await run("INSERT INTO tournaments(id,name,game,owner,size,status,created) VALUES(?,?,?,?,?,'open',?)", id, name, d.game, u.id, size, Date.now());
    await run('INSERT INTO tourney_players(tid,uid,time) VALUES(?,?,?)', id, u.id, Date.now());
    if (d.big && staff) { await run('INSERT OR IGNORE INTO tourney_big(tid) VALUES(?)', id); await postAsGoop('A big tournament just opened: ' + name + ' (' + T_GAMES[d.game] + ', ' + size + ' players). The winner gets ' + BIG_PRIZE[0] + ' coins! Join it in Community, then Tournaments.'); }
    await run("DELETE FROM tourney_players WHERE tid IN (SELECT id FROM tournaments WHERE status='done' AND created<?)", Date.now() - 30 * DAY);
    await run("DELETE FROM tournaments WHERE status='done' AND created<?", Date.now() - 30 * DAY);
    return { id };
  }
  const t = await tournament(d.id);
  if (action === 'tournament-join') {
    if (t.status !== 'open') fail(409, 'This tournament has already started.');
    if (d.leave) { if (t.owner === u.id) fail(400, 'You are hosting it. Delete it instead.'); await run('DELETE FROM tourney_players WHERE tid=? AND uid=?', t.id, u.id); return { joined: false }; }
    if (Number((await one('SELECT count(*) AS n FROM tourney_players WHERE tid=?', t.id)).n) >= Number(t.size)) fail(409, 'This tournament is full.');
    await run('INSERT OR IGNORE INTO tourney_players(tid,uid,time) VALUES(?,?,?)', t.id, u.id, Date.now());
    return { joined: true };
  }
  if (action === 'tournament-delete') {
    if (!(staff || (t.owner === u.id && t.status === 'open'))) fail(403, 'Only the host can delete it before it starts.');
    await run('DELETE FROM tourney_players WHERE tid=?', t.id); await run('DELETE FROM tournaments WHERE id=?', t.id);
    return { ok: true };
  }
  if (action === 'tournament-start') {
    if (t.owner !== u.id && !staff) fail(403, 'Only the host can start it.');
    if (t.status !== 'open') fail(409, 'It has already started.');
    const players = (await all('SELECT uid FROM tourney_players WHERE tid=?', t.id)).map(r => r.uid);
    if (players.length < 2) fail(400, 'You need at least 2 players.');
    const rounds = buildBracket(players);
    await run("UPDATE tournaments SET status='running',bracket=?,starts=? WHERE id=?", JSON.stringify(rounds), Date.now(), t.id);
    return { ok: true };
  }
  if (action === 'tournament-report') {
    if (t.status !== 'running') fail(409, 'This tournament is not running.');
    rate('tourney-report:' + u.id, 30);
    const rounds = JSON.parse(t.bracket), m = rounds[Number(d.round)]?.[Number(d.match)];
    if (!m || !m.a || !m.b) fail(400, 'That match is not ready yet.');
    if (m.w) fail(409, 'That match already has a winner.');
    if (d.winner !== m.a && d.winner !== m.b) fail(400, 'Pick one of the two players.');
    const player = u.id === m.a || u.id === m.b, manager = staff || (t.owner === u.id && !player);
    // The loser saying "I lost" is enough. A player saying "I won" needs the other player (or the host) to agree.
    if (!manager && !player) fail(403, 'Only the two players or the host can report this match.');
    if (player && !manager && d.winner === u.id && m.claim !== d.winner) { m.claim = u.id; await run('UPDATE tournaments SET bracket=? WHERE id=?', JSON.stringify(rounds), t.id); return { pending: true }; }
    m.w = d.winner; m.claim = null;
    settle(rounds);
    const final = rounds.at(-1)[0];
    if (final.w) {
      const count = Number((await one('SELECT count(*) AS n FROM tourney_players WHERE tid=?', t.id)).n);
      await run("UPDATE tournaments SET status='done',bracket=?,winner=? WHERE id=?", JSON.stringify(rounds), final.w, t.id);
      // Prizes when at least 4 played, and at most one first prize a day per person.
      if (count >= 4) {
        const runner = final.a === final.w ? final.b : final.a, isBig = !!(await one('SELECT 1 FROM tourney_big WHERE tid=?', t.id)), prize = isBig ? BIG_PRIZE : PRIZE;
        if (await run('INSERT OR IGNORE INTO tourney_wins(uid,day) VALUES(?,?)', final.w, today()) || isBig) await add(final.w, prize[0], 'Won a tournament');
        if (runner) await add(runner, prize[1], 'Tournament runner-up');
        // Results go to Goop chat (and Discord, when the chat is linked to it).
        const label = async id => (await one('SELECT label FROM users WHERE id=?', id))?.label || 'Someone';
        await postAsGoop('Tournament results: ' + await label(final.w) + ' won ' + t.name + ' (' + (T_GAMES[t.game] || t.game) + ')' + (runner ? ', with ' + await label(runner) + ' in second place' : '') + '. Congrats!');
      }
      return { done: true, winner: final.w };
    }
    await run('UPDATE tournaments SET bracket=? WHERE id=?', JSON.stringify(rounds), t.id);
    return { ok: true };
  }
  return undefined;
}

// ---------- Custom emoji per club (the club's owner adds them; everyone sees them in chat) ----------
const isPicture = (type, b) => type === 'image/png' ? b[0] === 0x89 && b[1] === 0x50 : type === 'image/gif' ? b.subarray(0, 3).toString() === 'GIF' : type === 'image/webp' ? b.subarray(8, 12).toString() === 'WEBP' : false;
async function clubEmoji(u, d) {
  const c = await one('SELECT id,name,owner FROM clubs WHERE id=?', str(d.club, 20));
  if (!c) fail(404, 'That club no longer exists.');
  if (c.owner !== u.id && !permissions(u.staff || 0).manage) fail(403, 'Only the club owner can change its emoji.');
  const tag = (String(c.name).toLowerCase().replace(/[^a-z0-9]/g, '') || 'club').slice(0, 8);
  const short = typeof d.name === 'string' && /^[a-z0-9_]{2,14}$/.test(d.name) ? d.name : fail(400, 'Use 2–14 lowercase letters, numbers or underscores.');
  const name = (tag + '_' + short).slice(0, 24);
  if (d.remove) { await run('DELETE FROM emojis WHERE name=? AND name IN (SELECT name FROM club_emojis WHERE club=?)', name, c.id); await run('DELETE FROM club_emojis WHERE name=? AND club=?', name, c.id); return { name }; }
  const m = typeof d.image === 'string' && d.image.match(/^data:(image\/(?:png|webp|gif));base64,([A-Za-z0-9+/=]{20,})$/);
  if (!m) fail(400, 'Use a PNG, WebP or GIF picture.');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > 50000 || !isPicture(m[1], bytes)) fail(400, 'Emoji pictures must be under 50 KB.');
  const taken = await one('SELECT e.name,c.club FROM emojis e LEFT JOIN club_emojis c ON c.name=e.name WHERE e.name=?', name);
  if (taken && taken.club !== c.id) fail(409, 'That emoji name is taken.');
  if (!taken && Number((await one('SELECT count(*) AS n FROM club_emojis WHERE club=?', c.id)).n) >= 20) fail(409, 'A club can have up to 20 emoji.');
  await run('INSERT INTO emojis(name,type,data,by_user,time) VALUES(?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET type=excluded.type,data=excluded.data', name, m[1], m[2], u.id, Date.now());
  await run('INSERT OR IGNORE INTO club_emojis(name,club) VALUES(?,?)', name, c.id);
  return { name };
}
export async function clubEmojiNames(club) { return (await all('SELECT name FROM club_emojis WHERE club=? ORDER BY name', club)).map(r => r.name); }

// ---------- Preferences ----------
export async function receiptsOff(uid) { return !!(await one("SELECT 1 FROM user_prefs WHERE uid=? AND key='receipts' AND value='off'", uid)); }

// ---------- Daily coin wheel ----------
const SEGMENTS = [{ coins: 5, w: 30 }, { coins: 10, w: 25 }, { coins: 20, w: 18 }, { coins: 35, w: 12 }, { coins: 50, w: 8 }, { coins: 100, w: 4 }, { item: true, w: 3 }];
const segmentLabels = () => SEGMENTS.map(s => s.item ? 'Shop item' : s.coins + ' coins');
async function wheel(u, spin) {
  const done = await one('SELECT prize FROM wheel_spins WHERE uid=? AND day=?', u.id, today());
  if (!spin) return { spunToday: !!done, prize: done ? JSON.parse(done.prize) : null, segments: segmentLabels(), nextAt: (today() + 1) * DAY };
  if (done) fail(409, 'You already spun today. Come back tomorrow!');
  let roll = Math.random() * SEGMENTS.reduce((a, s) => a + s.w, 0), index = 0;
  for (; index < SEGMENTS.length - 1; index++) { roll -= SEGMENTS[index].w; if (roll < 0) break; }
  let prize = { coins: SEGMENTS[index].coins };
  if (SEGMENTS[index].item) {
    const owned = new Set((await all('SELECT item FROM owned_items WHERE uid=?', u.id)).map(r => r.item));
    const pool = ITEMS.filter(i => !i.level && !i.season && i.price > 0 && i.price <= 200 && !owned.has(i.id));
    const it = pool[Math.floor(Math.random() * pool.length)];
    if (it) { await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, it.id, Date.now()); prize = { item: it.id, name: it.name }; }
    else prize = { coins: 50 };
  }
  if (prize.coins) await add(u.id, prize.coins, 'Daily wheel');
  await run('INSERT INTO wheel_spins(uid,day,prize) VALUES(?,?,?)', u.id, today(), JSON.stringify(prize));
  await run('DELETE FROM wheel_spins WHERE day<?', today() - 7);
  return { spunToday: true, prize, index, segments: segmentLabels(), coins: await coinsOf(u.id), nextAt: (today() + 1) * DAY };
}

// ---------- Trading shop items between friends ----------
const tradable = id => { const i = byItem[id]; return i && !i.level ? i : null; };
async function areFriends(a, b) { return !!(await one("SELECT 1 FROM friends WHERE status='friends' AND ((a=? AND b=?) OR (a=? AND b=?))", a, b, b, a)); }
async function ownsItem(uid, id) { return !!(await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', uid, id)); }
async function takeOff(uid, item) {
  const i = byItem[item]; if (!i) return;
  if (i.kind === 'theme') await run('UPDATE profile_themes SET item=NULL WHERE uid=? AND item=?', uid, item);
  else await run(`UPDATE cosmetics SET ${i.kind}=NULL WHERE uid=? AND ${i.kind}=?`, uid, item);
}
async function trades(u) {
  await run("UPDATE trade_offers SET status='expired' WHERE status='open' AND time<?", Date.now() - 7 * DAY);
  const q = (col, other) => all(`SELECT t.id,t.give,t.want,t.coins,t.status,t.time,x.label,x.handle FROM trade_offers t JOIN users x ON x.id=t.${other} WHERE t.${col}=? AND t.time>? ORDER BY t.status='open' DESC,t.time DESC LIMIT 30`, u.id, Date.now() - 30 * DAY);
  const shape = r => ({ id: r.id, give: { id: r.give, name: byItem[r.give]?.name || r.give }, want: r.want ? { id: r.want, name: byItem[r.want]?.name || r.want } : null, coins: Number(r.coins), status: r.status, time: Number(r.time), label: r.label, handle: r.handle });
  return { incoming: (await q('recipient', 'sender')).map(shape), outgoing: (await q('sender', 'recipient')).map(shape) };
}
async function tradeOffer(u, d) {
  rate('trade:' + u.id, 15, HOUR);
  if (u.muted > Date.now()) fail(403, 'You cannot trade while muted.');
  const to = await userBy(d.to); if (!to) fail(404, 'No account has that name.');
  if (to.id === u.id) fail(400, 'Pick a friend, not yourself.');
  if (!await areFriends(u.id, to.id)) fail(403, 'You can only trade with friends.');
  const give = tradable(d.give); if (!give) fail(400, 'Pick one of your shop items. Level rewards can’t be traded.');
  if (!await ownsItem(u.id, give.id)) fail(400, 'You don’t own that item.');
  if (await ownsItem(to.id, give.id)) fail(409, to.label + ' already has that item.');
  let want = null;
  if (d.want) { want = tradable(d.want); if (!want) fail(400, 'That item can’t be traded.'); if (!await ownsItem(to.id, want.id)) fail(400, to.label + ' doesn’t own that item.'); }
  const coins = Number(d.coins || 0); if (!Number.isInteger(coins) || coins < 0 || coins > 1000) fail(400, 'Add 0 to 1000 coins.');
  if (coins > await coinsOf(u.id)) fail(400, 'You don’t have that many coins.');
  if (Number((await one("SELECT count(*) AS n FROM trade_offers WHERE sender=? AND status='open'", u.id)).n) >= 10) fail(409, 'You have 10 open offers already.');
  const id = shortId();
  await run("INSERT INTO trade_offers(id,sender,recipient,give,want,coins,status,time) VALUES(?,?,?,?,?,?,'open',?)", id, u.id, to.id, give.id, want?.id || null, coins, Date.now());
  return { id };
}
async function tradeAnswer(u, d) {
  const t = await one("SELECT * FROM trade_offers WHERE id=? AND status='open'", str(d.id, 20));
  if (!t) fail(404, 'That offer is gone.');
  if (d.cancel) { if (t.sender !== u.id) fail(403, 'Not your offer.'); await run("UPDATE trade_offers SET status='cancelled' WHERE id=?", t.id); return { ok: true }; }
  if (t.recipient !== u.id) fail(403, 'That offer is not for you.');
  if (!d.accept) { await run("UPDATE trade_offers SET status='declined' WHERE id=?", t.id); return { ok: true }; }
  if (Date.now() - Number(t.time) > 7 * DAY) { await run("UPDATE trade_offers SET status='expired' WHERE id=?", t.id); fail(410, 'That offer expired.'); }
  // Check everything again: items or coins may have moved since the offer was made.
  if (!await ownsItem(t.sender, t.give)) fail(409, 'They no longer have that item.');
  if (await ownsItem(u.id, t.give)) fail(409, 'You already have that item.');
  if (t.want && !await ownsItem(u.id, t.want)) fail(409, 'You no longer have the item they wanted.');
  if (t.want && await ownsItem(t.sender, t.want)) fail(409, 'They already have the item they asked for.');
  if (Number(t.coins) > await coinsOf(t.sender)) fail(409, 'They no longer have enough coins.');
  await takeOff(t.sender, t.give);
  await run('UPDATE owned_items SET uid=?,time=? WHERE uid=? AND item=?', u.id, Date.now(), t.sender, t.give);
  if (t.want) { await takeOff(u.id, t.want); await run('UPDATE owned_items SET uid=?,time=? WHERE uid=? AND item=?', t.sender, Date.now(), u.id, t.want); }
  if (Number(t.coins)) { await run('UPDATE wallets SET coins=coins-? WHERE uid=?', Number(t.coins), t.sender); await logCoins(t.sender, -Number(t.coins), 'Trade'); await add(u.id, Number(t.coins), 'Trade'); }
  await run("UPDATE trade_offers SET status='done' WHERE id=?", t.id);
  await run("UPDATE trade_offers SET status='cancelled' WHERE status='open' AND id<>? AND ((sender=? AND give=?) OR (sender=? AND give=?))", t.id, t.sender, t.give, u.id, t.want || '');
  return { ok: true };
}

// ---------- Coin leaderboard and the weekly richest-player badge ----------
async function richest() {
  const week = weekOf(today()), r = await setting('richest', null);
  if (r && r.week === week) return r.uid;
  const top = await one('SELECT uid FROM wallets WHERE coins>0 ORDER BY coins DESC LIMIT 1');
  await saveSetting('richest', { week, uid: top?.uid || null });
  return top?.uid || null;
}
export async function isRichest(uid) { try { return (await richest()) === uid; } catch { return false; } }
async function coinBoard(u) {
  const top = await all('SELECT w.coins,x.label,x.handle,x.id FROM wallets w JOIN users x ON x.id=w.uid WHERE w.coins>0 ORDER BY w.coins DESC LIMIT 10');
  const mine = await coinsOf(u.id);
  const rank = Number((await one('SELECT count(*) AS n FROM wallets WHERE coins>?', mine)).n) + 1;
  const rich = await richest();
  return { top: top.map(r => ({ label: r.label, handle: r.handle, coins: Number(r.coins), richest: r.id === rich })), me: { coins: mine, rank }, richest: rich ? (await one('SELECT label FROM users WHERE id=?', rich))?.label || null : null };
}

// ---------- Movie nights (staff schedule them; everyone who RSVPs gets a reminder 10 minutes before) ----------
async function movieNights(u) {
  const rows = await all(`SELECT e.id,e.title,e.details,e.starts,k.link,x.label AS host,(SELECT count(*) FROM event_rsvps r WHERE r.event_id=e.id) AS going,
    EXISTS(SELECT 1 FROM event_rsvps r WHERE r.event_id=e.id AND r.uid=?) AS mine
    FROM events e JOIN event_kinds k ON k.event_id=e.id AND k.kind='movie' LEFT JOIN users x ON x.id=e.by_user WHERE e.starts>? ORDER BY e.starts LIMIT 30`, u.id, Date.now() - 4 * HOUR);
  return { nights: rows.map(r => ({ id: r.id, title: r.title, details: r.details || '', starts: Number(r.starts), link: r.link || '', host: r.host || 'Staff', going: Number(r.going), mine: !!r.mine })), canCreate: !!permissions(u.staff || 0).kick };
}
async function movieNight(u, d) {
  if (!permissions(u.staff || 0).kick) fail(403, 'Moderators and above can schedule movie nights.');
  if (d.remove) {
    const id = str(d.remove, 40);
    await run('DELETE FROM event_rsvps WHERE event_id=?', id); await run('DELETE FROM event_kinds WHERE event_id=?', id); await run('DELETE FROM events WHERE id=?', id);
    await run('DELETE FROM reminders WHERE id LIKE ?', 'mn' + id.slice(0, 8) + '%');
    return { ok: true };
  }
  const title = clean(d.title, 'message', 80), details = d.details ? clean(d.details, 'message', 400) : '';
  const starts = Number(d.starts);
  if (!Number.isFinite(starts) || starts < Date.now() - HOUR || starts > Date.now() + 120 * DAY) fail(400, 'Pick a time within the next 4 months.');
  const link = d.link ? clean(String(d.link), 'message', 120) : '';
  if (Number((await one('SELECT count(*) AS n FROM events WHERE starts>?', Date.now())).n) >= 50) fail(409, 'There are already 50 upcoming events.');
  const id = shortId();
  await run('INSERT INTO events(id,title,details,starts,by_user,time) VALUES(?,?,?,?,?,?)', id, 'Movie night: ' + title, details, starts, u.id, Date.now());
  await run("INSERT INTO event_kinds(event_id,kind,link) VALUES(?,'movie',?)", id, link || null);
  await run('INSERT OR IGNORE INTO event_rsvps(event_id,uid,time) VALUES(?,?,?)', id, u.id, Date.now());
  return { id };
}
async function movieRsvp(u, d) {
  rate('rsvp:' + u.id, 30);
  const ev = await one("SELECT e.id,e.title,e.starts FROM events e JOIN event_kinds k ON k.event_id=e.id AND k.kind='movie' WHERE e.id=?", str(d.event, 40));
  if (!ev) fail(404, 'That movie night is gone.');
  const rid = 'mn' + ev.id.slice(0, 8) + u.id.replace(/[^a-z0-9]/gi, '').slice(0, 10);
  if (d.going === false) { await run('DELETE FROM event_rsvps WHERE event_id=? AND uid=?', ev.id, u.id); await run('DELETE FROM reminders WHERE id=? AND uid=?', rid, u.id); return { going: false }; }
  await run('INSERT OR IGNORE INTO event_rsvps(event_id,uid,time) VALUES(?,?,?)', ev.id, u.id, Date.now());
  const at = Number(ev.starts) - 10 * 60000;
  if (at > Date.now()) await run('INSERT OR REPLACE INTO reminders(id,uid,text,at) VALUES(?,?,?,?)', rid, u.id, ev.title + ' starts in 10 minutes', at);
  return { going: true, reminder: at > Date.now() ? at : null };
}

// ---------- Goop radio: one shared station; songs play from YouTube in everyone's Goop Music at the same time ----------
const RADIO_QUEUE = 30;
async function radioState() {
  const s = await setting('radio', { now: null, queue: [], history: [] });
  s.queue ||= []; s.history ||= [];
  return s;
}
function radioDue(now) { if (!now) return true; const end = now.duration ? now.startedAt + now.duration * 1000 + 3000 : now.startedAt + 8 * 60000; return Date.now() > end; }
async function radioAdvance(s) {
  if (s.now) s.history = [{ title: s.now.title, artist: s.now.artist, byLabel: s.now.byLabel }, ...s.history].slice(0, 10);
  const next = s.queue.shift();
  s.now = next ? { ...next, startedAt: Date.now() + 1500, duration: null, skips: [] } : null;
  await saveSetting('radio', s);
  return s;
}
async function radio() {
  let s = await radioState();
  if (s.now && radioDue(s.now)) s = await radioAdvance(s);
  return { now: s.now ? { id: s.now.id, videoId: s.now.videoId, title: s.now.title, artist: s.now.artist, byLabel: s.now.byLabel, startedAt: s.now.startedAt, duration: s.now.duration } : null,
    queue: s.queue.slice(0, 15).map(q => ({ id: q.id, title: q.title, artist: q.artist, byLabel: q.byLabel })), history: s.history, serverTime: Date.now() };
}
async function radioPost(action, u, d) {
  let s = await radioState();
  if (action === 'radio-request') {
    rate('radio:' + u.id, 4, 600000);
    if (u.muted > Date.now()) fail(403, 'You cannot request songs while muted.');
    const videoId = typeof d.videoId === 'string' && /^[\w-]{11}$/.test(d.videoId) ? d.videoId : fail(400, 'Play the song in Goop Music first, then request it.');
    const title = clean(String(d.title || 'Untitled').slice(0, 100), 'message', 100), artist = d.artist ? clean(String(d.artist).slice(0, 60), 'name', 60) : '';
    if (s.queue.length >= RADIO_QUEUE) fail(409, 'The radio queue is full. Try again in a bit.');
    if (s.queue.filter(q => q.by === u.id).length >= 2) fail(409, 'You have 2 songs waiting already.');
    if (s.queue.some(q => q.videoId === videoId) || s.now?.videoId === videoId) fail(409, 'That song is already on the radio.');
    s.queue.push({ id: shortId(), videoId, title, artist, by: u.id, byLabel: u.label });
    if (!s.now || radioDue(s.now)) s = await radioAdvance(s); else await saveSetting('radio', s);
    return radio();
  }
  if (action === 'radio-duration') {
    const n = Number(d.duration);
    if (s.now && s.now.id === d.id && !s.now.duration && Number.isFinite(n) && n > 5 && n < 1800) { s.now.duration = Math.round(n); await saveSetting('radio', s); }
    return { ok: true };
  }
  if (action === 'radio-skip') {
    if (!s.now || s.now.id !== d.id) return radio();
    const staff = permissions(u.staff || 0).timeout;
    s.now.skips = [...new Set([...(s.now.skips || []), u.id])];
    // Staff and whoever asked for the song can skip it; otherwise it takes 3 listeners.
    if (staff || s.now.by === u.id || s.now.skips.length >= 3) s = await radioAdvance(s); else await saveSetting('radio', s);
    return { ...await radio(), skipVotes: s.now?.id === d.id ? s.now.skips.length : 0 };
  }
  return undefined;
}

// ---------- Shared manga reading lists ----------
async function shareMangaList(u, d) {
  rate('manga-list:' + u.id, 10, HOUR);
  const name = clean(d.name, 'name', 40);
  if (!Array.isArray(d.items) || !d.items.length || d.items.length > 100) fail(400, 'A reading list needs 1 to 100 manga.');
  const items = d.items.map(x => x && typeof x === 'object' && (typeof x.id === 'string' || typeof x.id === 'number') && typeof x.title === 'string'
    ? { id: String(x.id).slice(0, 120), title: x.title.slice(0, 120), ...(typeof x.type === 'string' ? { type: x.type.slice(0, 20) } : {}) } : null).filter(Boolean);
  if (!items.length) fail(400, 'A reading list needs 1 to 100 manga.');
  const code = randomUUID().replace(/-/g, '').slice(0, 8);
  await run('INSERT INTO manga_lists(code,owner,name,items,time) VALUES(?,?,?,?,?)', code, u.id, name, JSON.stringify(items), Date.now());
  await run('DELETE FROM manga_lists WHERE time<?', Date.now() - 180 * DAY);
  return { code };
}
export async function sharedMangaList(code) {
  if (!/^[a-f0-9]{8}$/.test(code)) fail(404, 'No reading list has that code.');
  return withStore(false, async () => {
    const r = await one('SELECT m.name,m.items,m.time,u.label FROM manga_lists m LEFT JOIN users u ON u.id=m.owner WHERE m.code=?', code);
    if (!r) fail(404, 'No reading list has that code.');
    return { name: r.name, by: r.label || 'Someone', time: Number(r.time), items: JSON.parse(r.items) };
  });
}

// ---------- Routing ----------
export async function moreGet(action, u) {
  if (action === 'save-backup') { const r = await one('SELECT data,time FROM save_backups WHERE uid=?', u.id); return r ? { data: r.data, time: Number(r.time) } : { data: null }; }
  if (action === 'tournaments') return tournamentList(u);
  if (action === 'prefs') return { receipts: await receiptsOff(u.id) ? 'off' : 'on' };
  if (action === 'wheel') return wheel(u, false);
  if (action === 'trades') return trades(u);
  if (action === 'coin-leaderboard') return coinBoard(u);
  if (action === 'movie-nights') return movieNights(u);
  if (action === 'radio') return radio();
  if (action === 'analytics') return analytics(u);
  if (/^club-emoji\/[\w-]{1,20}$/.test(action)) return { emojis: await clubEmojiNames(action.slice(11)) };
  return undefined;
}
export async function morePost(action, u, d) {
  if (action === 'save-backup') return saveBackup(u, d);
  if (action.startsWith('tournament-')) return tournamentPost(action, u, d);
  if (action === 'club-emoji') return clubEmoji(u, d);
  if (action === 'prefs') {
    if (!['on', 'off'].includes(d.receipts)) fail(400, 'Choose on or off.');
    await run("INSERT INTO user_prefs(uid,key,value) VALUES(?,'receipts',?) ON CONFLICT(uid,key) DO UPDATE SET value=excluded.value", u.id, d.receipts);
    return { receipts: d.receipts };
  }
  if (action === 'wheel') { rate('wheel:' + u.id, 10); return wheel(u, true); }
  if (action === 'trade-offer') return tradeOffer(u, d);
  if (action === 'trade-answer') return tradeAnswer(u, d);
  if (action === 'movie-night') return movieNight(u, d);
  if (action === 'movie-night-rsvp') return movieRsvp(u, d);
  if (action.startsWith('radio-')) return radioPost(action, u, d);
  if (action === 'manga-list-share') return shareMangaList(u, d);
  return undefined;
}
