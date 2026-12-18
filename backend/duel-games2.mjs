// More online games for "Play a friend": Reversi, Word chain, Spy words, Liar's dice, Mini golf and 8-ball pool.
// Same shape as duel-games.mjs: min/max players, init, move, view and an optional tick for timed games.
// Golf and pool shots are worked out on the server (the same physics for everyone); the page plays back the path.
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import wordListPath from 'word-list';
import { clean } from './chat-policy.mjs';

const no = msg => { throw Object.assign(Error(msg), { status: 400 }); };
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const seats = r => r.players.filter(Boolean).length;
const end = (r, winner) => { r.winner = winner; if (winner >= 0) r.score[winner] = (r.score[winner] || 0) + 1; };
const num = (v, lo, hi) => { const n = Number(v); if (!Number.isFinite(n)) no('Bad move.'); return Math.max(lo, Math.min(hi, n)); };

// ---------- Reversi: 8x8, seat 0 plays dark and goes first. Flip lines you surround. ----------
const DIRS8 = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
function flips(b, at, who) {
  if (b[at] !== -1) return [];
  const out = [], r0 = at >> 3, c0 = at & 7;
  for (const [dr, dc] of DIRS8) {
    const line = []; let r = r0 + dr, c = c0 + dc;
    while (r >= 0 && r < 8 && c >= 0 && c < 8 && b[r * 8 + c] === 1 - who) { line.push(r * 8 + c); r += dr; c += dc; }
    if (line.length && r >= 0 && r < 8 && c >= 0 && c < 8 && b[r * 8 + c] === who) out.push(...line);
  }
  return out;
}
const legal = (b, who) => b.map((_, i) => i).filter(i => flips(b, i, who).length);
const reversi = {
  min: 2, max: 2,
  init(r) { const b = Array(64).fill(-1); b[27] = b[36] = 1; b[28] = b[35] = 0; r.s = { board: b, last: null, passed: null }; r.turn = 0; },
  move(r, seat, d) {
    const s = r.s, at = Number(d.move);
    const f = Number.isInteger(at) && at >= 0 && at < 64 ? flips(s.board, at, seat) : [];
    if (!f.length) no('You cannot play there. Pick a square that flips at least one piece.');
    s.board[at] = seat; for (const i of f) s.board[i] = seat; s.last = at; s.passed = null;
    if (legal(s.board, 1 - seat).length) r.turn = 1 - seat;
    else if (legal(s.board, seat).length) { s.passed = 1 - seat; r.turn = seat; }
    else { const a = s.board.filter(x => x === 0).length, b = s.board.filter(x => x === 1).length; end(r, a === b ? -1 : a > b ? 0 : 1); }
  },
  view: (r, seat) => ({ board: r.s.board, last: r.s.last, passed: r.s.passed, moves: r.winner === null && r.turn === seat ? legal(r.s.board, seat) : [] }),
};

// ---------- Word chain: each word starts with the last letter of the one before. 3 lives; the clock takes one. ----------
let WORDS = null;
function dictionary() {
  if (!WORDS) WORDS = new Set(readFileSync(wordListPath, 'utf8').split('\n').filter(w => /^[a-z]{3,20}$/.test(w)));
  return WORDS;
}
const W_TIME = 20000;
const aliveSeats = s => s.lives.map((l, i) => l > 0 ? i : -1).filter(i => i >= 0);
function nextAlive(s, from) { const n = s.lives.length; for (let k = 1; k <= n; k++) { const i = (from + k) % n; if (s.lives[i] > 0) return i; } return from; }
function chainCheck(r) { const live = aliveSeats(r.s); if (live.length <= 1) { r.s.phase = 'done'; end(r, live.length ? live[0] : -1); return true; } return false; }
const wordchain = {
  min: 2, max: 8,
  init(r) {
    const n = seats(r), first = 'abcdefghilmnoprstw'[randomInt(18)];
    r.s = { lives: Array(n).fill(3), used: [], words: [], letter: first, until: Date.now() + W_TIME + 5000, log: [], phase: 'play' };
    r.turn = r.starter % n;
  },
  tick(r) {
    const s = r.s; if (s.phase !== 'play' || Date.now() <= s.until) return;
    const who = r.turn; s.lives[who]--;
    s.log.push(r.players[who].name + ' ran out of time' + (s.lives[who] ? ' and lost a life.' : ' and is out.'));
    if (s.log.length > 30) s.log.shift();
    r.seq++;
    if (chainCheck(r)) return;
    r.turn = nextAlive(s, who); s.until = Date.now() + W_TIME;
  },
  move(r, seat, d) {
    const s = r.s;
    const word = String(d.word || '').trim().toLowerCase();
    if (!/^[a-z]{3,20}$/.test(word)) no('Type one word of 3 or more letters.');
    if (s.letter && word[0] !== s.letter) no('Your word has to start with ' + s.letter.toUpperCase() + '.');
    if (s.used.includes(word)) no('Someone already used that word.');
    if (!dictionary().has(word)) no('That is not in the word list.');
    try { clean(word, 'message', 20); } catch { no('Pick a different word.'); }
    s.used.push(word); s.words.push({ seat, word }); if (s.words.length > 40) s.words.shift();
    s.letter = word.at(-1);
    r.turn = nextAlive(s, seat);
    // The clock gets a little shorter as the chain grows.
    s.until = Date.now() + Math.max(9000, W_TIME - s.used.length * 300);
  },
  view: r => { const s = r.s; return { lives: s.lives, words: s.words.slice(-20), letter: s.letter, left: Math.max(0, s.until - Date.now()), count: s.used.length, log: s.log.slice(-6), phase: s.phase }; },
};

// ---------- Spy words: two teams. Each spymaster gives one-word clues; their team guesses which words are theirs. ----------
const SPY_WORDS = ['apple', 'anchor', 'bank', 'bark', 'battery', 'beach', 'bear', 'bell', 'berry', 'board', 'bolt', 'bomb', 'book', 'boot', 'bottle', 'bow', 'box', 'bridge', 'brush',
  'bug', 'button', 'cake', 'camera', 'candle', 'cap', 'car', 'card', 'castle', 'cat', 'cell', 'chair', 'check', 'chest', 'circle', 'clock', 'cloud', 'coach', 'code', 'cold', 'comet',
  'cook', 'copper', 'cotton', 'court', 'crane', 'crash', 'crown', 'cycle', 'dance', 'day', 'deck', 'desk', 'diamond', 'dice', 'dog', 'dragon', 'dream', 'drill', 'drop', 'duck', 'eagle',
  'egg', 'engine', 'eye', 'face', 'fair', 'fall', 'fan', 'farm', 'fence', 'field', 'file', 'fire', 'fish', 'flag', 'flute', 'fly', 'fog', 'forest', 'fork', 'frog', 'game', 'garden',
  'gas', 'ghost', 'giant', 'glass', 'glove', 'gold', 'grass', 'green', 'ground', 'hammer', 'hand', 'hat', 'heart', 'helmet', 'hole', 'honey', 'hook', 'horn', 'horse', 'hotel', 'ice',
  'iron', 'island', 'jacket', 'jam', 'jet', 'key', 'king', 'kite', 'knife', 'knight', 'lab', 'ladder', 'lamp', 'lane', 'laser', 'lead', 'leaf', 'lemon', 'letter', 'light', 'line',
  'lion', 'lock', 'log', 'magic', 'map', 'march', 'mask', 'match', 'mine', 'mint', 'mirror', 'model', 'moon', 'mouse', 'mouth', 'mug', 'nail', 'needle', 'net', 'night', 'note',
  'nut', 'ocean', 'oil', 'orange', 'organ', 'palm', 'pan', 'paper', 'park', 'party', 'pass', 'pen', 'piano', 'pie', 'pilot', 'pin', 'pipe', 'pirate', 'pitch', 'plane', 'plant',
  'plate', 'point', 'pole', 'pool', 'port', 'press', 'queen', 'rabbit', 'race', 'radio', 'rain', 'ring', 'river', 'robot', 'rock', 'rocket', 'roll', 'root', 'rose', 'ruler',
  'saddle', 'salt', 'satellite', 'school', 'screen', 'seal', 'shadow', 'shark', 'ship', 'shoe', 'shop', 'sink', 'skate', 'sky', 'slip', 'snow', 'sock', 'soldier', 'space',
  'spell', 'spider', 'spike', 'spring', 'square', 'stamp', 'star', 'station', 'stick', 'storm', 'straw', 'string', 'sub', 'sugar', 'suit', 'sun', 'swing', 'table', 'tail', 'tank',
  'teacher', 'temple', 'tie', 'tooth', 'torch', 'tower', 'track', 'train', 'tree', 'triangle', 'trip', 'truck', 'trunk', 'tube', 'turkey', 'van', 'volcano', 'wall', 'watch', 'wave',
  'web', 'whale', 'whip', 'wind', 'window', 'witch', 'wolf', 'worm', 'yard'];
const spyTeam = seat => seat % 2;
const spy = {
  min: 4, max: 8,
  init(r) {
    const words = shuffle([...SPY_WORDS]).slice(0, 25), first = r.starter % 2;
    const kinds = shuffle([...Array(9).fill(first), ...Array(8).fill(1 - first), ...Array(7).fill('n'), 'x']);
    r.s = { cards: words.map((w, i) => ({ w, k: kinds[i] })), shown: Array(25).fill(false), team: first, phase: 'clue', clue: null, left: 0, log: [], won: null };
    r.turn = null;
  },
  move(r, seat, d) {
    const s = r.s, team = spyTeam(seat), master = seat < 2;
    if (s.phase === 'done') no('The game is over.');
    if (team !== s.team) no('Wait for the other team.');
    if (s.phase === 'clue') {
      if (!master) no('Wait for your spymaster’s clue.');
      const word = String(d.clue || '').trim().toLowerCase(), n = Number(d.n);
      if (!/^[a-z][a-z-]{1,19}$/.test(word)) no('A clue is one word.');
      if (!Number.isInteger(n) || n < 0 || n > 9) no('Pick a number from 0 to 9.');
      if (s.cards.some((c, i) => !s.shown[i] && (c.w === word || word.includes(c.w) || c.w.includes(word)))) no('Your clue cannot be (or contain) a word on the board.');
      try { clean(word, 'message', 20); } catch { no('Pick a different clue.'); }
      s.clue = { word, n, team }; s.left = n === 0 ? 25 : n + 1; s.phase = 'guess';
      s.log.push((team ? 'Blue' : 'Red') + ' clue: ' + word.toUpperCase() + ' ' + n); return;
    }
    if (master) no('Spymasters give clues; your team guesses.');
    const other = 1 - team, swap = () => { s.team = other; s.phase = 'clue'; s.clue = null; s.left = 0; };
    if (d.pass) { s.log.push(r.players[seat].name + ' ended the turn.'); return swap(); }
    const i = Number(d.guess);
    if (!Number.isInteger(i) || i < 0 || i > 24 || s.shown[i]) no('Pick a word that is still hidden.');
    s.shown[i] = true; const k = s.cards[i].k;
    s.log.push(r.players[seat].name + ' picked ' + s.cards[i].w.toUpperCase() + ': ' + (k === 'x' ? 'the trap!' : k === 'n' ? 'nobody’s' : k === team ? 'right!' : 'the other team’s'));
    if (s.log.length > 30) s.log.shift();
    const cleared = t => s.cards.every((c, j) => c.k !== t || s.shown[j]);
    const win = t => { s.won = t; s.phase = 'done'; for (let j = 0; j < r.score.length; j++) if (spyTeam(j) === t && r.players[j]) r.score[j] = (r.score[j] || 0) + 1; r.winner = -1; };
    if (k === 'x') return win(other);
    if (cleared(0) || cleared(1)) return win(cleared(team) ? team : other);
    if (k !== team) return swap();
    if (--s.left <= 0) swap();
  },
  view(r, seat) {
    const s = r.s, master = seat >= 0 && seat < 2, over = s.phase === 'done';
    return { cards: s.cards.map((c, i) => ({ w: c.w, k: over || master || s.shown[i] ? c.k : null })), shown: s.shown, team: s.team, phase: s.phase, clue: s.clue, left: s.left === 25 ? null : s.left,
      log: s.log.slice(-8), won: s.won, myTeam: seat >= 0 ? spyTeam(seat) : null, master,
      remaining: [0, 1].map(t => s.cards.filter((c, j) => c.k === t && !s.shown[j]).length) };
  },
};

// ---------- Liar's dice: everyone hides 5 dice. Raise the bid or call "liar". Ones are wild. ----------
const roll = n => Array.from({ length: n }, () => 1 + randomInt(6));
function diceRound(r, starter) {
  const s = r.s; s.dice = s.counts.map(n => roll(n)); s.bid = null; r.turn = starter;
}
const liars = {
  min: 2, max: 6,
  init(r) { const n = seats(r); r.s = { counts: Array(n).fill(5), dice: [], bid: null, reveal: null, round: 1 }; diceRound(r, r.starter % n); },
  move(r, seat, d) {
    const s = r.s, total = s.counts.reduce((a, b) => a + b, 0);
    if (d.liar) {
      if (!s.bid) no('Make the first bid.');
      const { qty, face, seat: bidder } = s.bid;
      const count = s.dice.flat().filter(v => v === face || v === 1).length;
      const loser = count >= qty ? seat : bidder;
      s.counts[loser]--;
      s.reveal = { dice: s.dice, bid: s.bid, caller: seat, count, loser, out: !s.counts[loser] };
      const live = s.counts.map((c, i) => c ? i : -1).filter(i => i >= 0);
      if (live.length === 1) { r.turn = null; return end(r, live[0]); }
      s.round++;
      let next = loser; if (!s.counts[next]) { const n = s.counts.length; for (let k = 1; k <= n; k++) if (s.counts[(loser + k) % n]) { next = (loser + k) % n; break; } }
      return diceRound(r, next);
    }
    const qty = Number(d.qty), face = Number(d.face);
    if (!Number.isInteger(qty) || !Number.isInteger(face) || face < 2 || face > 6 || qty < 1 || qty > total) no('Bid a number of dice and a face from 2 to 6 (ones are wild).');
    if (s.bid && !(qty > s.bid.qty || (qty === s.bid.qty && face > s.bid.face))) no('Bid more dice, or the same number of a higher face, than ' + s.bid.qty + ' × ' + s.bid.face + '.');
    s.bid = { qty, face, seat };
    const n = s.counts.length; for (let k = 1; k <= n; k++) if (s.counts[(seat + k) % n]) { r.turn = (seat + k) % n; break; }
  },
  view(r, seat) {
    const s = r.s, over = r.winner !== null;
    return { counts: s.counts, mine: seat >= 0 ? (s.dice[seat] || []) : [], all: over ? s.dice : null, bid: s.bid, reveal: s.reveal, round: s.round, total: s.counts.reduce((a, b) => a + b, 0) };
  },
};

// ---------- Shared shot physics for mini golf and pool ----------
function hitRect(b, rad, w, bounce) {
  const cx = Math.max(w[0], Math.min(b.x, w[2])), cy = Math.max(w[1], Math.min(b.y, w[3]));
  let dx = b.x - cx, dy = b.y - cy, d = Math.hypot(dx, dy);
  if (d >= rad) return false;
  if (d < 1e-6) { // centre inside the block: push out the nearest side
    const opts = [[b.x - w[0], -1, 0], [w[2] - b.x, 1, 0], [b.y - w[1], 0, -1], [w[3] - b.y, 0, 1]].sort((a, c) => a[0] - c[0])[0];
    dx = opts[1]; dy = opts[2]; d = 1;
  }
  const nx = dx / d, ny = dy / d, dot = b.vx * nx + b.vy * ny;
  b.x = cx + nx * rad; b.y = cy + ny * rad;
  if (dot < 0) { b.vx -= (1 + bounce) * dot * nx; b.vy -= (1 + bounce) * dot * ny; }
  return true;
}

// ---------- Mini golf: 9 holes on a 1000 x 600 course. Lowest total wins. ----------
const HOLES = [
  { par: 2, tee: [120, 300], cup: [880, 300], walls: [], sand: [] },
  { par: 3, tee: [120, 300], cup: [880, 300], walls: [[450, 140, 550, 460]], sand: [] },
  { par: 3, tee: [110, 470], cup: [860, 130], walls: [[0, 0, 650, 330]], sand: [] },
  { par: 4, tee: [110, 100], cup: [900, 510], walls: [[300, 0, 340, 430], [640, 170, 680, 600]], sand: [] },
  { par: 3, tee: [110, 300], cup: [890, 300], walls: [[300, 0, 330, 200], [300, 400, 330, 600]], sand: [[430, 160, 620, 440]] },
  { par: 3, tee: [110, 500], cup: [900, 100], walls: [[480, 0, 520, 255], [480, 345, 520, 600]], sand: [[700, 380, 900, 560]] },
  { par: 3, tee: [110, 300], cup: [840, 300], walls: [[700, 190, 950, 210], [700, 390, 950, 410], [930, 190, 950, 410], [420, 250, 450, 350]], sand: [] },
  { par: 3, tee: [100, 300], cup: [900, 300], walls: [[300, 100, 340, 140], [300, 280, 340, 320], [300, 460, 340, 500], [500, 190, 540, 230], [500, 370, 540, 410], [700, 100, 740, 140], [700, 280, 740, 320], [700, 460, 740, 500]], sand: [] },
  { par: 4, tee: [100, 500], cup: [150, 140], walls: [[0, 270, 800, 320]], sand: [[400, 40, 600, 230]] },
];
const G_W = 1000, G_H = 600, G_R = 8, CUP_R = 13, G_MAXSHOTS = 8;
const BORDER = [[-100, -100, G_W + 100, 0], [-100, G_H, G_W + 100, G_H + 100], [-100, 0, 0, G_H], [G_W, 0, G_W + 100, G_H]];
function golfShot(hole, from, angle, power) {
  const b = { x: from[0], y: from[1], vx: Math.cos(angle) * power * 1500, vy: Math.sin(angle) * power * 1500 };
  const dt = 1 / 120, path = [[Math.round(b.x), Math.round(b.y)]];
  for (let step = 0; step < 120 * 14; step++) {
    b.x += b.vx * dt; b.y += b.vy * dt;
    for (const w of [...BORDER, ...hole.walls]) hitRect(b, G_R, w, 0.75);
    const inSand = hole.sand.some(s => b.x > s[0] && b.x < s[2] && b.y > s[1] && b.y < s[3]);
    const sp = Math.hypot(b.vx, b.vy), drag = (inSand ? 900 : 170) * dt + sp * (inSand ? 0.04 : 0.006);
    const k = sp > drag ? (sp - drag) / sp : 0; b.vx *= k; b.vy *= k;
    const dc = Math.hypot(b.x - hole.cup[0], b.y - hole.cup[1]);
    if (dc < CUP_R && Math.hypot(b.vx, b.vy) < 520) { path.push([hole.cup[0], hole.cup[1]]); return { path, x: hole.cup[0], y: hole.cup[1], in: true }; }
    if (step % 3 === 0) path.push([Math.round(b.x), Math.round(b.y)]);
    if (Math.hypot(b.vx, b.vy) < 6) break;
  }
  path.push([Math.round(b.x), Math.round(b.y)]);
  return { path, x: b.x, y: b.y, in: false };
}
function golfHole(r) {
  const s = r.s, h = HOLES[s.hole];
  s.balls = s.cards.map(() => ({ x: h.tee[0], y: h.tee[1], done: false, shots: 0 }));
  r.turn = (r.starter + s.hole) % s.cards.length;
}
const golf = {
  min: 2, max: 4,
  init(r) { const n = seats(r); r.s = { hole: 0, cards: Array.from({ length: n }, () => []), balls: [], shot: null, shotId: 0 }; golfHole(r); },
  move(r, seat, d) {
    const s = r.s, ball = s.balls[seat], h = HOLES[s.hole];
    if (ball.done) no('You already finished this hole.');
    const angle = num(d.angle, -10, 10), power = num(d.power, 0.02, 1);
    const res = golfShot(h, [ball.x, ball.y], angle, power);
    ball.shots++; ball.x = res.x; ball.y = res.y;
    s.shot = { id: ++s.shotId, seat, path: res.path, in: res.in, hole: s.hole };
    if (res.in || ball.shots >= G_MAXSHOTS) { ball.done = true; s.cards[seat][s.hole] = res.in ? ball.shots : G_MAXSHOTS + 1; }
    const n = s.balls.length;
    if (s.balls.every(b => b.done)) {
      if (s.hole === HOLES.length - 1) {
        const tot = s.cards.map(c => c.reduce((a, b) => a + b, 0)), best = Math.min(...tot);
        r.turn = null; return end(r, tot.filter(t => t === best).length > 1 ? -1 : tot.indexOf(best));
      }
      s.hole++; return golfHole(r);
    }
    // Whoever is farthest from the cup goes next, like real golf.
    const left = s.balls.map((b, i) => ({ i, d: b.done ? -1 : Math.hypot(b.x - h.cup[0], b.y - h.cup[1]) })).filter(x => x.d >= 0);
    r.turn = n > 1 ? left.sort((a, b) => b.d - a.d)[0].i : seat;
  },
  view: r => { const s = r.s, h = HOLES[s.hole]; return { hole: s.hole, holes: HOLES.length, course: { w: G_W, h: G_H, ...h }, pars: HOLES.map(x => x.par), cards: s.cards, balls: s.balls.map(b => ({ x: Math.round(b.x), y: Math.round(b.y), done: b.done, shots: b.shots })), shot: s.shot, ballR: G_R, cupR: CUP_R }; },
};

// ---------- 8-ball pool on a 1000 x 500 table. Seat 0 breaks. Solids are 1-7, stripes 9-15. ----------
const P_W = 1000, P_H = 500, P_R = 13, POCKET_R = 25;
const POCKETS = [[0, 0], [P_W / 2, -8], [P_W, 0], [0, P_H], [P_W / 2, P_H + 8], [P_W, P_H]];
function rack() {
  const balls = [{ n: 0, x: 250, y: 250 }], order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 13, 5, 14, 6, 15, 7];
  let k = 0;
  for (let col = 0; col < 5; col++) for (let row = 0; row <= col; row++) {
    balls.push({ n: order[k++], x: 700 + col * P_R * 1.75, y: 250 + (row - col / 2) * (P_R * 2 + 0.5) });
  }
  return balls;
}
const group = n => n >= 1 && n <= 7 ? 0 : n >= 9 ? 1 : null;
function poolShot(balls, angle, power) {
  const live = balls.map(b => ({ ...b, vx: 0, vy: 0 }));
  live[0].vx = Math.cos(angle) * power * 2200; live[0].vy = Math.sin(angle) * power * 2200;
  const dt = 1 / 240, frames = [], potted = []; let first = null, rails = 0;
  for (let step = 0; step < 240 * 14; step++) {
    let moving = false;
    for (const b of live) {
      if (b.gone) continue;
      b.x += b.vx * dt; b.y += b.vy * dt;
      for (const [px, py] of POCKETS) if (Math.hypot(b.x - px, b.y - py) < POCKET_R) { b.gone = true; potted.push(b.n); break; }
      if (b.gone) continue;
      if (b.x < P_R) { b.x = P_R; b.vx = Math.abs(b.vx) * 0.78; rails++; } else if (b.x > P_W - P_R) { b.x = P_W - P_R; b.vx = -Math.abs(b.vx) * 0.78; rails++; }
      if (b.y < P_R) { b.y = P_R; b.vy = Math.abs(b.vy) * 0.78; rails++; } else if (b.y > P_H - P_R) { b.y = P_H - P_R; b.vy = -Math.abs(b.vy) * 0.78; rails++; }
    }
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], c = live[j]; if (a.gone || c.gone) continue;
      const dx = c.x - a.x, dy = c.y - a.y, d = Math.hypot(dx, dy);
      if (d >= P_R * 2 || d < 1e-6) continue;
      const nx = dx / d, ny = dy / d, rel = (a.vx - c.vx) * nx + (a.vy - c.vy) * ny;
      const push = (P_R * 2 - d) / 2; a.x -= nx * push; a.y -= ny * push; c.x += nx * push; c.y += ny * push;
      if (rel <= 0) continue;
      if (first === null && (a.n === 0 || c.n === 0)) first = a.n === 0 ? c.n : a.n;
      const imp = rel * 0.97; a.vx -= imp * nx; a.vy -= imp * ny; c.vx += imp * nx; c.vy += imp * ny;
    }
    for (const b of live) {
      if (b.gone) continue;
      const sp = Math.hypot(b.vx, b.vy), drag = 260 * dt + sp * 0.0016, k = sp > drag ? (sp - drag) / sp : 0;
      b.vx *= k; b.vy *= k; if (k > 0) moving = true;
    }
    if (step % 12 === 0) frames.push(live.map(b => b.gone ? null : [Math.round(b.x), Math.round(b.y)]));
    if (!moving) break;
  }
  frames.push(live.map(b => b.gone ? null : [Math.round(b.x), Math.round(b.y)]));
  return { balls: live.filter(b => !b.gone).map(b => ({ n: b.n, x: b.x, y: b.y })), potted, first, rails, frames, order: live.map(b => b.n) };
}
const pool = {
  min: 2, max: 2,
  init(r) { r.s = { balls: rack(), groups: [null, null], inHand: false, shot: null, shotId: 0, note: 'Break!', broke: false }; r.turn = r.starter; },
  move(r, seat, d) {
    const s = r.s;
    if (s.inHand && d.place) {
      const x = num(d.place.x, P_R, P_W - P_R), y = num(d.place.y, P_R, P_H - P_R);
      if (s.balls.some(b => b.n !== 0 && Math.hypot(b.x - x, b.y - y) < P_R * 2)) no('Put the cue ball somewhere free.');
      const cue = s.balls.find(b => b.n === 0); cue.x = x; cue.y = y;
    }
    const angle = num(d.angle, -10, 10), power = num(d.power, 0.03, 1);
    const mine = s.groups[seat], left = n => s.balls.some(b => group(b.n) === n);
    const onEight = mine !== null && !left(mine);
    const res = poolShot(s.balls, angle, power);
    s.balls = res.balls; s.inHand = false;
    s.shot = { id: ++s.shotId, seat, frames: res.frames, order: res.order, potted: res.potted };
    const cuePotted = res.potted.includes(0), eight = res.potted.includes(8);
    let foul = cuePotted ? 'The cue ball went in.' : res.first === null ? 'The cue ball did not hit anything.' : null;
    if (!foul && mine !== null && !onEight && group(res.first) !== mine) foul = 'You hit the other player’s ball first.';
    if (!foul && mine !== null && onEight && res.first !== 8) foul = 'You had to hit the 8 ball first.';
    if (!foul && mine === null && res.first === 8 && s.broke) foul = 'You cannot hit the 8 ball first on an open table.';
    const name = r.players[seat].name, other = r.players[1 - seat].name;
    if (eight) {
      s.broke = true;
      if (onEight && !foul) { s.note = name + ' sank the 8 ball and wins!'; r.turn = null; return end(r, seat); }
      s.note = name + ' sank the 8 ball too early. ' + other + ' wins!'; r.turn = null; return end(r, 1 - seat);
    }
    if (cuePotted) { let x = 250; while (x > P_R && s.balls.some(b => Math.hypot(b.x - x, b.y - 250) < P_R * 2)) x -= P_R; s.balls.push({ n: 0, x, y: 250 }); }
    const own = res.potted.filter(n => n !== 0);
    if (!foul && mine === null && own.length && s.broke) { const g = group(own[0]); s.groups[seat] = g; s.groups[1 - seat] = 1 - g; }
    s.broke = true;
    const g = s.groups[seat];
    const keep = !foul && own.length && (g === null || own.some(n => group(n) === g));
    if (foul) { s.note = 'Foul: ' + foul + ' ' + other + ' can place the cue ball anywhere.'; s.inHand = true; r.turn = 1 - seat; }
    else if (keep) { s.note = name + ' potted ' + own.join(', ') + ' and goes again.'; }
    else { s.note = own.length ? name + ' potted ' + own.join(', ') + '. ' + other + '’s turn.' : other + '’s turn.'; r.turn = 1 - seat; }
  },
  view: r => { const s = r.s; return { table: { w: P_W, h: P_H, r: P_R, pocket: POCKET_R, pockets: POCKETS }, balls: s.balls.map(b => ({ n: b.n, x: Math.round(b.x), y: Math.round(b.y) })), groups: s.groups, inHand: s.inHand, shot: s.shot, note: s.note }; },
};


// ---------- Host a quiz: the host writes the questions; everyone else answers on their own screen. ----------
const QZ_REVEAL = 5000;
const quiz = {
  min: 2, max: 30,
  // Checked when the room is made: up to 30 questions, 2-4 answers each, 5-60 seconds per question.
  setup(d) {
    const title = clean(String(d.title || 'Quiz').slice(0, 60), 'message', 60);
    const qs = Array.isArray(d.questions) ? d.questions.slice(0, 30) : [];
    const out = qs.map(q => {
      const text = clean(String(q?.q || '').slice(0, 200), 'message', 200);
      const answers = (Array.isArray(q?.answers) ? q.answers : []).map(a => String(a || '').trim().slice(0, 80)).filter(Boolean).slice(0, 4).map(a => clean(a, 'message', 80));
      const right = Number(q?.right);
      if (answers.length < 2 || !Number.isInteger(right) || right < 0 || right >= answers.length) no('Each question needs at least 2 answers and one marked right.');
      return { q: text, answers, right, secs: Math.max(5, Math.min(60, Math.round(Number(q?.secs) || 20))) };
    });
    if (!out.length) no('Add at least one question.');
    return { title, questions: out };
  },
  init(r) {
    const n = seats(r);
    r.s = { i: 0, phase: 'question', until: Date.now() + r.custom.questions[0].secs * 1000, answers: {}, points: Array(n).fill(0), reveal: null };
    r.turn = null;
  },
  tick(r) {
    const s = r.s, now = Date.now(), qs = r.custom.questions, players = s.points.length - 1;
    if (s.phase === 'question' && (now > s.until || Object.keys(s.answers).length >= players)) {
      const q = qs[s.i], right = [], time = q.secs * 1000;
      for (const [seat, a] of Object.entries(s.answers)) if (a.k === q.right) { s.points[seat] += 500 + Math.round(500 * Math.max(0, s.until - a.at) / time); right.push(Number(seat)); }
      const counts = q.answers.map((_, k) => Object.values(s.answers).filter(a => a.k === k).length);
      s.reveal = { answer: q.right, right, counts }; s.phase = 'reveal'; s.until = now + QZ_REVEAL; r.seq++;
    } else if (s.phase === 'reveal' && now > s.until) {
      s.i++; s.reveal = null; s.answers = {}; r.seq++;
      if (s.i >= qs.length) {
        s.phase = 'done'; const pts = s.points.map((p, i) => i === 0 ? -1 : p), best = Math.max(...pts);
        end(r, pts.filter(p => p === best).length > 1 ? -1 : pts.indexOf(best));
      } else { s.phase = 'question'; s.until = now + qs[s.i].secs * 1000; }
    }
  },
  move(r, seat, d) {
    const s = r.s;
    if (seat === 0) { if (d.skip && s.phase === 'question') { s.until = 0; quiz.tick(r); return; } no('You are the host. Watch the answers come in.'); }
    const k = Number(d.answer), q = r.custom.questions[s.i];
    if (s.phase !== 'question') no('Wait for the next question.');
    if (s.answers[seat]) no('You already answered.');
    if (!Number.isInteger(k) || k < 0 || k >= q.answers.length) no('Pick an answer.');
    s.answers[seat] = { k, at: Date.now() };
    quiz.tick(r);
  },
  view(r, seat) {
    const s = r.s, qs = r.custom.questions, q = qs[Math.min(s.i, qs.length - 1)];
    return { title: r.custom.title, phase: s.phase, number: s.i + 1, of: qs.length, question: q.q, options: q.answers, left: Math.max(0, s.until - Date.now()), points: s.points,
      answered: Object.keys(s.answers).map(Number), mine: s.answers[seat]?.k ?? null, reveal: s.reveal, host: seat === 0 };
  },
};

export const GAMES2 = { reversi, words: wordchain, spy, liars, golf, pool, quiz };
export const _test = { golfShot, HOLES, poolShot, rack, dictionary };
