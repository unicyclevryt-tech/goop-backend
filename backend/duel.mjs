// Online games with friends: Tic-Tac-Toe, Connect 4, chess, checkers, battleship (2 players),
// Goop Cards (2-4), trivia night and typing races (2-8). One player creates a room and shares its
// code; the others join. The server checks every move, so nobody can cheat by editing the page,
// and hidden things (card hands, ship positions) are only sent to their owner.
//
//   POST /api/duel                 {game, name}             -> {id, key, seat:0, ...state}
//   POST /api/duel/<id>/join       {name}                   -> {key, seat, ...state}
//   POST /api/duel/<id>/start      {key}                    -> state   (host, games for 3+ players)
//   POST /api/duel/<id>/move       {key, ...move}           -> state
//   POST /api/duel/<id>/rematch    {key}                    -> state
//   POST /api/duel/<id>/switch     {key, game|random:true}  -> state   (host: change game, or party roulette)
//   GET  /api/duel/<id>?key=…                               -> state
//
// Rooms live in memory and end after 2 idle hours.
import { randomBytes } from 'node:crypto';
import { clean } from './chat-policy.mjs';
import { GAMES as GAMES1 } from './duel-games.mjs';
import { GAMES2 } from './duel-games2.mjs';
import { GAMES3 } from './duel-games3.mjs';
const GAMES = { ...GAMES1, ...GAMES2, ...GAMES3 };

const rooms = new Map();
const IDLE = 2 * 3600000, MAX = 1000;
setInterval(() => { const now = Date.now(); for (const [k, r] of rooms) if (now - r.touched > IDLE) rooms.delete(k); }, 600000).unref();

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req, limit = 4096) {
  let size = 0; const parts = [];
  for await (const p of req) { size += p.length; if (size > limit) throw Object.assign(Error('Request too large.'), { status: 413 }); parts.push(p); }
  try { const d = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (d && typeof d === 'object') return d; } catch {}
  throw Object.assign(Error('Use JSON.'), { status: 400 });
}
const playerName = n => { try { return clean(String(n || '').slice(0, 20), 'name', 20); } catch { return 'Player'; } };
function begin(r) { r.winner = null; r.started = true; GAMES[r.game].init(r); r.seq++; }
function view(r, seat) {
  const g = GAMES[r.game];
  if (r.started && g.tick) g.tick(r);
  return { game: r.game, rolled: !!r.rolled, players: r.players.map(p => p ? p.name : null), min: g.min, max: g.max, seat, started: r.started,
    turn: r.started ? r.turn : null, winner: r.winner, seq: r.seq, score: r.score, ...(r.started ? g.view(r, seat) : {}) };
}

export async function duel(req, res, pathname) {
  try {
    if (pathname === '/api/duel' && req.method === 'POST') {
      const d = await body(req, 40000), g = GAMES[d.game];
      if (!g) return send(res, 400, { error: 'Pick a game.' });
      let custom = null;
      if (g.setup) { try { custom = g.setup(d); } catch (e) { return send(res, e.status || 400, { error: e.message }); } }
      if (rooms.size >= MAX) return send(res, 503, { error: 'Too many games right now. Try again later.' });
      const id = randomBytes(4).toString('hex').slice(0, 6).toUpperCase(), key = randomBytes(12).toString('hex');
      const r = { game: d.game, custom, players: [{ name: playerName(d.name), key }], starter: 0, score: Array(g.max).fill(0), seq: 0, touched: Date.now(), started: false, winner: null, turn: null };
      if (g.max === 2) r.players.push(null);
      rooms.set(id, r);
      return send(res, 200, { id, key, ...view(r, 0) });
    }
    const m = pathname.match(/^\/api\/duel\/([A-F0-9]{6})(?:\/(join|move|rematch|start|switch))?$/);
    const r = m && rooms.get(m[1]);
    if (!r) return send(res, 404, { error: 'That game has ended or the code is wrong.' });
    r.touched = Date.now();
    const g = GAMES[r.game];
    const seatOf = key => r.players.findIndex(p => p && p.key === key);
    if (!m[2] && req.method === 'GET') return send(res, 200, view(r, seatOf(new URL(req.url, 'http://x').searchParams.get('key'))));
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
    const d = await body(req);
    if (m[2] === 'join') {
      const free = g.max === 2 ? r.players.indexOf(null) : r.started || r.players.length >= g.max ? -1 : r.players.length;
      if (free < 0) return send(res, 409, { error: r.started ? 'This game has already started.' : 'This game is full.' });
      const key = randomBytes(12).toString('hex');
      r.players[free] = { name: playerName(d.name), key };
      if (g.max === 2) begin(r); else r.seq++;
      return send(res, 200, { key, ...view(r, free) });
    }
    const seat = seatOf(d.key);
    if (seat < 0) return send(res, 403, { error: 'You are not in this game.' });
    if (m[2] === 'start') {
      if (seat !== 0) return send(res, 403, { error: 'Only the person who made the game can start it.' });
      if (r.started) return send(res, 409, { error: 'It has already started.' });
      if (r.players.length < g.min) return send(res, 409, { error: 'Wait for at least one friend to join.' });
      begin(r); return send(res, 200, view(r, seat));
    }
    if (m[2] === 'switch') {
      // Change the room's game, or let the roulette pick one that fits everyone here. Same room, same code.
      if (seat !== 0) return send(res, 403, { error: 'Only the person who made the game can change it.' });
      if (r.started && r.winner === null) return send(res, 409, { error: 'Finish this round first.' });
      const n = r.players.filter(Boolean).length;
      if (r.players.includes(null) && d.random) return send(res, 409, { error: 'Wait for your friend to join first.' });
      const fits = Object.keys(GAMES).filter(k => !GAMES[k].setup && GAMES[k].min <= Math.max(n, 2) && GAMES[k].max >= n);
      const others = fits.filter(k => k !== r.game);
      const next = d.random ? others[Math.floor(Math.random() * others.length)] || r.game : d.game;
      const ok = d.random ? fits : Object.keys(GAMES).filter(k => !GAMES[k].setup && GAMES[k].max >= n && (!r.started || GAMES[k].min <= n));
      if (!ok.includes(next)) return send(res, 400, { error: n < (GAMES[next]?.min || 0) ? 'That game needs at least ' + GAMES[next].min + ' players.' : 'That game does not fit this many players.' });
      r.game = next; if (GAMES[next].max === 2 && r.players.length < 2) r.players.push(null);
      if (GAMES[next].max > 2 && r.players.includes(null)) r.players = r.players.filter(Boolean);
      r.score = Array(Math.max(GAMES[next].max, n)).fill(0); r.rolled = !!d.random;
      if (n >= GAMES[next].min && (GAMES[next].max === 2 || r.started)) begin(r); else { r.started = false; r.winner = null; r.seq++; }
      return send(res, 200, view(r, seat));
    }
    if (m[2] === 'rematch') {
      if (!r.started || r.winner === null) return send(res, 409, { error: 'Finish this round first.' });
      r.starter = (r.starter + 1) % r.players.length; begin(r);
      return send(res, 200, view(r, seat));
    }
    if (!r.started) return send(res, 409, { error: g.max === 2 ? 'Wait for your friend to join.' : 'Wait for the game to start.' });
    if (g.tick) g.tick(r);
    if (d.resign && g.max === 2) { if (r.winner === null) { r.winner = 1 - seat; r.score[1 - seat]++; r.seq++; } return send(res, 200, view(r, seat)); }
    if (r.winner !== null) return send(res, 409, { error: 'This round is over.' });
    if (r.turn !== null && r.turn !== seat) return send(res, 409, { error: 'It is not your turn.' });
    g.move(r, seat, d); r.seq++;
    return send(res, 200, view(r, seat));
  } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'The game server had a problem.' }); if (!e.status) console.error('Duel:', e); }
}
