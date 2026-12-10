// Sports extras for signed-in chat members: pick'em, game chat rooms, fantasy (NBA) and daily sports trivia.
// Anything that needs ESPN is fetched *before* the chat database is opened, so a slow upstream never holds it.
//
//   GET  /api/chat/sports/pickem/<league>/<YYYYMMDD>   my picks + how everyone picked
//   POST /api/chat/sports/pick        {league, date, game, side:'home'|'away'}
//   GET  /api/chat/sports/pickem-board                 this week's pick'em leaderboard
//   GET  /api/chat/sports/chat/<league>/<game>         last 100 messages in a game's chat
//   POST /api/chat/sports/chat        {league, game, text}
//   GET  /api/chat/sports/fantasy                      player pool, my lineup and the leaderboard
//   POST /api/chat/sports/fantasy     {add?:playerId, drop?:playerId}
//   GET  /api/chat/sports/trivia                       today's questions (or my result)
//   POST /api/chat/sports/trivia      {answers:[...]}
import { randomUUID } from 'node:crypto';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, clean, rate } from './chat-policy.mjs';
import { add } from './economy.mjs';
import { beforeSend } from './chat-extras.mjs';
import { LEAGUES, load, getJson, upstream } from './sports.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);          // Monday-based weeks, like the game tournaments
const weekStart = w => (w * 7 - 3) * DAY;
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const PICK_COINS = 10, TRIVIA_COINS = 5;

// Tables live in chat-store.mjs's schema: pickem, game_chat, fantasy, sports_trivia.

// ---------------- Pick'em ----------------
function findGame(board, id) { return (board.games || []).find(g => g.id === id); }
function winnerSide(g) {
  if (g.state !== 'post' || !g.home) return null;
  const h = Number(g.home.score), a = Number(g.away.score);
  if (g.home.winner || h > a) return 'home';
  if (g.away.winner || a > h) return 'away';
  return 'tie';
}
// Grades every finished pick. Runs every few minutes, and fetches each league/day scoreboard once.
async function settleDay(league, date, board) {
  await withStore(true, async () => {
    const picks = await all('SELECT uid,game,side FROM pickem WHERE league=? AND date=? AND result IS NULL', league, date);
    for (const p of picks) {
      const g = findGame(board, p.game); if (!g) continue;
      const w = winnerSide(g); if (!w) continue;
      const right = w === p.side ? 1 : 0;
      await run('UPDATE pickem SET result=? WHERE uid=? AND league=? AND game=? AND result IS NULL', w === 'tie' ? 2 : right, p.uid, league, p.game);
      if (right) await add(p.uid, PICK_COINS, "Pick'em");
    }
  });
}
async function settlePicks() {
  const open = await withStore(false, () => all('SELECT DISTINCT league,date FROM pickem WHERE result IS NULL LIMIT 40'));
  for (const { league, date } of open) {
    if (!LEAGUES[league]) continue;
    let board; try { board = await load(league, 'scoreboard', date); } catch { continue; }
    await settleDay(league, date, board);
  }
}
setInterval(() => settlePicks().catch(() => {}), 5 * 60e3).unref();

// ---------------- Fantasy (NBA): pick 5 players; points come from their real box scores ----------------
// Points: PTS + 1.2 REB + 1.5 AST + 3 STL + 3 BLK - TO. A player only scores in games that start while he's in your lineup.
const boxCache = new Map();        // event id -> [{id,name,team,headshot,pts}]
let pool = { at: 0, players: [], games: [] }, poolLoading = null;
const fpts = (labels, stats) => {
  const v = k => { const i = labels.indexOf(k); return i < 0 ? 0 : Number(String(stats[i]).split('-')[0]) || 0; };
  return Math.round((v('PTS') + 1.2 * v('REB') + 1.5 * v('AST') + 3 * v('STL') + 3 * v('BLK') - v('TO')) * 10) / 10;
};
async function boxScore(id) {
  if (boxCache.has(id)) return boxCache.get(id);
  const d = await getJson(`${upstream()}/apis/site/v2/sports/basketball/nba/summary?event=${encodeURIComponent(id)}`);
  const out = [];
  for (const team of d?.boxscore?.players || []) for (const s of team.statistics || []) {
    const labels = s.names || s.labels || [];
    for (const a of s.athletes || []) {
      if (a.didNotPlay || !a.stats?.length) continue;
      out.push({ id: String(a.athlete?.id || ''), name: String(a.athlete?.displayName || '').slice(0, 60), team: String(team.team?.abbreviation || '').slice(0, 6),
        headshot: /^https:\/\//.test(a.athlete?.headshot?.href || '') ? a.athlete.headshot.href : '', pts: fpts(labels, a.stats) });
    }
  }
  if (out.length) { boxCache.set(id, out); if (boxCache.size > 400) boxCache.delete(boxCache.keys().next().value); }
  return out;
}
// Finished NBA games from the last 8 days, with start times, and the player pool built from them.
async function refreshPool() {
  const games = [];
  for (let i = 0; i < 8; i++) {
    let b; try { b = await load('nba', 'scoreboard', ymd(Date.now() - i * DAY)); } catch { continue; }
    for (const g of b.games || []) if (g.state === 'post') games.push({ id: g.id, start: Date.parse(g.date) });
  }
  const totals = new Map();
  let i = 0;
  const work = async () => { while (i < games.length) { const g = games[i++]; let box = []; try { box = await boxScore(g.id); } catch {} g.box = box;
    for (const p of box) { const t = totals.get(p.id) || { ...p, total: 0, n: 0 }; t.total += p.pts; t.n++; totals.set(p.id, t); } } };
  await Promise.all([work(), work(), work()]);
  const players = [...totals.values()].map(t => ({ id: t.id, name: t.name, team: t.team, headshot: t.headshot, avg: Math.round(t.total / t.n * 10) / 10 }))
    .sort((a, b) => b.avg - a.avg).slice(0, 200);
  pool = { at: Date.now(), players, games };
}
async function getPool() {
  if (Date.now() - pool.at > 60 * 60e3 && !poolLoading) poolLoading = refreshPool().finally(() => { poolLoading = null; });
  if (!pool.players.length && poolLoading) await poolLoading;
  return pool;
}
function lineupPoints(rows) {
  let total = 0;
  for (const r of rows) for (const g of pool.games) {
    if (g.start < Number(r.added) || (r.removed != null && g.start >= Number(r.removed))) continue;
    const p = (g.box || []).find(x => x.id === r.player); if (p) total += p.pts;
  }
  return Math.round(total * 10) / 10;
}
async function payFantasy() {
  const week = weekOf(today()) - 1;
  const done = await one("SELECT value FROM site_settings WHERE key='fantasy-paid'");
  if (done && Number(done.value) >= week) return;
  const rows = await all('SELECT * FROM fantasy WHERE week=?', week);
  const by = new Map(); for (const r of rows) (by.get(r.uid) || by.set(r.uid, []).get(r.uid)).push(r);
  const ranked = [...by].map(([uid, rs]) => ({ uid, pts: lineupPoints(rs) })).filter(x => x.pts > 0).sort((a, b) => b.pts - a.pts);
  const prizes = [150, 100, 50];
  for (let k = 0; k < Math.min(3, ranked.length); k++) await add(ranked[k].uid, prizes[k], 'Fantasy sports prize');
  await run("INSERT INTO site_settings(key,value) VALUES('fantasy-paid',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(week));
}

// ---------------- Daily sports trivia, built from yesterday's real results ----------------
let triviaCache = { day: -1, qs: [] };
function seeded(seed) { let x = seed % 2147483647; if (x <= 0) x += 2147483646; return () => (x = x * 16807 % 2147483647) / 2147483647; }
async function triviaFor(day) {
  if (triviaCache.day === day) return triviaCache.qs;
  const date = ymd(day * DAY - DAY), finals = [];
  for (const lg of ['nfl', 'nba', 'nhl', 'mlb', 'epl', 'ncaaf', 'ncaab']) {
    let b; try { b = await load(lg, 'scoreboard', date); } catch { continue; }
    for (const g of b.games || []) if (g.state === 'post' && g.home && winnerSide(g) !== 'tie') finals.push({ ...g, lg: LEAGUES[lg][0] });
  }
  const rnd = seeded(day * 7919), pick = a => a[Math.floor(rnd() * a.length)];
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const qs = [], used = new Set();
  for (let tries = 0; qs.length < 5 && tries < 40 && finals.length; tries++) {
    const g = pick(finals); if (used.has(g.id)) continue; used.add(g.id);
    const w = winnerSide(g) === 'home' ? g.home : g.away, l = w === g.home ? g.away : g.home;
    const kind = qs.length % 3;
    if (kind === 0) qs.push({ q: `${g.lg}: who won ${g.away.name} at ${g.home.name}?`, options: shuffle([w.name, l.name]), answer: w.name });
    else if (kind === 1) {
      const s = Number(w.score), opts = new Set([String(s)]);
      while (opts.size < 4) opts.add(String(Math.max(0, s + Math.round((rnd() - .5) * Math.max(6, s * .4)))));
      qs.push({ q: `${g.lg}: how many did the ${w.name} score against the ${l.name}?`, options: shuffle([...opts]), answer: String(s) });
    } else {
      const m = Math.abs(Number(w.score) - Number(l.score)), opts = new Set([String(m)]);
      while (opts.size < 4) opts.add(String(Math.max(1, m + Math.round((rnd() - .5) * Math.max(6, m)))));
      qs.push({ q: `${g.lg}: by how much did the ${w.name} beat the ${l.name}?`, options: shuffle([...opts]), answer: String(m) });
    }
  }
  if (qs.length) triviaCache = { day, qs };
  return qs;
}

// ---------------- Requests ----------------
const LEAGUE = v => LEAGUES[v] ? v : fail(400, 'Unknown league.');
const GAME = v => /^\d{1,20}$/.test(String(v || '')) ? String(v) : fail(400, 'Unknown game.');
const DATE = v => /^\d{8}$/.test(String(v || '')) ? String(v) : fail(400, 'dates must be YYYYMMDD.');

export async function sportsFun(action, method, u, d) {
  const parts = action.split('/');
  if (method === 'GET' && parts[0] === 'pickem' && parts.length === 3) {
    const league = LEAGUE(parts[1]), date = DATE(parts[2]);
    const open = await withStore(false, () => one('SELECT 1 FROM pickem WHERE league=? AND date=? AND result IS NULL LIMIT 1', league, date));
    if (open) { try { await settleDay(league, date, await load(league, 'scoreboard', date)); } catch {} }
    return withStore(false, async () => {
      const mine = await all('SELECT game,side,result FROM pickem WHERE uid=? AND league=? AND date=?', u.id, league, date);
      const split = await all('SELECT game,side,count(*) AS n FROM pickem WHERE league=? AND date=? GROUP BY game,side', league, date);
      const crowd = {}; for (const r of split) (crowd[r.game] ||= { home: 0, away: 0 })[r.side] = Number(r.n);
      return { picks: Object.fromEntries(mine.map(r => [r.game, { side: r.side, result: r.result == null ? null : Number(r.result) }])), crowd, coins: PICK_COINS };
    });
  }
  if (method === 'POST' && action === 'pick') {
    rate('pick:' + u.id, 60);
    const league = LEAGUE(d.league), date = DATE(d.date), game = GAME(d.game);
    if (!['home', 'away', null].includes(d.side)) fail(400, 'Pick home or away.');
    const board = await load(league, 'scoreboard', date);
    const g = findGame(board, game);
    if (!g || !g.home) fail(404, 'That game is not on this day’s schedule.');
    if (g.state !== 'pre' || Date.parse(g.date) <= Date.now()) fail(409, 'Picks close when the game starts.');
    return withStore(true, async () => {
      if (d.side === null) { await run('DELETE FROM pickem WHERE uid=? AND league=? AND game=?', u.id, league, game); return { side: null }; }
      const n = await one('SELECT count(*) AS n FROM pickem WHERE uid=? AND week=?', u.id, weekOf(today()));
      if (Number(n.n) >= 120) fail(429, 'That’s the most picks you can make this week.');
      await run(`INSERT INTO pickem(uid,league,game,date,side,week,time) VALUES(?,?,?,?,?,?,?) ON CONFLICT(uid,league,game) DO UPDATE SET side=excluded.side, time=excluded.time`,
        u.id, league, game, date, d.side, weekOf(today()), Date.now());
      return { side: d.side };
    });
  }
  if (method === 'GET' && action === 'pickem-board') {
    return withStore(false, async () => {
      const week = weekOf(today());
      const top = await all(`SELECT u.label,u.handle,sum(p.result=1) AS won,sum(p.result=0) AS lost FROM pickem p JOIN users u ON u.id=p.uid
        WHERE p.week=? AND p.result IS NOT NULL GROUP BY p.uid ORDER BY won DESC, lost ASC LIMIT 15`, week);
      const me = await one('SELECT sum(result=1) AS won,sum(result=0) AS lost,sum(result IS NULL) AS open FROM pickem WHERE uid=? AND week=?', u.id, week);
      return { top: top.map(r => ({ label: r.label, handle: r.handle, won: Number(r.won || 0), lost: Number(r.lost || 0) })),
        me: { won: Number(me?.won || 0), lost: Number(me?.lost || 0), open: Number(me?.open || 0) }, endsAt: weekStart(week + 1) };
    });
  }
  if (parts[0] === 'chat') {
    if (method === 'GET' && parts.length === 3) {
      const room = LEAGUE(parts[1]) + ':' + GAME(parts[2]);
      return withStore(false, async () => ({ messages: (await all('SELECT id,label,text,time FROM game_chat WHERE room=? ORDER BY time DESC LIMIT 100', room)).reverse().map(m => ({ ...m, time: Number(m.time) })) }));
    }
    if (method === 'POST' && parts.length === 1) {
      const room = LEAGUE(d.league) + ':' + GAME(d.game);
      const text = clean(d.text, 'message', 400);
      return withStore(true, async () => {
        await beforeSend(u, text, false);
        const m = { id: randomUUID(), label: u.label, text, time: Date.now() };
        await run('INSERT INTO game_chat(id,room,uid,label,text,time) VALUES(?,?,?,?,?,?)', m.id, room, u.id, m.label, text, m.time);
        await run('DELETE FROM game_chat WHERE time<?', Date.now() - 3 * DAY);
        return m;
      });
    }
  }
  if (action === 'fantasy') {
    const p = await getPool();
    const week = weekOf(today());
    if (method === 'GET') return withStore(true, async () => {
      await payFantasy();
      const rows = await all('SELECT * FROM fantasy WHERE week=?', week);
      const by = new Map(); for (const r of rows) (by.get(r.uid) || by.set(r.uid, []).get(r.uid)).push(r);
      const names = new Map((await all(`SELECT id,label,handle FROM users WHERE id IN (${[...by.keys()].map(() => '?').join(',') || "''"})`, ...by.keys())).map(r => [r.id, r]));
      const board = [...by].map(([uid, rs]) => ({ label: names.get(uid)?.label || 'Someone', handle: names.get(uid)?.handle || '', pts: lineupPoints(rs), me: uid === u.id }))
        .sort((a, b) => b.pts - a.pts).slice(0, 20);
      const mine = (by.get(u.id) || []);
      const lineup = mine.filter(r => r.removed == null).map(r => ({ id: r.player, name: r.name, ...(p.players.find(x => x.id === r.player) || {}), since: Number(r.added) }));
      return { players: p.players, lineup, points: lineupPoints(mine), board, endsAt: weekStart(week + 1), prizes: [150, 100, 50], loading: !p.players.length };
    });
    if (method === 'POST') {
      rate('fantasy:' + u.id, 40);
      return withStore(true, async () => {
        const now = Date.now();
        if (d.drop != null) await run('UPDATE fantasy SET removed=? WHERE uid=? AND week=? AND player=? AND removed IS NULL', now, u.id, week, String(d.drop));
        if (d.add != null) {
          const pl = p.players.find(x => x.id === String(d.add)); if (!pl) fail(404, 'That player is not in the pool.');
          const on = await all('SELECT player FROM fantasy WHERE uid=? AND week=? AND removed IS NULL', u.id, week);
          if (on.some(r => r.player === pl.id)) return { ok: true };
          if (on.length >= 5) fail(400, 'Your lineup is full. Drop someone first.');
          await run('INSERT INTO fantasy(uid,week,player,name,added) VALUES(?,?,?,?,?)', u.id, week, pl.id, pl.name, now);
        }
        return { ok: true };
      });
    }
  }
  if (action === 'trivia') {
    const day = today();
    const qs = await triviaFor(day);
    if (method === 'GET') return withStore(false, async () => {
      const done = await one('SELECT score FROM sports_trivia WHERE uid=? AND day=?', u.id, day);
      return { questions: qs.map(({ q, options }) => ({ q, options })), done: done ? Number(done.score) : null, coins: TRIVIA_COINS };
    });
    if (method === 'POST') {
      if (!qs.length) fail(409, 'No trivia today: there were no games yesterday.');
      const answers = Array.isArray(d.answers) ? d.answers.slice(0, qs.length).map(String) : fail(400, 'Send your answers.');
      return withStore(true, async () => {
        if (await one('SELECT 1 FROM sports_trivia WHERE uid=? AND day=?', u.id, day)) fail(409, 'You already played today. New questions tomorrow.');
        const score = qs.reduce((n, q, i) => n + (answers[i] === q.answer ? 1 : 0), 0);
        await run('INSERT INTO sports_trivia(uid,day,score) VALUES(?,?,?)', u.id, day, score);
        if (score) await add(u.id, score * TRIVIA_COINS, 'Sports trivia');
        return { score, total: qs.length, answers: qs.map(q => q.answer), coins: score * TRIVIA_COINS };
      });
    }
  }
  fail(404, 'Sports endpoint not found.');
}
export { settlePicks };
