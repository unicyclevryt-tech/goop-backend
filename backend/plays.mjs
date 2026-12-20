// backend/plays.mjs
// Public play counter and trending list for the Goop home page.
//
//   POST /api/plays/hit        body {"source":"ugs","name":"Game name"}  -> 204
//   GET  /api/plays/trending   -> {"days":7,"games":[{"source","name","plays","up","down"}]}
//   POST /api/plays/rate       body {"source","name","voter","vote":1|-1|0}       -> {"up","down"}
//   GET  /api/plays/rating?source=&name=&voter=                                  -> {"up","down","mine"}
//   POST /api/plays/broken     body {"source","name","voter"}  (the game's file would not load)
//   GET  /api/plays/top        -> {"games":[{"source","name","up","down"}]}  best rated, all time
//   POST /api/plays/score      {board,name,score,voter} -> leaderboard   built-in game scores
//   GET  /api/plays/scores?board=&voter=         -> {top:[{name,score}],mine}
//   GET  /api/plays/gotw?voter=                  -> same as scores, for this week's game of the week
//   GET  /api/plays/hidden     -> {"games":[{"source","name"}]}  reported broken by 3+ visitors in 30 days
// "voter" is a random ID the browser makes for itself, so one visitor counts once.
//
// The browser sends hits as text/plain so it can use sendBeacon without a CORS preflight.
// Only counters are stored: game, day, count. No account or visitor details.
import { withStore, one, all, run } from './chat-store.mjs';
import { countActivity } from './more.mjs';
import { fail, rate, clean } from './chat-policy.mjs';
import { recordWeekly, weekly, payChampions, gotwBoard } from './economy.mjs';
import { reviews, review } from './reviews.mjs';
import { deadGames } from './plus6.mjs';

const SOURCES = new Set(['offline', 'ugs', 'seraph', 'truffled', 'ckv', 'fourgames', 'gnmath', 'multiplayer']);
const DAY = 86400000;
const WINDOW_DAYS = 7;     // what "trending" covers
const KEEP_DAYS = 30;      // older counters are deleted
const MAX_ROWS = 20000;    // stops junk names from growing the table forever
const TOP = 12;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;

let ready = null;
let cache = { at: 0, body: null };
let lastPrune = 0;

const today = () => Math.floor(Date.now() / DAY);

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

// Render puts a proxy in front of the app, so prefer the forwarded address.
// A visitor can fake this header, which at worst lets them inflate a counter.
function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

async function readJson(req) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' && type !== 'text/plain') fail(415, 'Use JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) fail(413, 'Request too large.');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'Use JSON.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Use a JSON object.');
  return data;
}

function validGame(data) {
  const source = data.source;
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!SOURCES.has(source) || !name || name.length > 160 || CONTROLS.test(name)) fail(400, 'Not a valid game.');
  return { source, name };
}

// Creates the table the first time it is needed. Safe to run on every start.
function ensure() {
  ready ||= withStore(true, async () => {
    await run('CREATE TABLE IF NOT EXISTS game_plays(source TEXT NOT NULL, name TEXT NOT NULL, day INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(source,name,day))');
    await run('CREATE INDEX IF NOT EXISTS game_plays_day ON game_plays(day)');
    await run('CREATE TABLE IF NOT EXISTS game_votes(source TEXT NOT NULL, name TEXT NOT NULL, voter TEXT NOT NULL, vote INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(source,name,voter))');
    await run('CREATE TABLE IF NOT EXISTS game_scores(board TEXT NOT NULL, voter TEXT NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(board,voter))');
    await run('CREATE TABLE IF NOT EXISTS game_broken(source TEXT NOT NULL, name TEXT NOT NULL, voter TEXT NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(source,name,voter))');
  }).catch(e => { ready = null; throw e; });
  return ready;
}

async function hit(req, res) {
  rate('plays-ip:' + clientIp(req), 60, 600000);
  const game = validGame(await readJson(req));
  await ensure();
  await withStore(true, async () => {
    const day = today();
    const seen = await one('SELECT 1 AS ok FROM game_plays WHERE source=? AND name=? LIMIT 1', game.source, game.name);
    if (!seen) {
      const total = await one('SELECT COUNT(*) AS n FROM game_plays');
      if (Number(total?.n) >= MAX_ROWS) return;
    }
    await run(
      'INSERT INTO game_plays(source,name,day,plays) VALUES(?,?,?,1) ON CONFLICT(source,name,day) DO UPDATE SET plays=plays+1',
      game.source, game.name, day
    );
    await countActivity('play');
    if (Date.now() - lastPrune > 3600000) {
      lastPrune = Date.now();
      await run('DELETE FROM game_plays WHERE day<?', day - KEEP_DAYS);
    }
  });
  res.writeHead(204);
  res.end();
}

const validVoter = v => { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(v)) fail(400, 'Not a valid visitor ID.'); return v; };
async function counts(game) {
  const r = await one('SELECT SUM(vote=1) AS up, SUM(vote=-1) AS down FROM game_votes WHERE source=? AND name=?', game.source, game.name);
  return { up: Number(r?.up || 0), down: Number(r?.down || 0) };
}
async function rate_(req, res) {
  rate('rate-ip:' + clientIp(req), 60, 600000);
  const data = await readJson(req), game = validGame(data), voter = validVoter(data.voter);
  if (![1, -1, 0].includes(data.vote)) fail(400, 'Vote 1, -1 or 0.');
  await ensure();
  let body;
  await withStore(true, async () => {
    if (data.vote === 0) await run('DELETE FROM game_votes WHERE source=? AND name=? AND voter=?', game.source, game.name, voter);
    else await run('INSERT INTO game_votes(source,name,voter,vote,day) VALUES(?,?,?,?,?) ON CONFLICT(source,name,voter) DO UPDATE SET vote=excluded.vote,day=excluded.day',
      game.source, game.name, voter, data.vote, today());
    body = await counts(game);
  });
  cache.at = 0;
  send(res, 200, body);
}
async function rating(req, res) {
  const q = new URL(req.url, 'http://local').searchParams;
  const game = validGame({ source: q.get('source'), name: q.get('name') });
  await ensure();
  let body;
  await withStore(false, async () => {
    body = await counts(game);
    const voter = q.get('voter');
    const mine = voter && /^[A-Za-z0-9_-]{8,40}$/.test(voter) ? await one('SELECT vote FROM game_votes WHERE source=? AND name=? AND voter=?', game.source, game.name, voter) : null;
    body.mine = mine ? Number(mine.vote) : 0;
  });
  send(res, 200, body);
}
let hiddenCache = { at: 0, body: null };
async function broken(req, res) {
  rate('broken-ip:' + clientIp(req), 30, 600000);
  const data = await readJson(req), game = validGame(data), voter = validVoter(data.voter);
  await ensure();
  await withStore(true, async () => {
    await run('INSERT OR REPLACE INTO game_broken(source,name,voter,day) VALUES(?,?,?,?)', game.source, game.name, voter, today());
    await run('DELETE FROM game_broken WHERE day<?', today() - KEEP_DAYS);
  });
  hiddenCache.at = 0;
  res.writeHead(204); res.end();
}
async function hidden(res) {
  if (hiddenCache.body && Date.now() - hiddenCache.at < 300000) return send(res, 200, hiddenCache.body);
  await ensure();
  let rows = [];
  await withStore(false, async () => {
    rows = await all('SELECT source,name FROM game_broken WHERE day>=? GROUP BY source,name HAVING count(*)>=3 LIMIT 2000', today() - KEEP_DAYS);
  });
  let dead = []; try { dead = await deadGames(); } catch {}
  const seenKeys = new Set(rows.map(r => r.source + '|' + r.name));
  hiddenCache = { at: Date.now(), body: { games: [...rows.map(r => ({ source: r.source, name: r.name })), ...dead.filter(g => !seenKeys.has(g.source + '|' + g.name))] } };
  send(res, 200, hiddenCache.body);
}

// Leaderboards for Goop's built-in games. Each visitor keeps their best score per board.
// "lower" boards are times in seconds, where less is better.
const BOARDS = { '2048': { max: 5000000 }, snake: { max: 400 }, flap: { max: 100000 }, word: { max: 100000 },
  'mines-easy': { lower: true, min: 1, max: 99999 }, 'mines-medium': { lower: true, min: 5, max: 99999 },
  'sudoku-easy': { lower: true, min: 20, max: 99999 }, 'sudoku-medium': { lower: true, min: 30, max: 99999 }, 'sudoku-hard': { lower: true, min: 40, max: 99999 },
  stack: { max: 10000000 }, bricks: { max: 1000000 }, pinball: { max: 10000000 },
  'nono-5': { lower: true, min: 5, max: 99999 }, 'nono-10': { lower: true, min: 20, max: 99999 }, tiles: { lower: true, min: 30, max: 99999 },
  survive: { max: 10000000 }, beats: { max: 10000000 }, typing: { max: 250 }, aim: { max: 2000 }, reaction: { lower: true, min: 100, max: 2000 },
  'memory-4': { lower: true, min: 5, max: 99999 }, 'memory-6': { lower: true, min: 15, max: 99999 }, wsearch: { lower: true, min: 20, max: 99999 }, cross: { lower: true, min: 15, max: 99999 },
  sudoku6: { lower: true, min: 10, max: 99999 }, killer: { lower: true, min: 60, max: 99999 } };
async function submitScore(req, res) {
  rate('scores-ip:' + clientIp(req), 20, 600000);
  const d = await readJson(req), board = BOARDS[d.board];
  if (!board || !Object.hasOwn(BOARDS, d.board)) fail(400, 'Unknown leaderboard.');
  const score = Number(d.score), voter = String(d.voter || '');
  if (!Number.isSafeInteger(score) || score < (board.min || 1) || score > board.max) fail(400, 'That score is not possible.');
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(voter)) fail(400, 'Missing visitor id.');
  const name = clean(d.name, 'name', 20);
  await ensure();
  await withStore(true, async () => {
    const better = board.lower ? 'excluded.score<game_scores.score' : 'excluded.score>game_scores.score';
    await run(`INSERT INTO game_scores(board,voter,name,score,day) VALUES(?,?,?,?,?) ON CONFLICT(board,voter) DO UPDATE SET
      name=excluded.name, score=CASE WHEN ${better} THEN excluded.score ELSE game_scores.score END, day=excluded.day`, d.board, voter, name, score, today());
    await recordWeekly(d.board, voter, name, score, !!board.lower);
  });
  return leaderboard(req, res, d.board, voter);
}
let championsCheckedAt = 0;
async function leaderboard(req, res, boardName, voter, extra = {}) {
  const board = BOARDS[boardName];
  if (!board || !Object.hasOwn(BOARDS, boardName)) fail(400, 'Unknown leaderboard.');
  await ensure();
  let rows = [], mine = null, week = null;
  // Once an hour, pay last week's champions (100 coins and a trophy).
  if (Date.now() - championsCheckedAt > 3600000) { championsCheckedAt = Date.now(); try { await withStore(true, payChampions); } catch (e) { console.error('Champions:', e.message); } }
  await withStore(false, async () => {
    week = await weekly(boardName, !!board.lower);
    rows = await all(`SELECT name,score FROM game_scores WHERE board=? ORDER BY score ${board.lower ? 'ASC' : 'DESC'}, day LIMIT 10`, boardName);
    if (voter && /^[A-Za-z0-9_-]{8,40}$/.test(voter)) mine = await one('SELECT name,score FROM game_scores WHERE board=? AND voter=?', boardName, voter);
  });
  send(res, 200, { ...extra, board: boardName, lower: !!board.lower, week, top: rows.map(r => ({ name: r.name, score: Number(r.score) })), mine: mine ? { name: mine.name, score: Number(mine.score) } : null });
}

let topCache = { at: 0, body: null };
// All-time best rated games: more thumbs up than down, by at least two people.
async function top(res) {
  if (topCache.body && Date.now() - topCache.at < 300000) return send(res, 200, topCache.body);
  await ensure();
  let rows = [];
  await withStore(false, async () => {
    rows = await all(`SELECT source,name,SUM(vote=1) AS up,SUM(vote=-1) AS down FROM game_votes GROUP BY source,name
      HAVING count(*)>=2 AND SUM(vote)>0 ORDER BY SUM(vote) DESC, up DESC, name LIMIT ?`, TOP);
  });
  const body = { games: rows.map(r => ({ source: r.source, name: r.name, up: Number(r.up), down: Number(r.down) })) };
  if (body.games.length) topCache = { at: Date.now(), body };
  send(res, 200, body);
}

async function trending(res) {
  if (cache.body && Date.now() - cache.at < 60000) return send(res, 200, cache.body);
  await ensure();
  let rows = [];
  await withStore(false, async () => {
    rows = await all(
      // Plays this week, nudged by ratings: each thumbs up counts as two plays, each thumbs down takes two away.
      `SELECT p.source,p.name,SUM(p.plays) AS plays,
        COALESCE((SELECT SUM(vote=1) FROM game_votes v WHERE v.source=p.source AND v.name=p.name),0) AS up,
        COALESCE((SELECT SUM(vote=-1) FROM game_votes v WHERE v.source=p.source AND v.name=p.name),0) AS down
       FROM game_plays p WHERE p.day>=? GROUP BY p.source,p.name ORDER BY SUM(p.plays)+2*(up-down) DESC, p.name LIMIT ?`,
      today() - (WINDOW_DAYS - 1), TOP
    );
  });
  const body = { days: WINDOW_DAYS, games: rows.map(r => ({ source: r.source, name: r.name, plays: Number(r.plays), up: Number(r.up), down: Number(r.down) })) };
  if (body.games.length) cache = { at: Date.now(), body }; // empty lists are not cached, so the first plays show up straight away
  send(res, 200, body);
}

export async function plays(req, res, pathname) {
  try {
    const action = pathname.slice('/api/plays/'.length);
    if (action === 'trending') {
      if (req.method !== 'GET' && req.method !== 'HEAD') fail(405, 'Method not allowed.');
      return await trending(res);
    }
    if (action === 'rate') { if (req.method !== 'POST') fail(405, 'Method not allowed.'); return await rate_(req, res); }
    if (action === 'rating') return await rating(req, res);
    if (action === 'broken') { if (req.method !== 'POST') fail(405, 'Method not allowed.'); return await broken(req, res); }
    if (action === 'hidden') return await hidden(res);
    if (action === 'top') return await top(res);
    if (action === 'score') { if (req.method !== 'POST') fail(405, 'Method not allowed.'); return await submitScore(req, res); }
    if (action === 'reviews') { const q = new URL(req.url, 'http://x').searchParams; return send(res, 200, await reviews(validGame({ source: q.get('source'), name: q.get('name') }), q.get('voter'))); }
    if (action === 'review') { if (req.method !== 'POST') fail(405, 'Method not allowed.'); const d = await readJson(req); return send(res, 200, await review(validGame(d), validVoter(d.voter), d, clientIp(req))); }
    if (action === 'gotw') { const q = new URL(req.url, 'http://x').searchParams; return await leaderboard(req, res, gotwBoard(), q.get('voter'), { gotw: true, prizes: [300, 200, 100] }); }
    if (action === 'scores') { const q = new URL(req.url, 'http://x').searchParams; return await leaderboard(req, res, q.get('board'), q.get('voter')); }
    if (action === 'hit') {
      if (req.method !== 'POST') fail(405, 'Method not allowed.');
      return await hit(req, res);
    }
    fail(404, 'Not found.');
  } catch (e) {
    if (e?.status) return send(res, e.status, { error: e.message });
    console.error('plays route failed:', e?.message || e);
    send(res, 503, { error: 'Play counts are unavailable right now.' });
  }
}
