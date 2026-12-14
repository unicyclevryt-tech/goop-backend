// Goop UPDATE 14: score duels (challenge a member to beat your score), a daily staff "ghost" target,
// mystery crates, a pinned profile badge, Secret Santa, a moderated compliment wall, birthdays with a
// coin gift and shoutout, tonight's movie vote, and a staff dashboard with a random-member giveaway.
//
//   GET  duels                                  -> {incoming, outgoing}
//   POST duel-challenge {game, handle}          -> {id}
//   POST duel-play {id, score}                  -> {result, won, coins}
//   POST duel-cancel {id}
//   GET  ghost                                  -> {game, score, by, beaten} | {none:true}
//   POST ghost-set {game, score}  (staff)       -> {ok}
//   POST ghost-beat {score}                     -> {coins} | {already} | {tooLow}
//   GET  crates                                 -> {price, coins, pool}
//   POST crate-open                             -> {item, name, dup, refund, coins}
//   GET  pin-badge  / POST pin-badge {badge}
//   GET  santa / POST santa-join / santa-leave / santa-draw (staff) / santa-gift {coins?|item?}
//   POST compliment {handle, text}              (anonymous, needs staff approval)
//   GET  compliments (staff) / POST compliment-moderate {id, approve}  (staff)
//   GET  compliments-of/<handle>  / POST compliment-remove {id}  (own profile)
//   GET  birthday / POST birthday-set {month, day} / POST birthday-claim
//   GET  movie-vote / POST movie-nominate {title} / POST movie-vote {id}
//   GET  staff-dash (staff) / POST giveaway {reward, item?, n}  (staff)
import { randomUUID } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, ITEMS } from './economy.mjs';
import { postAsGoop } from './hundred.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);
const num = r => Number(r?.n || 0);
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const handleOf = v => String(v || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40);
const needStaff = (u, perm = 'manage') => { if (!permissions(u.staff || 0)[perm]) fail(403, 'Your staff rank cannot do that.'); };
const coinsOf = async uid => num(await one('SELECT coins AS n FROM wallets WHERE uid=?', uid));
async function setting(key, fallback) { const r = await one('SELECT value FROM site_settings WHERE key=?', key); try { return r ? JSON.parse(r.value) : fallback; } catch { return fallback; } }
async function saveSetting(key, value) { await run('INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)); }
async function claimOnce(uid, key) { return !!(await run('INSERT OR IGNORE INTO one_time(uid,key,time) VALUES(?,?,?)', uid, key, Date.now())); }
async function member(handle) { const u = await one('SELECT id,label,handle FROM users WHERE handle=?', handleOf(handle)); if (!u) fail(404, 'No member has that name.'); return u; }
const byId = Object.fromEntries(ITEMS.map(i => [i.id, i]));

// ---------- Score duels: challenge a member to beat your best on a game ----------
const GAME = v => str(v, 120);
async function duels(u) {
  await run("UPDATE score_duels SET status='expired' WHERE status='open' AND time<?", Date.now() - 14 * DAY);
  const row = r => ({ id: r.id, game: r.game, from: r.cl, fromHandle: r.clh, to: r.tl, toHandle: r.th,
    yourScore: Number(r.c_score), theirScore: r.t_score == null ? null : Number(r.t_score), status: r.status,
    won: r.status === 'done' ? (r.winner === u.id) : null, time: Number(r.time) });
  const sel = `SELECT d.id,d.game,d.c_score,d.t_score,d.status,d.time,
      CASE WHEN d.t_score IS NULL THEN NULL WHEN d.t_score>d.c_score THEN d.target WHEN d.c_score>d.t_score THEN d.challenger ELSE 'tie' END AS winner,
      a.label AS cl,a.handle AS clh,b.label AS tl,b.handle AS th
    FROM score_duels d JOIN users a ON a.id=d.challenger JOIN users b ON b.id=d.target`;
  const incoming = (await all(sel + " WHERE d.target=? AND d.status='open' ORDER BY d.time DESC LIMIT 40", u.id)).map(row);
  const outgoing = (await all(sel + ' WHERE d.challenger=? ORDER BY d.time DESC LIMIT 40', u.id)).map(row);
  const done = (await all(sel + " WHERE d.target=? AND d.status='done' ORDER BY d.time DESC LIMIT 20", u.id)).map(row);
  return { incoming, outgoing, done };
}
async function duelChallenge(u, d) {
  rate('duel:' + u.id, 30, HOUR);
  const game = GAME(d.game), target = await member(d.handle);
  if (target.id === u.id) fail(400, 'You cannot challenge yourself.');
  const mine = await one('SELECT score FROM high_scores WHERE game=? AND uid=?', game, u.id);
  if (!mine) fail(400, 'Set a high score on that game first, then challenge someone to beat it.');
  if (await one("SELECT 1 FROM score_duels WHERE game=? AND challenger=? AND target=? AND status='open'", game, u.id, target.id))
    fail(409, 'You already have an open duel with them on that game.');
  const id = shortId();
  await run("INSERT INTO score_duels(id,game,label,challenger,target,c_score,status,time) VALUES(?,?,?,?,?,?,'open',?)",
    id, game, u.label, u.id, target.id, Math.round(Number(mine.score)), Date.now());
  return { id, to: target.label };
}
async function duelPlay(u, d) {
  const dl = await one("SELECT * FROM score_duels WHERE id=?", str(d.id, 20));
  if (!dl || dl.status !== 'open') fail(404, 'That duel is gone.');
  if (dl.target !== u.id) fail(403, 'That duel is not for you.');
  const score = Math.round(Number(d.score));
  if (!Number.isFinite(score) || score < 0 || score > 1e12) fail(400, 'That score is not valid.');
  const won = score > Number(dl.c_score);
  await run("UPDATE score_duels SET t_score=?,status='done' WHERE id=?", score, dl.id);
  let coins = 0;
  if (won) { coins = 25; await add(u.id, coins, 'Won a score duel'); }
  return { result: score === Number(dl.c_score) ? 'tie' : won ? 'win' : 'loss', yourScore: score, theirScore: Number(dl.c_score), won, coins };
}
async function duelCancel(u, d) { await run("DELETE FROM score_duels WHERE id=? AND challenger=? AND status='open'", str(d.id, 20), u.id); return { ok: true }; }

// ---------- Daily staff "ghost": a target score to beat on one game each day ----------
async function ghost(u) {
  const g = await setting('ghost-' + today(), null);
  if (!g) return { none: true, staff: !!permissions(u?.staff || 0).manage };
  return { game: g.game, score: g.score, by: g.by, beaten: u ? !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', u.id, 'ghost-' + today())) : false, staff: !!permissions(u?.staff || 0).manage };
}
async function ghostSet(u, d) {
  needStaff(u, 'manage');
  const game = GAME(d.game), score = Math.round(Number(d.score));
  if (!Number.isFinite(score) || score < 0 || score > 1e12) fail(400, 'That score is not valid.');
  await saveSetting('ghost-' + today(), { game, score, by: u.label });
  return { ok: true };
}
async function ghostBeat(u, d) {
  const g = await setting('ghost-' + today(), null);
  if (!g) fail(404, 'There is no ghost today.');
  const score = Math.round(Number(d.score));
  if (!(score > g.score)) return { tooLow: true, need: g.score };
  if (!await claimOnce(u.id, 'ghost-' + today())) return { already: true };
  await add(u.id, 40, 'Beat the daily ghost');
  return { coins: 40 };
}

// ---------- Mystery crates ----------
const CRATE_PRICE = 50;
const cratePool = () => ITEMS.filter(i => i.price > 0 && !i.special && !i.level && !i.season);
async function crates(u) { return { price: CRATE_PRICE, coins: await coinsOf(u.id), pool: cratePool().length }; }
async function crateOpen(u) {
  rate('crate:' + u.id, 60, HOUR);
  if (await coinsOf(u.id) < CRATE_PRICE) fail(400, 'You need ' + CRATE_PRICE + ' coins to open a crate.');
  const pool = cratePool();
  if (!pool.length) fail(500, 'No crate rewards are set up.');
  await add(u.id, -CRATE_PRICE, 'Opened a mystery crate');
  const it = pool[Math.floor(Math.random() * pool.length)];
  const owns = await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', u.id, it.id);
  if (owns) { const refund = Math.round(CRATE_PRICE * 0.6); await add(u.id, refund, 'Duplicate crate item'); return { item: it.id, name: it.name, kind: it.kind, value: it.value, dup: true, refund, coins: await coinsOf(u.id) }; }
  await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, it.id, Date.now());
  return { item: it.id, name: it.name, kind: it.kind, value: it.value, dup: false, refund: 0, coins: await coinsOf(u.id) };
}

// ---------- Pinned profile badge ----------
export async function pinnedBadge(uid) { return await setting('pinbadge-' + uid, null); }
async function pinBadgeSet(u, d) {
  if (d.badge === '' || d.badge == null) { await saveSetting('pinbadge-' + u.id, null); return { badge: null }; }
  const badge = str(d.badge, 60);
  await saveSetting('pinbadge-' + u.id, badge);
  return { badge };
}

// ---------- Secret Santa ----------
const YEAR = () => new Date().getUTCFullYear();
async function santa(u) {
  const year = YEAR();
  const drawn = await setting('santa-drawn-' + year, false);
  const me = await one('SELECT match,gifted FROM santa_signups WHERE year=? AND uid=?', year, u.id);
  const count = num(await one('SELECT count(*) AS n FROM santa_signups WHERE year=?', year));
  let match = null;
  if (drawn && me && me.match) { const m = await one('SELECT label,handle FROM users WHERE id=?', me.match); match = m ? { label: m.label, handle: m.handle } : null; }
  return { year, drawn: !!drawn, joined: !!me, gifted: !!(me && me.gifted), count, match, staff: !!permissions(u.staff || 0).manage };
}
async function santaJoin(u) {
  const year = YEAR();
  if (await setting('santa-drawn-' + year, false)) fail(400, 'Names have already been drawn for this year.');
  await run('INSERT OR IGNORE INTO santa_signups(year,uid,time) VALUES(?,?,?)', year, u.id, Date.now());
  return santa(u);
}
async function santaLeave(u) {
  const year = YEAR();
  if (await setting('santa-drawn-' + year, false)) fail(400, 'Names have already been drawn.');
  await run('DELETE FROM santa_signups WHERE year=? AND uid=?', year, u.id);
  return santa(u);
}
async function santaDraw(u) {
  needStaff(u, 'manage');
  const year = YEAR();
  if (await setting('santa-drawn-' + year, false)) fail(400, 'Already drawn.');
  const ids = (await all('SELECT uid FROM santa_signups WHERE year=?', year)).map(r => r.uid);
  if (ids.length < 2) fail(400, 'At least 2 people need to join first.');
  // Random derangement: shuffle, then pair each to the next so nobody gets themselves.
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  for (let i = 0; i < ids.length; i++) await run('UPDATE santa_signups SET match=? WHERE year=? AND uid=?', ids[(i + 1) % ids.length], year, ids[i]);
  await saveSetting('santa-drawn-' + year, true);
  return { ok: true, count: ids.length };
}
async function santaGift(u, d) {
  const year = YEAR();
  const me = await one('SELECT match,gifted FROM santa_signups WHERE year=? AND uid=?', year, u.id);
  if (!me || !me.match) fail(400, 'You have no Secret Santa match yet.');
  if (me.gifted) fail(400, 'You already sent your gift.');
  if (d.item != null) {
    const item = str(d.item, 40), it = byId[item];
    if (!it || it.special) fail(400, 'That item cannot be gifted.');
    if (!await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', u.id, item)) fail(400, 'You do not own that item.');
    if (await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', me.match, item)) fail(409, 'They already own that item.');
    await run('DELETE FROM owned_items WHERE uid=? AND item=?', u.id, item);
    await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', me.match, item, Date.now());
    await run('UPDATE santa_signups SET gifted=1 WHERE year=? AND uid=?', year, u.id);
    return { sent: 'item', name: it.name };
  }
  const coins = Math.round(Number(d.coins));
  if (!(coins >= 1 && coins <= 100000)) fail(400, 'Send between 1 and 100000 coins, or an item.');
  if (await coinsOf(u.id) < coins) fail(400, 'You do not have that many coins.');
  await add(u.id, -coins, 'Secret Santa gift');
  await add(me.match, coins, 'Secret Santa gift from your Santa');
  await run('UPDATE santa_signups SET gifted=1 WHERE year=? AND uid=?', year, u.id);
  return { sent: 'coins', coins };
}

// ---------- Compliment wall (anonymous, staff-moderated) ----------
async function compliment(u, d) {
  rate('compliment:' + u.id, 10, HOUR);
  const target = await member(d.handle);
  if (target.id === u.id) fail(400, 'Pick someone else to compliment.');
  const text = clean(str(d.text, 200), 'message', 200);
  await run("INSERT INTO compliments(id,uid,text,status,time) VALUES(?,?,?,'pending',?)", shortId(), target.id, text, Date.now());
  return { ok: true };
}
async function complimentQueue(u) {
  needStaff(u, 'kick');
  const rows = await all("SELECT c.id,c.text,c.time,x.label,x.handle FROM compliments c JOIN users x ON x.id=c.uid WHERE c.status='pending' ORDER BY c.time LIMIT 100");
  return { pending: rows.map(r => ({ id: r.id, text: r.text, to: r.label, handle: r.handle, time: Number(r.time) })) };
}
async function complimentModerate(u, d) {
  needStaff(u, 'kick');
  const c = await one('SELECT id FROM compliments WHERE id=?', str(d.id, 20));
  if (!c) fail(404, 'That compliment is gone.');
  if (d.approve) await run("UPDATE compliments SET status='approved' WHERE id=?", c.id);
  else await run('DELETE FROM compliments WHERE id=?', c.id);
  return { ok: true };
}
async function complimentsOf(handle) {
  const u = await member(handle);
  const rows = await all("SELECT id,text,time FROM compliments WHERE uid=? AND status='approved' ORDER BY time DESC LIMIT 50", u.id);
  return { handle: u.handle, label: u.label, compliments: rows.map(r => ({ id: r.id, text: r.text, time: Number(r.time) })) };
}
async function complimentRemove(u, d) {
  await run("DELETE FROM compliments WHERE id=? AND uid=?", str(d.id, 20), u.id);
  return { ok: true };
}

// ---------- Birthdays ----------
async function birthday(u) {
  const b = await one('SELECT month,day FROM birthdays WHERE uid=?', u.id);
  return { set: !!b, month: b ? Number(b.month) : null, day: b ? Number(b.day) : null };
}
async function birthdaySet(u, d) {
  const month = Math.round(Number(d.month)), day = Math.round(Number(d.day));
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) fail(400, 'Pick a real month and day.');
  await run('INSERT INTO birthdays(uid,month,day) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET month=excluded.month,day=excluded.day', u.id, month, day);
  return { set: true, month, day };
}
async function birthdayClaim(u) {
  const b = await one('SELECT month,day FROM birthdays WHERE uid=?', u.id);
  if (!b) return { happy: false };
  const now = new Date(), m = now.getUTCMonth() + 1, dd = now.getUTCDate();
  if (Number(b.month) !== m || Number(b.day) !== dd) return { happy: false };
  if (!await claimOnce(u.id, 'bday-' + now.getUTCFullYear())) return { happy: true, coins: 0, already: true };
  await add(u.id, 100, 'Happy birthday from Goop');
  try { await postAsGoop('Happy birthday, @' + u.handle + '! Have 100 coins on Goop.'); } catch {}
  return { happy: true, coins: 100 };
}
async function birthdaysToday() {
  const now = new Date(), m = now.getUTCMonth() + 1, dd = now.getUTCDate();
  const rows = await all('SELECT x.label,x.handle FROM birthdays b JOIN users x ON x.id=b.uid WHERE b.month=? AND b.day=? LIMIT 20', m, dd);
  return rows.map(r => ({ label: r.label, handle: r.handle }));
}

// ---------- Tonight's movie vote ----------
const MOVIE_MAX = 12;
async function movieVote(u) {
  const week = weekOf(today());
  const tally = {};
  for (const v of await all('SELECT nom, count(*) AS n FROM movie_votes WHERE week=? GROUP BY nom', week)) tally[v.nom] = num(v);
  const noms = await all('SELECT n.id,n.title,n.time,x.label,x.handle FROM movie_noms n JOIN users x ON x.id=n.uid WHERE n.week=? ORDER BY n.time', week);
  const mine = u ? await one('SELECT nom FROM movie_votes WHERE week=? AND uid=?', week, u.id) : null;
  return { week, myVote: mine ? mine.nom : null,
    noms: noms.map(r => ({ id: r.id, title: r.title, by: r.label, handle: r.handle, votes: tally[r.id] || 0 }))
      .sort((a, b) => b.votes - a.votes),
    canNominate: noms.length < MOVIE_MAX };
}
async function movieNominate(u, d) {
  rate('movienom:' + u.id, 10, HOUR);
  const week = weekOf(today()), title = clean(str(d.title, 100), 'message', 100);
  if (num(await one('SELECT count(*) AS n FROM movie_noms WHERE week=?', week)) >= MOVIE_MAX) fail(409, "Tonight's list is full. Vote on what's there.");
  if (num(await one('SELECT count(*) AS n FROM movie_noms WHERE week=? AND uid=?', week, u.id)) >= 3) fail(409, 'You can nominate up to 3 movies.');
  const id = shortId();
  await run('INSERT INTO movie_noms(week,id,title,uid,time) VALUES(?,?,?,?,?)', week, id, title, u.id, Date.now());
  return movieVote(u);
}
async function movieCast(u, d) {
  const week = weekOf(today()), nom = str(d.id, 20);
  if (!await one('SELECT 1 FROM movie_noms WHERE week=? AND id=?', week, nom)) fail(404, 'That movie is not on the list.');
  await run('INSERT INTO movie_votes(week,uid,nom) VALUES(?,?,?) ON CONFLICT(week,uid) DO UPDATE SET nom=excluded.nom', week, u.id, nom);
  return movieVote(u);
}
async function tonightMovie() {
  const week = weekOf(today());
  const top = await one(`SELECT n.title, count(v.nom) AS n FROM movie_noms n JOIN movie_votes v ON v.week=n.week AND v.nom=n.id
    WHERE n.week=? GROUP BY n.id ORDER BY n DESC, n.time LIMIT 1`, week);
  return top && num(top) > 0 ? { title: top.title, votes: num(top) } : null;
}

// ---------- Staff giveaway: pick random active members and give them a prize ----------
async function giveaway(u, d) {
  needStaff(u, 'manage');
  const reward = Math.round(Number(d.reward || 0)), n = Math.round(Number(d.n) || 1);
  const item = d.item ? str(d.item, 40) : null;
  if (item && (!byId[item] || byId[item].special)) fail(400, 'That item cannot be given away.');
  if (!(reward >= 0 && reward <= 100000)) fail(400, 'Pick a reward from 0 to 100000 coins.');
  if (!item && reward <= 0) fail(400, 'Give coins, an item, or both.');
  if (!(n >= 1 && n <= 50)) fail(400, 'Pick 1 to 50 winners.');
  const pool = (await all('SELECT DISTINCT uid FROM earn_log WHERE day>=?', today() - 14)).map(r => r.uid).filter(id => id && id !== 'goop-bot');
  if (!pool.length) fail(400, 'No active members to give to yet.');
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const winners = pool.slice(0, n);
  const labels = [];
  for (const id of winners) {
    if (reward > 0) await add(id, reward, 'Giveaway prize');
    if (item) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', id, item, Date.now());
    const w = await one('SELECT label,handle FROM users WHERE id=?', id); if (w) labels.push(w.label);
  }
  const prize = (reward > 0 ? reward + ' coins' : '') + (reward > 0 && item ? ' and ' : '') + (item ? 'the ' + byId[item].name : '');
  try { await postAsGoop('Giveaway! ' + labels.length + ' lucky member' + (labels.length === 1 ? '' : 's') + ' just won ' + prize + ': ' + labels.map(l => '@' + l).join(', ')); } catch {}
  return { winners: labels, prize };
}

// ---------- Public bits for Home ----------
export async function plus2Public() {
  return { tonightMovie: await tonightMovie().catch(() => null), birthdaysToday: await birthdaysToday().catch(() => []) };
}

// ---------- Routing ----------
export async function plus2Get(action, u) {
  if (action === 'duels') return duels(u);
  if (action === 'ghost') return ghost(u);
  if (action === 'crates') return crates(u);
  if (action === 'pin-badge') return { badge: await pinnedBadge(u.id) };
  if (action === 'santa') return santa(u);
  if (action === 'compliments') return complimentQueue(u);
  if (/^compliments-of\/.+/.test(action)) return complimentsOf(decodeURIComponent(action.slice(15)));
  if (action === 'birthday') return birthday(u);
  if (action === 'movie-vote') return movieVote(u);
  return undefined;
}
export async function plus2Post(action, u, d) {
  if (action === 'duel-challenge') return duelChallenge(u, d);
  if (action === 'duel-play') return duelPlay(u, d);
  if (action === 'duel-cancel') return duelCancel(u, d);
  if (action === 'ghost-set') return ghostSet(u, d);
  if (action === 'ghost-beat') return ghostBeat(u, d);
  if (action === 'crate-open') return crateOpen(u);
  if (action === 'pin-badge') return pinBadgeSet(u, d);
  if (action === 'santa-join') return santaJoin(u);
  if (action === 'santa-leave') return santaLeave(u);
  if (action === 'santa-draw') return santaDraw(u);
  if (action === 'santa-gift') return santaGift(u, d);
  if (action === 'compliment') return compliment(u, d);
  if (action === 'compliment-moderate') return complimentModerate(u, d);
  if (action === 'compliment-remove') return complimentRemove(u, d);
  if (action === 'birthday-set') return birthdaySet(u, d);
  if (action === 'birthday-claim') return birthdayClaim(u);
  if (action === 'movie-nominate') return movieNominate(u, d);
  if (action === 'movie-vote') return movieCast(u, d);
  if (action === 'giveaway') return giveaway(u, d);
  return undefined;
}
