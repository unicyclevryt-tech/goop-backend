// Goop UPDATE 13: achievements with coin rewards, per-game high-score boards (global and friends),
// game collections you share with a code, a weekly coin raffle, staff coin bounties, a kudos/karma
// system, the member spotlight, a cosmetics marketplace and guestbook likes.
//
//   GET  achievements                         -> {list:[{key,name,desc,reward,badge,earned,claimed}], coins}
//   POST achievement-claim {key}              -> {coins, item}
//   GET  scores/<game>                        -> {game, top:[...], friends:[...], me}
//   POST score {game, score, replay?}         -> {best, rank}
//   GET  collections / collection/<code>      -> {mine:[...]} / {collection}
//   POST collection {id?, name, games[]} / collection-delete {id}
//   GET  raffle                               -> {week, endsAt, price, pot, tickets, mine, last}
//   POST raffle-buy {n}                        -> {tickets, mine, pot}
//   GET  bounties / POST bounty {text,reward} (staff) / bounty-award {id, handle} (staff) / bounty-remove {id} (staff)
//   GET  karma/<handle> / POST kudos {message}   (thank the author of a chat message, once each)
//   GET  spotlight  (also merged into public-info)
//   GET  market / POST market-list {item, price} / market-buy {id} / market-unlist {id}
//   POST guestbook-like {id}                  -> {likes, liked}
import { randomUUID } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, ITEMS } from './economy.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const weekStart = week => week * 7 - 3;
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);
const num = r => Number(r?.n || 0);
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const level = xp => Math.floor(Math.sqrt(xp / 5)) + 1;
const needStaff = (u, perm = 'manage') => { if (!permissions(u.staff || 0)[perm]) fail(403, 'Your staff rank cannot do that.'); };
async function setting(key, fallback) { const r = await one('SELECT value FROM site_settings WHERE key=?', key); try { return r ? JSON.parse(r.value) : fallback; } catch { return fallback; } }
async function saveSetting(key, value) { await run('INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)); }
async function claimOnce(uid, key) { return !!(await run('INSERT OR IGNORE INTO one_time(uid,key,time) VALUES(?,?,?)', uid, key, Date.now())); }
const did = async (uid, key) => !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', uid, key));

// ---------- Member stats used by achievements and the spotlight ----------
async function stats(uid) {
  const msgs = num(await one('SELECT sum(msgs) AS n FROM user_activity WHERE uid=?', uid));
  const plays = num(await one("SELECT sum(n) AS n FROM earn_log WHERE uid=? AND kind='play'", uid));
  const friends = num(await one("SELECT count(*) AS n FROM friends WHERE status='friends' AND (a=? OR b=?)", uid, uid));
  const items = num(await one('SELECT count(*) AS n FROM owned_items WHERE uid=?', uid));
  const wins = num(await one('SELECT count(*) AS n FROM tourney_wins WHERE uid=?', uid));
  const levels = num(await one('SELECT count(*) AS n FROM maker_levels WHERE uid=?', uid));
  const best = num(await one('SELECT best AS n FROM play_streaks WHERE uid=?', uid));
  const scored = num(await one('SELECT count(*) AS n FROM high_scores WHERE uid=?', uid));
  const kudos = num(await one('SELECT count(*) AS n FROM kudos WHERE uid=?', uid));
  return { msgs, plays, friends, items, wins, levels, streak: best, level: level(msgs), scored, kudos };
}

// ---------- Achievements ----------
// Each is earned from a member's stats, then claimed once for coins (and sometimes a badge).
const ACHIEVEMENTS = [
  { key: 'hello', name: 'First words', desc: 'Send your first chat message.', reward: 20, has: s => s.msgs >= 1 },
  { key: 'chatty', name: 'Chatterbox', desc: 'Send 500 chat messages.', reward: 100, has: s => s.msgs >= 500 },
  { key: 'player', name: 'Getting started', desc: 'Play 10 games.', reward: 30, has: s => s.plays >= 10 },
  { key: 'gamer', name: 'Game lover', desc: 'Play 100 games.', reward: 120, badge: 'badge-star', has: s => s.plays >= 100 },
  { key: 'level5', name: 'Rising star', desc: 'Reach level 5.', reward: 50, has: s => s.level >= 5 },
  { key: 'level15', name: 'Veteran', desc: 'Reach level 15.', reward: 150, badge: 'badge-fire', has: s => s.level >= 15 },
  { key: 'streak7', name: 'Regular', desc: 'Play 7 days in a row.', reward: 75, has: s => s.streak >= 7 },
  { key: 'streak30', name: 'Dedicated', desc: 'Play 30 days in a row.', reward: 300, badge: 'badge-crown', has: s => s.streak >= 30 },
  { key: 'social', name: 'Friendly', desc: 'Make 3 friends.', reward: 50, has: s => s.friends >= 3 },
  { key: 'collector', name: 'Collector', desc: 'Own 5 shop items.', reward: 75, has: s => s.items >= 5 },
  { key: 'champion', name: 'Champion', desc: 'Win a tournament.', reward: 100, has: s => s.wins >= 1 },
  { key: 'creator', name: 'Level designer', desc: 'Build a level in the maker.', reward: 50, has: s => s.levels >= 1 },
  { key: 'highscore', name: 'On the board', desc: 'Post a high score.', reward: 25, has: s => s.scored >= 1 },
  { key: 'thanked', name: 'Appreciated', desc: 'Get 10 kudos from other members.', reward: 80, has: s => s.kudos >= 10 },
];
async function achievements(u) {
  const s = await stats(u.id);
  const claimed = new Set((await all("SELECT key FROM one_time WHERE uid=? AND key LIKE 'ach-%'", u.id)).map(r => r.key.slice(4)));
  return { coins: num(await one('SELECT coins AS n FROM wallets WHERE uid=?', u.id)),
    list: ACHIEVEMENTS.map(a => ({ key: a.key, name: a.name, desc: a.desc, reward: a.reward, badge: a.badge || null, earned: !!a.has(s), claimed: claimed.has(a.key) })) };
}
async function achievementClaim(u, d) {
  const a = ACHIEVEMENTS.find(x => x.key === d.key); if (!a) fail(404, 'Unknown achievement.');
  if (!a.has(await stats(u.id))) fail(400, 'You have not earned that yet.');
  if (!await claimOnce(u.id, 'ach-' + a.key)) return { coins: 0, already: true };
  await add(u.id, a.reward, 'Achievement: ' + a.name);
  if (a.badge) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, a.badge, Date.now());
  return { coins: a.reward, item: a.badge || null };
}

// ---------- Per-game high-score boards ----------
const GAME = v => str(v, 120);
export async function plusScores(u, game) {
  game = GAME(game);
  const row = r => ({ label: r.label, handle: r.handle, score: Number(r.score), time: Number(r.time), replay: !!r.replay });
  const top = (await all('SELECT s.score,s.time,s.replay,x.label,x.handle FROM high_scores s JOIN users x ON x.id=s.uid WHERE s.game=? ORDER BY s.score DESC,s.time LIMIT 20', game)).map(row);
  const friends = u ? (await all(`SELECT s.score,s.time,s.replay,x.label,x.handle FROM high_scores s JOIN users x ON x.id=s.uid
    WHERE s.game=? AND (s.uid=? OR s.uid IN (SELECT CASE WHEN a=? THEN b ELSE a END FROM friends WHERE status='friends' AND (a=? OR b=?)))
    ORDER BY s.score DESC,s.time LIMIT 20`, game, u.id, u.id, u.id, u.id)).map(row) : [];
  const mine = u ? await one('SELECT score FROM high_scores WHERE game=? AND uid=?', game, u.id) : null;
  return { game, top, friends, me: mine ? Number(mine.score) : null };
}
async function submitScore(u, d) {
  rate('score:' + u.id, 120, HOUR);
  const game = GAME(d.game), score = Math.round(Number(d.score));
  if (!Number.isFinite(score) || score < 0 || score > 1e12) fail(400, 'That score is not valid.');
  let replay = null;
  if (d.replay != null) { replay = typeof d.replay === 'string' ? d.replay : JSON.stringify(d.replay); if (replay.length > 40000) replay = null; }
  const prev = await one('SELECT score FROM high_scores WHERE game=? AND uid=?', game, u.id);
  if (!prev || score > Number(prev.score))
    await run('INSERT INTO high_scores(game,uid,label,score,replay,time) VALUES(?,?,?,?,?,?) ON CONFLICT(game,uid) DO UPDATE SET label=excluded.label,score=excluded.score,replay=excluded.replay,time=excluded.time',
      game, u.id, u.label, score, replay, Date.now());
  const best = Math.max(score, Number(prev?.score || 0));
  const rank = num(await one('SELECT count(*) AS n FROM high_scores WHERE game=? AND score>?', game, best)) + 1;
  return { best, rank, improved: !prev || score > Number(prev.score) };
}

// ---------- Game collections (shareable playlists of games) ----------
function cleanGames(v) {
  if (!Array.isArray(v)) fail(400, 'Pick some games.');
  const games = [...new Set(v.filter(g => typeof g === 'string' && g.trim()).map(g => g.trim().slice(0, 120)))].slice(0, 60);
  if (!games.length) fail(400, 'Pick at least one game.');
  return games;
}
const collRow = r => ({ code: r.code, name: r.name, games: JSON.parse(r.games || '[]'), by: r.label, handle: r.handle, time: Number(r.time), mine: undefined });
async function collections(u) {
  const base = 'SELECT c.code,c.name,c.games,c.time,x.label,x.handle FROM collections c JOIN users x ON x.id=c.uid';
  return { mine: (await all(base + ' WHERE c.uid=? ORDER BY c.time DESC', u.id)).map(collRow),
    popular: (await all(base + ' WHERE c.uid!=? ORDER BY c.time DESC LIMIT 20', u.id)).map(collRow) };
}
async function collectionBy(code) {
  const c = await one('SELECT c.code,c.name,c.games,c.time,x.label,x.handle FROM collections c JOIN users x ON x.id=c.uid WHERE c.code=?', String(code).slice(0, 20));
  if (!c) fail(404, 'That collection is gone.');
  return { collection: collRow(c) };
}
async function collectionSave(u, d) {
  rate('coll:' + u.id, 40, HOUR);
  const name = clean(str(d.name, 60), 'name', 60), games = cleanGames(d.games);
  if (d.id) {
    const c = await one('SELECT uid FROM collections WHERE code=?', String(d.id).slice(0, 20));
    if (!c || c.uid !== u.id) fail(403, 'You can only change your own collections.');
    await run('UPDATE collections SET name=?,games=? WHERE code=?', name, JSON.stringify(games), d.id); return { code: d.id };
  }
  if (num(await one('SELECT count(*) AS n FROM collections WHERE uid=?', u.id)) >= 30) fail(409, 'You can keep up to 30 collections. Delete one first.');
  const code = shortId();
  await run('INSERT INTO collections(code,uid,name,games,time) VALUES(?,?,?,?,?)', code, u.id, name, JSON.stringify(games), Date.now());
  return { code };
}

// ---------- Weekly coin raffle ----------
const RAFFLE_PRICE = 20;
async function drawRaffle(week) {
  const key = 'raffle-' + week;
  if (await setting(key, null)) return;
  const rows = await all('SELECT uid,n FROM raffle_tickets WHERE week=?', week);
  const pot = rows.reduce((t, r) => t + Number(r.n), 0) * RAFFLE_PRICE;
  if (!rows.length || pot <= 0) { await saveSetting(key, { winner: null, pot: 0 }); return; }
  let pick = Math.floor(Math.random() * rows.reduce((t, r) => t + Number(r.n), 0));
  let winner = rows[0].uid; for (const r of rows) { if (pick < Number(r.n)) { winner = r.uid; break; } pick -= Number(r.n); }
  const prize = Math.round(pot * 0.9);
  await add(winner, prize, 'Won the weekly raffle');
  const w = await one('SELECT label,handle FROM users WHERE id=?', winner);
  await saveSetting(key, { winner: w ? { label: w.label, handle: w.handle } : null, pot, prize });
}
async function raffle(u) {
  const week = weekOf(today());
  await drawRaffle(week - 1).catch(() => {});
  const rows = await all('SELECT n FROM raffle_tickets WHERE week=?', week);
  const total = rows.reduce((t, r) => t + Number(r.n), 0);
  const mine = u ? num(await one('SELECT n FROM raffle_tickets WHERE week=? AND uid=?', week, u.id)) : 0;
  return { week, endsAt: weekStart(week + 1) * DAY, price: RAFFLE_PRICE, tickets: total, pot: total * RAFFLE_PRICE, mine,
    odds: total ? mine / total : 0, last: await setting('raffle-' + (week - 1), null) };
}
async function raffleBuy(u, d) {
  const n = Math.round(Number(d.n) || 1);
  if (!(n >= 1 && n <= 100)) fail(400, 'Buy between 1 and 100 tickets.');
  const cost = n * RAFFLE_PRICE, coins = num(await one('SELECT coins AS n FROM wallets WHERE uid=?', u.id));
  if (coins < cost) fail(400, 'You need ' + cost + ' coins for that.');
  await add(u.id, -cost, 'Raffle tickets');
  const week = weekOf(today());
  await run('INSERT INTO raffle_tickets(week,uid,n) VALUES(?,?,?) ON CONFLICT(week,uid) DO UPDATE SET n=n+excluded.n', week, u.id, n);
  return raffle(u);
}

// ---------- Staff coin bounties ----------
async function bounties(u) {
  const rows = await all(`SELECT b.id,b.text,b.reward,b.status,b.time,x.label AS winner FROM bounties b LEFT JOIN users x ON x.id=b.winner ORDER BY b.status='open' DESC, b.time DESC LIMIT 60`);
  return { bounties: rows.map(r => ({ id: r.id, text: r.text, reward: Number(r.reward), status: r.status, winner: r.winner || null, time: Number(r.time) })), staff: !!permissions(u.staff || 0).manage };
}
async function bountyPost(action, u, d) {
  needStaff(u, 'manage');
  if (action === 'bounty') {
    const text = clean(str(d.text, 200), 'message', 200), reward = Math.round(Number(d.reward));
    if (!(reward >= 1 && reward <= 10000)) fail(400, 'Pick a reward from 1 to 10000 coins.');
    const id = shortId();
    await run("INSERT INTO bounties(id,text,reward,status,time) VALUES(?,?,?,'open',?)", id, text, reward, Date.now());
    return { id };
  }
  const b = await one('SELECT id,reward,status FROM bounties WHERE id=?', str(d.id, 20));
  if (!b) fail(404, 'That bounty is gone.');
  if (action === 'bounty-remove') { await run('DELETE FROM bounties WHERE id=?', b.id); return { ok: true }; }
  if (action === 'bounty-award') {
    if (b.status !== 'open') fail(400, 'That bounty is already done.');
    const who = await one('SELECT id,label FROM users WHERE handle=?', String(d.handle || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40));
    if (!who) fail(404, 'No member has that name.');
    await add(who.id, Number(b.reward), 'Bounty reward');
    await run("UPDATE bounties SET status='done',winner=? WHERE id=?", who.id, b.id);
    return { winner: who.label, reward: Number(b.reward) };
  }
}

// ---------- Kudos / karma ----------
async function karmaOf(handle) {
  const u = await one('SELECT id,label,handle FROM users WHERE handle=?', String(handle).trim().replace(/^@/, '').toLowerCase().slice(0, 40));
  if (!u) fail(404, 'No member has that name.');
  return { label: u.label, handle: u.handle, karma: num(await one('SELECT count(*) AS n FROM kudos WHERE uid=?', u.id)) };
}
async function kudos(u, d) {
  rate('kudos:' + u.id, 30, HOUR);
  const m = await one('SELECT id,uid,label FROM msgs WHERE id=?', str(d.message, 60));
  if (!m) fail(404, 'That message is gone.');
  if (m.uid === u.id) fail(400, 'You cannot thank your own message.');
  if (m.uid === 'goop-bot') fail(400, 'You cannot thank Goop.');
  if (!await run('INSERT OR IGNORE INTO kudos(mid,giver,uid,time) VALUES(?,?,?,?)', m.id, u.id, m.uid, Date.now()))
    return { already: true, karma: num(await one('SELECT count(*) AS n FROM kudos WHERE uid=?', m.uid)) };
  return { to: m.label, karma: num(await one('SELECT count(*) AS n FROM kudos WHERE uid=?', m.uid)) };
}

// ---------- Member spotlight (the most active member this week, cached) ----------
export async function spotlight() {
  const week = weekOf(today()), key = 'spotlight-' + week;
  let s = await setting(key, undefined);
  if (s === undefined) {
    const from = weekStart(week);
    const top = await one(`SELECT u.handle,u.label,
      COALESCE((SELECT sum(msgs) FROM user_activity a WHERE a.uid=u.id AND a.day>=?),0)
      + 3*COALESCE((SELECT sum(n) FROM earn_log e WHERE e.uid=u.id AND e.kind='play' AND e.day>=?),0) AS n
      FROM users u WHERE u.handle IS NOT NULL AND u.id!='goop-bot' ORDER BY n DESC LIMIT 1`, from, from);
    s = top && num(top) > 0 ? { handle: top.handle, label: top.label } : null;
    try { await saveSetting(key, s); } catch {}
  }
  return s;
}

// ---------- Cosmetics marketplace (sell owned shop items to other members for coins) ----------
const byId = Object.fromEntries(ITEMS.map(i => [i.id, i]));
async function market(u) {
  const rows = await all('SELECT m.id,m.item,m.price,m.time,x.label,x.handle FROM market_listings m JOIN users x ON x.id=m.seller WHERE m.seller!=? ORDER BY m.time DESC LIMIT 60', u.id);
  const owned = new Set((await all('SELECT item FROM owned_items WHERE uid=?', u.id)).map(r => r.item));
  const listing = r => { const it = byId[r.item]; return it && !it.special ? { id: r.id, item: r.item, name: it.name, kind: it.kind, value: it.value, price: Number(r.price), by: r.label, handle: r.handle, owned: owned.has(r.item) } : null; };
  const sellable = ITEMS.filter(i => !i.special && owned.has(i.id)).map(i => ({ id: i.id, name: i.name, kind: i.kind, value: i.value }));
  return { listings: rows.map(listing).filter(Boolean), mine: (await all('SELECT id,item,price FROM market_listings WHERE seller=?', u.id)).map(r => ({ id: r.id, item: r.item, name: byId[r.item]?.name, price: Number(r.price) })), sellable, coins: num(await one('SELECT coins AS n FROM wallets WHERE uid=?', u.id)) };
}
async function marketPost(action, u, d) {
  if (action === 'market-list') {
    rate('market:' + u.id, 20, HOUR);
    const item = str(d.item, 40), it = byId[item], price = Math.round(Number(d.price));
    if (!it || it.special) fail(400, 'That item cannot be sold.');
    if (!await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', u.id, item)) fail(400, 'You do not own that item.');
    if (!(price >= 1 && price <= 100000)) fail(400, 'Pick a price from 1 to 100000 coins.');
    if (await one('SELECT 1 FROM market_listings WHERE seller=? AND item=?', u.id, item)) fail(409, 'That item is already listed.');
    const id = shortId();
    await run('INSERT INTO market_listings(id,seller,item,price,time) VALUES(?,?,?,?,?)', id, u.id, item, price, Date.now());
    return { id };
  }
  if (action === 'market-unlist') { await run('DELETE FROM market_listings WHERE id=? AND seller=?', str(d.id, 20), u.id); return { ok: true }; }
  if (action === 'market-buy') {
    const m = await one('SELECT id,seller,item,price FROM market_listings WHERE id=?', str(d.id, 20));
    if (!m) fail(404, 'That listing is gone.');
    if (m.seller === u.id) fail(400, 'That is your own listing.');
    if (await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', u.id, m.item)) fail(409, 'You already own that item.');
    const coins = num(await one('SELECT coins AS n FROM wallets WHERE uid=?', u.id));
    if (coins < Number(m.price)) fail(400, 'You need ' + m.price + ' coins for that.');
    // The seller gives up the item; the buyer gets it. Coins move between them.
    if (!await run('DELETE FROM owned_items WHERE uid=? AND item=?', m.seller, m.item)) { await run('DELETE FROM market_listings WHERE id=?', m.id); fail(409, 'The seller no longer owns that item.'); }
    await run('DELETE FROM market_listings WHERE id=?', m.id);
    await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, m.item, Date.now());
    await add(u.id, -Number(m.price), 'Bought ' + (byId[m.item]?.name || m.item));
    await add(m.seller, Number(m.price), 'Sold ' + (byId[m.item]?.name || m.item));
    return { item: m.item, name: byId[m.item]?.name || m.item };
  }
}

// ---------- Guestbook likes ----------
async function guestbookLike(u, d) {
  rate('gblike:' + u.id, 60, HOUR);
  const g = await one('SELECT id FROM guestbook WHERE id=?', str(d.id, 40));
  if (!g) fail(404, 'That message is gone.');
  let liked;
  if (await run('INSERT OR IGNORE INTO guestbook_likes(gid,uid) VALUES(?,?)', g.id, u.id)) liked = true;
  else { await run('DELETE FROM guestbook_likes WHERE gid=? AND uid=?', g.id, u.id); liked = false; }
  return { likes: num(await one('SELECT count(*) AS n FROM guestbook_likes WHERE gid=?', g.id)), liked };
}

// ---------- Public bits for the home page ----------
export async function plusPublic() {
  const week = weekOf(today());
  const r = await setting('raffle-' + (week - 1), null);
  return { spotlight: await spotlight().catch(() => null), lastRaffle: r && r.winner ? { winner: r.winner, prize: r.prize } : null };
}

// ---------- Routing ----------
export async function plusGet(action, u) {
  if (action === 'achievements') return achievements(u);
  if (/^scores\/.+/.test(action)) return plusScores(u, decodeURIComponent(action.slice(7)));
  if (action === 'collections') return collections(u);
  if (/^collection\/\w{1,20}$/.test(action)) return collectionBy(action.slice(11));
  if (action === 'raffle') return raffle(u);
  if (action === 'bounties') return bounties(u);
  if (/^karma\/.+/.test(action)) return karmaOf(decodeURIComponent(action.slice(6)));
  if (action === 'spotlight') return { spotlight: await spotlight() };
  if (action === 'market') return market(u);
  return undefined;
}
export async function plusPost(action, u, d) {
  if (action === 'achievement-claim') return achievementClaim(u, d);
  if (action === 'score') return submitScore(u, d);
  if (action === 'collection') return collectionSave(u, d);
  if (action === 'collection-delete') { await run('DELETE FROM collections WHERE code=? AND uid=?', str(d.id, 20), u.id); return { ok: true }; }
  if (action === 'raffle-buy') return raffleBuy(u, d);
  if (action === 'bounty' || action === 'bounty-award' || action === 'bounty-remove') return bountyPost(action, u, d);
  if (action === 'kudos') return kudos(u, d);
  if (action.startsWith('market-')) return marketPost(action, u, d);
  if (action === 'guestbook-like') return guestbookLike(u, d);
  return undefined;
}
