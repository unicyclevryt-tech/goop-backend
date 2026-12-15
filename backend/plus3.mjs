// Goop UPDATE 15: daily coin jobs, cosmetic trade-up, a reaction starboard, a shared server watchlist,
// member of the week, and Goop Wrapped (your year on Goop). Threads were dropped: chat already has replies.
//
//   GET  jobs                               -> {jobs:[{id,name,coins,how,done,claimed}], bonus, coins}
//   POST job-claim {id}                      -> {coins, bonusAwarded} | {already:true}
//   GET  trade-up                            -> {owned, pool, need}
//   POST trade-up {items:[id,id,id]}         -> {item, name, kind} | {coins}
//   GET  starboard                           -> {since, items}
//   GET  watchlist                           -> {items}
//   POST watchlist-add {title, kind}         -> {items}
//   POST watchlist-done {id}                 -> {items}
//   POST watchlist-remove {id}               -> {items}
//   GET  member-week                         -> {winner, you, claimable, reward}
//   POST member-week-claim                   -> {coins} | {already:true}
//   GET  wrapped                             -> {year, messages, games, daysActive, coins, items, memberNumber, joinedDaysAgo}
import { randomUUID } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, ITEMS } from './economy.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);
const num = r => Number(r?.n || 0);
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const needStaff = (u, perm = 'manage') => { if (!permissions(u.staff || 0)[perm]) fail(403, 'Your staff rank cannot do that.'); };
const coinsOf = async uid => num(await one('SELECT coins AS n FROM wallets WHERE uid=?', uid));
async function claimOnce(uid, key) { return !!(await run('INSERT OR IGNORE INTO one_time(uid,key,time) VALUES(?,?,?)', uid, key, Date.now())); }
const preview = t => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > 140 ? t.slice(0, 139) + '…' : t; };

// ---------- Daily coin jobs ----------
// Three small tasks that reset every day. Finish all three for a bonus.
const JOBS = [
  { id: 'checkin', name: 'Daily check-in', coins: 5, how: 'Open Goop today', auto: true },
  { id: 'chat', name: 'Say something', coins: 10, how: 'Send a message in chat', kind: 'message' },
  { id: 'play', name: 'Play a game', coins: 10, how: 'Play any game today', kind: 'play' },
];
const JOB_BONUS = 15;
async function jobDone(uid, job) {
  if (job.auto) return true;
  return !!(await one('SELECT 1 FROM earn_log WHERE uid=? AND day=? AND kind=?', uid, today(), job.kind));
}
async function jobs(u) {
  const day = today();
  const list = [];
  let claimedCount = 0;
  for (const j of JOBS) {
    const claimed = !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', u.id, 'job-' + j.id + '-' + day));
    if (claimed) claimedCount++;
    list.push({ id: j.id, name: j.name, coins: j.coins, how: j.how, done: await jobDone(u.id, j), claimed });
  }
  const bonusClaimed = !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', u.id, 'job-bonus-' + day));
  return { jobs: list, bonus: { coins: JOB_BONUS, claimable: claimedCount === JOBS.length && !bonusClaimed, claimed: bonusClaimed }, coins: await coinsOf(u.id) };
}
async function jobClaim(u, d) {
  const day = today(), id = str(d.id, 20);
  const job = JOBS.find(j => j.id === id);
  if (!job) fail(404, 'No such job.');
  if (!await jobDone(u.id, job)) fail(400, 'Finish the task first: ' + job.how + '.');
  if (!await claimOnce(u.id, 'job-' + id + '-' + day)) return { already: true, coins: await coinsOf(u.id) };
  await add(u.id, job.coins, 'Coin job: ' + job.name);
  // All three done today? Pay the bonus once.
  let bonusAwarded = 0;
  const claimedAll = (await all("SELECT key FROM one_time WHERE uid=? AND key LIKE ?", u.id, 'job-%-' + day))
    .filter(r => JOBS.some(j => r.key === 'job-' + j.id + '-' + day)).length;
  if (claimedAll >= JOBS.length && await claimOnce(u.id, 'job-bonus-' + day)) { bonusAwarded = JOB_BONUS; await add(u.id, JOB_BONUS, 'Finished every coin job today'); }
  return { coins: await coinsOf(u.id), paid: job.coins, bonusAwarded };
}

// ---------- Trade-up: give up 3 cosmetics you own for one you do not ----------
const tradePool = () => ITEMS.filter(i => i.price > 0 && !i.special && !i.level && !i.season);
const NEED = 3, TRADE_COINS = 120;
async function tradeUp(u) {
  const pool = tradePool(), poolIds = new Set(pool.map(i => i.id));
  const owned = (await all('SELECT item FROM owned_items WHERE uid=?', u.id)).map(r => r.item).filter(id => poolIds.has(id));
  const byId = Object.fromEntries(pool.map(i => [i.id, i]));
  return { need: NEED, reward: TRADE_COINS, pool: pool.length, owned: owned.map(id => ({ id, name: byId[id].name, kind: byId[id].kind })) };
}
async function doTradeUp(u, d) {
  const pool = tradePool(), byId = Object.fromEntries(pool.map(i => [i.id, i]));
  const items = Array.isArray(d.items) ? d.items.map(x => str(x, 40)) : fail(400, 'Choose three items to trade up.');
  if (items.length !== NEED) fail(400, 'Choose exactly ' + NEED + ' items.');
  if (new Set(items).size !== NEED) fail(400, 'Choose three different items.');
  for (const id of items) {
    if (!byId[id]) fail(400, 'That item cannot be traded.');
    if (!await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', u.id, id)) fail(400, 'You do not own ' + byId[id].name + '.');
  }
  for (const id of items) await run('DELETE FROM owned_items WHERE uid=? AND item=?', u.id, id);
  const have = new Set((await all('SELECT item FROM owned_items WHERE uid=?', u.id)).map(r => r.item));
  const missing = pool.filter(i => !have.has(i.id));
  if (!missing.length) { await add(u.id, TRADE_COINS, 'Traded up (owned everything)'); return { coins: TRADE_COINS, gave: items.length }; }
  const it = missing[Math.floor(Math.random() * missing.length)];
  await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, it.id, Date.now());
  return { item: it.id, name: it.name, kind: it.kind, value: it.value, gave: items.length };
}

// ---------- Starboard: the most-reacted messages this week ----------
async function starboard() {
  const since = Date.now() - 7 * DAY;
  const rows = await all(`SELECT m.id,m.label,m.text,m.time,m.room,count(DISTINCT r.uid) AS n
    FROM reactions r JOIN msgs m ON m.id=r.message_id
    WHERE m.time>? AND (m.text IS NOT NULL AND m.text<>'')
    GROUP BY r.message_id HAVING n>=3 ORDER BY n DESC, m.time DESC LIMIT 20`, since);
  return { since, items: rows.map(r => ({ id: r.id, by: r.label, text: preview(r.text), room: r.room, reactions: num(r), time: Number(r.time) })) };
}

// ---------- Shared server watchlist ----------
const WATCH_KINDS = ['movie', 'show', 'game', 'other'], WATCH_MAX = 200;
async function watchlist() {
  const rows = await all('SELECT id,title,kind,label,done,time FROM watchlist ORDER BY done, time DESC LIMIT 200');
  return { items: rows.map(r => ({ id: r.id, title: r.title, kind: r.kind, by: r.label, done: !!r.done })) };
}
async function watchAdd(u, d) {
  rate('watch:' + u.id, 20, HOUR);
  if (num(await one('SELECT count(*) AS n FROM watchlist')) >= WATCH_MAX) fail(409, 'The watchlist is full. Clear some items first.');
  const title = clean(str(d.title, 100), 'message', 100);
  const kind = WATCH_KINDS.includes(d.kind) ? d.kind : 'other';
  await run('INSERT INTO watchlist(id,title,kind,uid,label,done,time) VALUES(?,?,?,?,?,0,?)', shortId(), title, kind, u.id, u.label, Date.now());
  return watchlist();
}
async function watchDone(u, d) {
  const w = await one('SELECT done FROM watchlist WHERE id=?', str(d.id, 20));
  if (!w) fail(404, 'That item is gone.');
  await run('UPDATE watchlist SET done=? WHERE id=?', w.done ? 0 : 1, str(d.id, 20));
  return watchlist();
}
async function watchRemove(u, d) {
  const id = str(d.id, 20), w = await one('SELECT uid FROM watchlist WHERE id=?', id);
  if (!w) fail(404, 'That item is gone.');
  if (w.uid !== u.id && !permissions(u.staff || 0).kick) fail(403, 'Only who added it, or staff, can remove it.');
  await run('DELETE FROM watchlist WHERE id=?', id);
  return watchlist();
}

// ---------- Member of the week: one member, blended weekly activity ----------
export async function memberWeekWinner() {
  const since = today() - 7;
  const rows = await all(`SELECT a.uid AS uid, a.msgs AS msgs, COALESCE(p.plays,0) AS plays FROM
      (SELECT uid, sum(msgs) AS msgs FROM user_activity WHERE day>? GROUP BY uid) a
      LEFT JOIN (SELECT uid, sum(n) AS plays FROM earn_log WHERE day>? AND kind='play' GROUP BY uid) p ON p.uid=a.uid`, since, since);
  let best = null;
  for (const r of rows) {
    if (!r.uid || r.uid === 'goop-bot') continue;
    const score = Number(r.msgs || 0) + Number(r.plays || 0) * 3;
    if (score > 0 && (!best || score > best.score)) best = { uid: r.uid, score, msgs: Number(r.msgs || 0), plays: Number(r.plays || 0) };
  }
  if (!best) return null;
  const who = await one('SELECT label,handle FROM users WHERE id=?', best.uid);
  return who ? { ...best, label: who.label, handle: who.handle } : null;
}
async function memberWeek(u) {
  const w = await memberWeekWinner();
  const you = !!(w && u && w.uid === u.id);
  const claimed = you ? !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', u.id, 'motw-' + weekOf(today()))) : false;
  return { winner: w ? { label: w.label, handle: w.handle, score: w.score, messages: w.msgs, games: w.plays } : null, you, claimable: you && !claimed, reward: 50 };
}
async function memberWeekClaim(u) {
  const w = await memberWeekWinner();
  if (!w || w.uid !== u.id) fail(403, 'Member of the week can claim this.');
  if (!await claimOnce(u.id, 'motw-' + weekOf(today()))) return { already: true, coins: await coinsOf(u.id) };
  await add(u.id, 50, 'Member of the week');
  return { coins: await coinsOf(u.id), paid: 50 };
}

// ---------- Goop Wrapped: your year on Goop ----------
async function wrapped(u) {
  const year = new Date().getUTCFullYear();
  const startDay = Math.floor(Date.UTC(year, 0, 1) / DAY);
  const act = await one('SELECT COALESCE(sum(msgs),0) AS n, count(*) AS days FROM user_activity WHERE uid=? AND day>=?', u.id, startDay);
  const games = num(await one("SELECT sum(n) AS n FROM earn_log WHERE uid=? AND day>=? AND kind='play'", u.id, startDay));
  const items = num(await one('SELECT count(*) AS n FROM owned_items WHERE uid=?', u.id));
  const prof = await one('SELECT joined FROM profiles WHERE uid=?', u.id);
  const joined = prof && prof.joined ? Number(prof.joined) : null;
  const memberNumber = joined ? num(await one('SELECT count(*) AS n FROM profiles WHERE joined IS NOT NULL AND joined<?', joined)) + 1 : null;
  return {
    year, messages: num(act), daysActive: Number(act?.days || 0), games,
    coins: await coinsOf(u.id), items, memberNumber,
    joinedDaysAgo: joined ? Math.max(0, Math.floor((Date.now() - joined) / DAY)) : null,
  };
}

// ---------- Routing ----------
export async function plus3Get(action, u) {
  if (action === 'jobs') return jobs(u);
  if (action === 'trade-up') return tradeUp(u);
  if (action === 'starboard') return starboard();
  if (action === 'watchlist') return watchlist();
  if (action === 'member-week') return memberWeek(u);
  if (action === 'wrapped') return wrapped(u);
  return undefined;
}
export async function plus3Post(action, u, d) {
  if (action === 'job-claim') return jobClaim(u, d);
  if (action === 'trade-up') return doTradeUp(u, d);
  if (action === 'watchlist-add') return watchAdd(u, d);
  if (action === 'watchlist-done') return watchDone(u, d);
  if (action === 'watchlist-remove') return watchRemove(u, d);
  if (action === 'member-week-claim') return memberWeekClaim(u);
  return undefined;
}
