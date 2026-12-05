// Two-player online games: Tic-Tac-Toe and Connect 4. One player creates a room and shares its
// code; the other joins. The server checks every move, so nobody can cheat by editing the page.
//
//   POST /api/duel                 {game:"ttt"|"c4", name}  -> {id, key, seat:0}
//   POST /api/duel/<id>/join       {name}                   -> {key, seat:1}
//   POST /api/duel/<id>/move       {key, move}              -> state
//   POST /api/duel/<id>/rematch    {key}                    -> state
//   GET  /api/duel/<id>                                     -> state
//
// Rooms live in memory and end after 2 idle hours.
import { randomBytes } from 'node:crypto';
import { clean } from './chat-policy.mjs';

const rooms = new Map();
const IDLE = 2 * 3600000, MAX = 1000;
const SIZES = { ttt: { w: 3, h: 3, need: 3 }, c4: { w: 7, h: 6, need: 4 } };
setInterval(() => { const now = Date.now(); for (const [k, r] of rooms) if (now - r.touched > IDLE) rooms.delete(k); }, 600000).unref();

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let size = 0; const parts = [];
  for await (const p of req) { size += p.length; if (size > 2048) throw Object.assign(Error('Request too large.'), { status: 413 }); parts.push(p); }
  try { const d = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (d && typeof d === 'object') return d; } catch {}
  throw Object.assign(Error('Use JSON.'), { status: 400 });
}
const playerName = n => { try { return clean(String(n || '').slice(0, 20), 'name', 20); } catch { return 'Player'; } };
function fresh(r) { const s = SIZES[r.game]; r.board = Array(s.w * s.h).fill(-1); r.turn = r.starter; r.winner = null; r.line = null; r.seq++; }
// Four (or three) in a row from the last move.
function winLine(r, at) {
  const { w, h, need } = SIZES[r.game], who = r.board[at], x0 = at % w, y0 = Math.floor(at / w);
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const line = [at];
    for (const sign of [1, -1]) {
      let x = x0 + dx * sign, y = y0 + dy * sign;
      while (x >= 0 && y >= 0 && x < w && y < h && r.board[y * w + x] === who) { line.push(y * w + x); x += dx * sign; y += dy * sign; }
    }
    if (line.length >= need) return line;
  }
  return null;
}
const view = r => ({ game: r.game, board: r.board, turn: r.turn, players: r.players.map(p => p ? p.name : null), winner: r.winner, line: r.line, seq: r.seq, score: r.score });

export async function duel(req, res, pathname) {
  try {
    if (pathname === '/api/duel' && req.method === 'POST') {
      const d = await body(req);
      if (!SIZES[d.game]) return send(res, 400, { error: 'Pick Tic-Tac-Toe or Connect 4.' });
      if (rooms.size >= MAX) return send(res, 503, { error: 'Too many games right now. Try again later.' });
      const id = randomBytes(4).toString('hex').slice(0, 6).toUpperCase(), key = randomBytes(12).toString('hex');
      const r = { game: d.game, players: [{ name: playerName(d.name), key }, null], starter: 0, score: [0, 0], seq: 0, touched: Date.now() };
      fresh(r); rooms.set(id, r);
      return send(res, 200, { id, key, seat: 0, ...view(r) });
    }
    const m = pathname.match(/^\/api\/duel\/([A-F0-9]{6})(?:\/(join|move|rematch))?$/);
    const r = m && rooms.get(m[1]);
    if (!r) return send(res, 404, { error: 'That game has ended or the code is wrong.' });
    r.touched = Date.now();
    if (!m[2] && req.method === 'GET') return send(res, 200, view(r));
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
    const d = await body(req);
    if (m[2] === 'join') {
      if (r.players[1]) return send(res, 409, { error: 'This game already has two players.' });
      const key = randomBytes(12).toString('hex');
      r.players[1] = { name: playerName(d.name), key }; r.seq++;
      return send(res, 200, { key, seat: 1, ...view(r) });
    }
    const seat = r.players.findIndex(p => p && p.key === d.key);
    if (seat < 0) return send(res, 403, { error: 'You are not in this game.' });
    if (m[2] === 'rematch') {
      if (r.winner === null) return send(res, 409, { error: 'Finish this round first.' });
      r.starter = 1 - r.starter; fresh(r);
      return send(res, 200, view(r));
    }
    // A move: a square for Tic-Tac-Toe, a column for Connect 4.
    if (!r.players[1]) return send(res, 409, { error: 'Wait for your friend to join.' });
    if (r.winner !== null) return send(res, 409, { error: 'This round is over.' });
    if (r.turn !== seat) return send(res, 409, { error: 'It is not your turn.' });
    const { w, h } = SIZES[r.game], move = Number(d.move);
    let at = -1;
    if (r.game === 'ttt') { if (Number.isInteger(move) && move >= 0 && move < 9 && r.board[move] === -1) at = move; }
    else if (Number.isInteger(move) && move >= 0 && move < w) { for (let y = h - 1; y >= 0; y--) if (r.board[y * w + move] === -1) { at = y * w + move; break; } }
    if (at < 0) return send(res, 400, { error: 'You cannot play there.' });
    r.board[at] = seat; r.seq++;
    const line = winLine(r, at);
    if (line) { r.winner = seat; r.line = line; r.score[seat]++; }
    else if (!r.board.includes(-1)) r.winner = -1;   // a draw
    else r.turn = 1 - seat;
    return send(res, 200, view(r));
  } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'The game server had a problem.' }); }
}
