// The rules of the online games in "Play a friend". Each game has:
//   min/max   players          init(r)            a new round
//   move(r, seat, d)           checks and makes a move (throws a message when it isn't allowed)
//   view(r, seat)              what that player may see (hidden hands and ships stay hidden)
//   tick(r)                    optional: moves timed games on (trivia questions, typing races)
// A round ends by setting r.winner (a seat, or -1 for a draw).
import { randomInt } from 'node:crypto';
import { TRIVIA, PASSAGES } from './duel-content.mjs';

export const no = msg => { throw Object.assign(Error(msg), { status: 400 }); };
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const seats = r => r.players.filter(Boolean).length;
const end = (r, winner) => { r.winner = winner; if (winner >= 0) r.score[winner] = (r.score[winner] || 0) + 1; };

// ---------- Tic-Tac-Toe and Connect 4 ----------
function lineGame(w, h, need, drop) {
  const winLine = (b, at) => {
    const who = b[at], x0 = at % w, y0 = Math.floor(at / w);
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const line = [at];
      for (const sign of [1, -1]) {
        let x = x0 + dx * sign, y = y0 + dy * sign;
        while (x >= 0 && y >= 0 && x < w && y < h && b[y * w + x] === who) { line.push(y * w + x); x += dx * sign; y += dy * sign; }
      }
      if (line.length >= need) return line;
    }
    return null;
  };
  return {
    min: 2, max: 2,
    init(r) { r.s = { board: Array(w * h).fill(-1), line: null }; r.turn = r.starter; },
    move(r, seat, d) {
      const s = r.s, move = Number(d.move); let at = -1;
      if (!drop) { if (Number.isInteger(move) && move >= 0 && move < w * h && s.board[move] === -1) at = move; }
      else if (Number.isInteger(move) && move >= 0 && move < w) { for (let y = h - 1; y >= 0; y--) if (s.board[y * w + move] === -1) { at = y * w + move; break; } }
      if (at < 0) no('You cannot play there.');
      s.board[at] = seat;
      const line = winLine(s.board, at);
      if (line) { s.line = line; end(r, seat); }
      else if (!s.board.includes(-1)) end(r, -1);
      else r.turn = 1 - seat;
    },
    view: r => ({ board: r.s.board, line: r.s.line }),
  };
}

// ---------- Chess (seat 0 plays white). Squares 0..63, 0 = a8, 63 = h1. ----------
const KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KG = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]], ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const at = (b, r, c) => r >= 0 && r < 8 && c >= 0 && c < 8 ? b[r * 8 + c] : null;
function attacked(b, sq, by) {
  const r = sq >> 3, c = sq & 7, foe = by;
  const pr = by === 'w' ? r + 1 : r - 1;
  for (const dc of [-1, 1]) if (at(b, pr, c + dc) === foe + 'P') return true;
  for (const [dr, dc] of KN) if (at(b, r + dr, c + dc) === foe + 'N') return true;
  for (const [dr, dc] of KG) if (at(b, r + dr, c + dc) === foe + 'K') return true;
  for (const [dirs, kinds] of [[DIAG, 'BQ'], [ORTH, 'RQ']]) for (const [dr, dc] of dirs) {
    for (let i = 1; ; i++) {
      const p = at(b, r + dr * i, c + dc * i);
      if (p === null) break;
      if (p) { if (p[0] === foe && kinds.includes(p[1])) return true; break; }
    }
  }
  return false;
}
function pseudo(s, me) {
  const b = s.board, out = [], foe = me === 'w' ? 'b' : 'w';
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq]; if (!p || p[0] !== me) continue;
    const r = sq >> 3, c = sq & 7, add = (to, extra = {}) => out.push({ from: sq, to, ...extra });
    const slide = dirs => { for (const [dr, dc] of dirs) for (let i = 1; ; i++) { const t = at(b, r + dr * i, c + dc * i); if (t === null) break; if (t && t[0] === me) break; add((r + dr * i) * 8 + c + dc * i); if (t) break; } };
    switch (p[1]) {
      case 'P': {
        const dir = me === 'w' ? -1 : 1, startRow = me === 'w' ? 6 : 1, lastRow = me === 'w' ? 0 : 7;
        const push = to => { if ((to >> 3) === lastRow) for (const promo of 'QRBN') add(to, { promo }); else add(to); };
        if (at(b, r + dir, c) === '') { push((r + dir) * 8 + c); if (r === startRow && at(b, r + 2 * dir, c) === '') add((r + 2 * dir) * 8 + c); }
        for (const dc of [-1, 1]) {
          const t = at(b, r + dir, c + dc), to = (r + dir) * 8 + c + dc;
          if (t && t[0] === foe) push(to);
          else if (t === '' && to === s.ep) add(to, { ep: true });
        }
        break;
      }
      case 'N': for (const [dr, dc] of KN) { const t = at(b, r + dr, c + dc); if (t !== null && (!t || t[0] === foe)) add((r + dr) * 8 + c + dc); } break;
      case 'B': slide(DIAG); break;
      case 'R': slide(ORTH); break;
      case 'Q': slide(DIAG); slide(ORTH); break;
      case 'K': {
        for (const [dr, dc] of KG) { const t = at(b, r + dr, c + dc); if (t !== null && (!t || t[0] === foe)) add((r + dr) * 8 + c + dc); }
        const row = me === 'w' ? 56 : 0;
        if (sq === row + 4 && !attacked(b, sq, foe)) {
          if (s.castle[me + 'K'] && !b[row + 5] && !b[row + 6] && b[row + 7] === me + 'R' && !attacked(b, row + 5, foe) && !attacked(b, row + 6, foe)) add(row + 6, { castle: 'K' });
          if (s.castle[me + 'Q'] && !b[row + 3] && !b[row + 2] && !b[row + 1] && b[row] === me + 'R' && !attacked(b, row + 3, foe) && !attacked(b, row + 2, foe)) add(row + 2, { castle: 'Q' });
        }
      }
    }
  }
  return out;
}
function applyChess(s, m) {
  const b = s.board.slice(), p = b[m.from], me = p[0], captured = b[m.to] || (m.ep ? 'P' : '');
  b[m.to] = m.promo ? me + m.promo : p; b[m.from] = '';
  if (m.ep) b[m.to + (me === 'w' ? 8 : -8)] = '';
  if (m.castle) { const row = me === 'w' ? 56 : 0; if (m.castle === 'K') { b[row + 5] = b[row + 7]; b[row + 7] = ''; } else { b[row + 3] = b[row]; b[row] = ''; } }
  const castle = { ...s.castle };
  if (p[1] === 'K') castle[me + 'K'] = castle[me + 'Q'] = false;
  for (const [sq, right] of [[56, 'wQ'], [63, 'wK'], [0, 'bQ'], [7, 'bK']]) if (m.from === sq || m.to === sq) castle[right] = false;
  const ep = p[1] === 'P' && Math.abs(m.to - m.from) === 16 ? (m.to + m.from) / 2 : -1;
  return { board: b, castle, ep, color: me === 'w' ? 'b' : 'w', quiet: p[1] === 'P' || captured ? 0 : s.quiet + 1, last: [m.from, m.to] };
}
function legalChess(s) {
  const me = s.color, foe = me === 'w' ? 'b' : 'w';
  return pseudo(s, me).filter(m => { const n = applyChess(s, m); return !attacked(n.board, n.board.indexOf(me + 'K'), foe); });
}
const chess = {
  min: 2, max: 2,
  init(r) {
    const back = 'RNBQKBNR', board = Array(64).fill('');
    for (let c = 0; c < 8; c++) { board[c] = 'b' + back[c]; board[8 + c] = 'bP'; board[48 + c] = 'wP'; board[56 + c] = 'w' + back[c]; }
    // The starter plays white; seats swap colours each rematch.
    r.s = { board, castle: { wK: true, wQ: true, bK: true, bQ: true }, ep: -1, color: 'w', quiet: 0, last: null, white: r.starter, check: false };
    r.turn = r.starter;
  },
  move(r, seat, d) {
    const s = r.s, list = legalChess(s);
    const m = list.find(x => x.from === Number(d.from) && x.to === Number(d.to) && (!x.promo || x.promo === (d.promo || 'Q')));
    if (!m) no('That move is not allowed.');
    r.s = { ...applyChess(s, m), white: s.white };
    const n = r.s, foe = n.color === 'w' ? 'b' : 'w';
    n.check = attacked(n.board, n.board.indexOf(n.color + 'K'), foe);
    const left = n.board.filter(Boolean);
    if (!legalChess(n).length) end(r, n.check ? seat : -1);
    else if (n.quiet >= 100 || left.length === 2 || (left.length === 3 && left.some(p => /[BN]$/.test(p)))) end(r, -1);
    else r.turn = 1 - seat;
  },
  view(r, seat) {
    const s = r.s, mine = seat >= 0 && r.turn === seat && r.winner === null;
    return { board: s.board, white: s.white, check: s.check, last: s.last, moves: mine ? legalChess(s).map(m => [m.from, m.to, m.promo || '']) : [] };
  },
};

// ---------- Checkers: seat 0 starts at the bottom and moves up. Captures are required. ----------
// A square holds -1 (empty) or seat*2 + (king ? 1 : 0).
const dirsFor = p => p % 2 ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : (p >> 1) === 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
function checkersMoves(s, seat) {
  const b = s.board, caps = [], steps = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq]; if (p < 0 || (p >> 1) !== seat || (s.chain !== null && sq !== s.chain)) continue;
    const r = sq >> 3, c = sq & 7;
    for (const [dr, dc] of dirsFor(p)) {
      const mid = at(b, r + dr, c + dc), land = at(b, r + 2 * dr, c + 2 * dc);
      if (mid !== null && mid >= 0 && (mid >> 1) !== seat && land === -1) caps.push({ from: sq, to: (r + 2 * dr) * 8 + c + 2 * dc, over: (r + dr) * 8 + c + dc });
      if (mid === -1) steps.push({ from: sq, to: (r + dr) * 8 + c + dc });
    }
  }
  return caps.length || s.chain !== null ? caps : steps;
}
const checkers = {
  min: 2, max: 2,
  init(r) {
    const board = Array(64).fill(-1);
    for (let sq = 0; sq < 64; sq++) { const row = sq >> 3; if ((row + (sq & 7)) % 2 === 1) { if (row < 3) board[sq] = 2; else if (row > 4) board[sq] = 0; } }
    r.s = { board, chain: null, quiet: 0, last: null }; r.turn = r.starter;
  },
  move(r, seat, d) {
    const s = r.s, m = checkersMoves(s, seat).find(x => x.from === Number(d.from) && x.to === Number(d.to));
    if (!m) no(s.chain !== null ? 'Keep jumping with the same piece.' : 'That move is not allowed (remember, you have to jump when you can).');
    let p = s.board[m.from]; s.board[m.from] = -1;
    const crowned = p % 2 === 0 && (m.to >> 3) === (seat === 0 ? 0 : 7);
    if (crowned) p += 1;
    s.board[m.to] = p; s.last = [m.from, m.to];
    if (m.over !== undefined) { s.board[m.over] = -1; s.quiet = 0; } else s.quiet++;
    s.chain = null;
    if (m.over !== undefined && !crowned) { s.chain = m.to; if (checkersMoves(s, seat).length) return; s.chain = null; }
    if (!checkersMoves(s, 1 - seat).length) return end(r, seat);
    if (s.quiet >= 80) return end(r, -1);
    r.turn = 1 - seat;
  },
  view(r, seat) {
    const s = r.s, mine = seat >= 0 && r.turn === seat && r.winner === null;
    return { board: s.board, last: s.last, chain: s.chain, moves: mine ? checkersMoves(s, seat).map(m => [m.from, m.to]) : [] };
  },
};

// ---------- Battleship: 10×10, ships of 5, 4, 3, 3 and 2. ----------
const LENS = [5, 4, 3, 3, 2];
function shipCells(list) {
  if (!Array.isArray(list) || list.length !== LENS.length) no('Place all 5 ships.');
  const used = new Set(), ships = [];
  const lens = list.map(x => Number(x?.len)).sort((a, b) => b - a);
  if (lens.join() !== LENS.join()) no('Use one ship each of 5, 4, 3, 3 and 2.');
  for (const sh of list) {
    const x = Number(sh.x), y = Number(sh.y), len = Number(sh.len), down = !!sh.down, cells = [];
    for (let i = 0; i < len; i++) {
      const cx = x + (down ? 0 : i), cy = y + (down ? i : 0);
      if (!Number.isInteger(cx) || !Number.isInteger(cy) || cx < 0 || cy < 0 || cx > 9 || cy > 9) no('Ships must stay on the board.');
      const idx = cy * 10 + cx; if (used.has(idx)) no('Ships cannot overlap.');
      used.add(idx); cells.push(idx);
    }
    ships.push(cells);
  }
  return ships;
}
export const randomFleet = () => LENS.map(len => { const down = randomInt(2) === 1; return { len, down, x: randomInt(down ? 10 : 11 - len), y: randomInt(down ? 11 - len : 10) }; });
function placeRandom() { for (;;) { try { return shipCells(randomFleet()); } catch {} } }
const ships = {
  min: 2, max: 2,
  init(r) { r.s = { fleets: [null, null], shots: [Array(100).fill(0), Array(100).fill(0)] }; r.turn = null; },
  move(r, seat, d) {
    const s = r.s;
    if (!s.fleets[0] || !s.fleets[1]) {
      if (s.fleets[seat]) no('Wait for your friend to place their ships.');
      s.fleets[seat] = d.random ? placeRandom() : shipCells(d.ships);
      if (s.fleets[0] && s.fleets[1]) r.turn = r.starter;
      return;
    }
    if (r.turn !== seat) no('It is not your turn.');
    const shot = Number(d.shot), foe = 1 - seat, board = s.shots[foe];
    if (!Number.isInteger(shot) || shot < 0 || shot > 99 || board[shot]) no('Pick a square you have not fired at.');
    const hit = s.fleets[foe].some(cells => cells.includes(shot));
    board[shot] = hit ? 2 : 1; s.lastShot = { by: seat, at: shot, hit };
    if (s.fleets[foe].every(cells => cells.every(c => board[c] === 2))) return end(r, seat);
    r.turn = foe;
  },
  view(r, seat) {
    const s = r.s, foe = seat === 0 ? 1 : 0;
    const sunk = (fleet, shots) => (fleet || []).filter(cells => cells.every(c => shots[c] === 2));
    return {
      placing: !s.fleets[0] || !s.fleets[1], placed: s.fleets.map(Boolean), lens: LENS, lastShot: s.lastShot || null,
      mine: seat >= 0 ? { ships: s.fleets[seat] || [], shots: s.shots[seat] } : null,
      theirs: seat >= 0 ? { shots: s.shots[foe], sunk: r.winner !== null ? s.fleets[foe] || [] : sunk(s.fleets[foe], s.shots[foe]) } : null,
    };
  },
};

// ---------- Goop Cards: match the colour or the symbol, first to empty their hand wins. ----------
// Cards: r/y/g/b + 0-9, S (skip), R (reverse), D (draw two); W (wild), F (wild draw four).
const COLORS = ['r', 'y', 'g', 'b'];
function newDeck() {
  const d = [];
  for (const c of COLORS) { d.push(c + '0'); for (const v of '123456789SRD') d.push(c + v, c + v); }
  for (let i = 0; i < 4; i++) d.push('W', 'F');
  return shuffle(d);
}
const playable = (card, s) => card === 'W' || card === 'F' || card[0] === s.color || (s.top.length === 2 && card[1] === s.top[1]);
function drawCards(s, seat, n) {
  for (let i = 0; i < n; i++) {
    if (!s.deck.length) { s.deck = shuffle(s.pile); s.pile = []; }
    if (!s.deck.length) return;
    s.hands[seat].push(s.deck.pop());
  }
}
const cards = {
  min: 2, max: 4,
  init(r) {
    const n = seats(r), s = { deck: newDeck(), pile: [], hands: Array.from({ length: n }, () => []), dir: 1, drew: false, said: '' };
    for (let i = 0; i < n; i++) drawCards(s, i, 7);
    let top; do { top = s.deck.pop(); if (top.length === 1 || 'SRD'.includes(top[1])) s.deck.unshift(top); else break; } while (true);
    s.top = top; s.color = top[0]; r.s = s; r.turn = r.starter % n;
  },
  move(r, seat, d) {
    const s = r.s, n = s.hands.length, next = k => ((r.turn + s.dir * k) % n + n) % n, name = r.players[seat].name;
    if (d.draw) {
      if (s.drew) no('You already drew. Play the card or pass.');
      drawCards(s, seat, 1); s.drew = true; s.said = name + ' drew a card';
      if (!playable(s.hands[seat][s.hands[seat].length - 1], s)) { s.drew = false; r.turn = next(1); }
      return;
    }
    if (d.pass) { if (!s.drew) no('Draw a card first.'); s.drew = false; s.said = name + ' passed'; r.turn = next(1); return; }
    const hand = s.hands[seat], i = Number(d.card);
    if (!Number.isInteger(i) || i < 0 || i >= hand.length) no('Pick a card from your hand.');
    if (s.drew && i !== hand.length - 1) no('After drawing you can only play the card you drew.');
    const card = hand[i];
    if (!playable(card, s)) no('That card does not match the colour or symbol.');
    if (card.length === 1 && !COLORS.includes(d.color)) no('Pick a colour.');
    hand.splice(i, 1); s.pile.push(s.top); s.top = card; s.color = card.length === 1 ? d.color : card[0]; s.drew = false;
    s.said = name + ' played a card';
    if (!hand.length) return end(r, seat);
    const v = card.length === 1 ? card : card[1];
    if (v === 'R') { s.dir *= -1; if (n > 2) r.turn = next(1); return; }   // with two players, reverse means go again
    if (v === 'S') { r.turn = next(2); return; }
    if (v === 'D' || v === 'F') { const victim = next(1); drawCards(s, victim, v === 'D' ? 2 : 4); s.said = r.players[victim].name + ' draws ' + (v === 'D' ? 2 : 4); r.turn = next(2); return; }
    r.turn = next(1);
  },
  view(r, seat) {
    const s = r.s;
    return { top: s.top, color: s.color, dir: s.dir, deck: s.deck.length, counts: s.hands.map(h => h.length), hand: seat >= 0 ? s.hands[seat] || [] : [], drew: s.drew, said: s.said,
      canPlay: seat >= 0 && r.turn === seat ? (s.hands[seat] || []).map((c, i) => (!s.drew || i === s.hands[seat].length - 1) && playable(c, s)) : [] };
  },
};

// ---------- Trivia night: 10 questions, 15 seconds each, faster right answers score more. ----------
const Q_TIME = 15000, REVEAL = 4000, ROUNDS = 10;
const trivia = {
  min: 2, max: 8,
  init(r) {
    const order = shuffle([...TRIVIA.keys()]).slice(0, ROUNDS);
    r.s = { order, i: 0, phase: 'question', until: Date.now() + Q_TIME, answers: {}, points: Array(seats(r)).fill(0), reveal: null };
    r.turn = null;
  },
  tick(r) {
    const s = r.s, now = Date.now(), n = s.points.length;
    if (s.phase === 'question' && (now > s.until || Object.keys(s.answers).length >= n)) {
      const q = TRIVIA[s.order[s.i]], right = [];
      for (const [seat, a] of Object.entries(s.answers)) if (a.k === q[2]) { s.points[seat] += 100 + Math.round(50 * Math.max(0, s.until - a.at) / Q_TIME); right.push(Number(seat)); }
      s.reveal = { answer: q[2], right }; s.phase = 'reveal'; s.until = now + REVEAL; r.seq++;
    } else if (s.phase === 'reveal' && now > s.until) {
      s.i++; s.reveal = null; s.answers = {}; r.seq++;
      if (s.i >= ROUNDS) { s.phase = 'done'; const best = Math.max(...s.points), top = s.points.filter(p => p === best).length; end(r, top > 1 ? -1 : s.points.indexOf(best)); }
      else { s.phase = 'question'; s.until = now + Q_TIME; }
    }
  },
  move(r, seat, d) {
    const s = r.s, k = Number(d.answer);
    if (s.phase !== 'question') no('Wait for the next question.');
    if (s.answers[seat]) no('You already answered.');
    if (!Number.isInteger(k) || k < 0 || k > 3) no('Pick an answer.');
    s.answers[seat] = { k, at: Date.now() };
    trivia.tick(r);
  },
  view(r, seat) {
    const s = r.s, q = TRIVIA[s.order[Math.min(s.i, ROUNDS - 1)]];
    return { phase: s.phase, number: s.i + 1, of: ROUNDS, question: q[0], options: q[1], left: Math.max(0, s.until - Date.now()), points: s.points,
      answered: Object.keys(s.answers).map(Number), mine: s.answers[seat]?.k ?? null, reveal: s.reveal };
  },
};

// ---------- Typing race: type the passage exactly; the server times it. ----------
const typing = {
  min: 2, max: 8,
  init(r) {
    r.s = { text: PASSAGES[randomInt(PASSAGES.length)], starts: Date.now() + 4000, progress: Array(seats(r)).fill(0), done: Array(seats(r)).fill(null), first: null };
    r.turn = null;
  },
  tick(r) {
    const s = r.s;
    if (r.winner === null && (s.done.every(x => x !== null) || Date.now() > s.starts + 180000)) { end(r, s.first ?? -1); r.seq++; }
  },
  move(r, seat, d) {
    const s = r.s, now = Date.now();
    if (now < s.starts) no('Wait for the countdown.');
    if (s.done[seat] !== null) no('You already finished.');
    if (typeof d.finish === 'string') {
      if (d.finish !== s.text) no('That does not match the text exactly.');
      const ms = now - s.starts, wpm = s.text.length / 5 / (ms / 60000);
      if (wpm > 250) no('That was faster than humanly possible.');
      s.done[seat] = ms; s.progress[seat] = s.text.length; if (s.first === null) s.first = seat;
      typing.tick(r); return;
    }
    const p = Number(d.progress);
    if (!Number.isInteger(p) || p < 0 || p > s.text.length) no('Bad progress.');
    s.progress[seat] = p;
  },
  view(r) {
    const s = r.s;
    return { text: s.text, startsIn: s.starts - Date.now(), progress: s.progress, length: s.text.length,
      results: s.done.map(ms => ms === null ? null : { ms, wpm: Math.round(s.text.length / 5 / (ms / 60000)) }) };
  },
};


// ---------- Mancala: 6 pits each plus a store; sow stones to the right, capture across, land in your store to go again. ----------
// Pits 0-5 and store 6 belong to seat 0; pits 7-12 and store 13 to seat 1.
const mancala = {
  min: 2, max: 2,
  init(r) { r.s = { pits: [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0], last: null }; r.turn = r.starter; },
  move(r, seat, d) {
    const p = r.s.pits, pit = Number(d.pit), base = seat * 7, store = base + 6, skip = seat ? 6 : 13;
    if (!Number.isInteger(pit) || pit < base || pit > base + 5 || !p[pit]) no('Pick one of your pits with stones in it.');
    let n = p[pit], i = pit; p[pit] = 0;
    while (n) { i = (i + 1) % 14; if (i === skip) continue; p[i]++; n--; }
    r.s.last = { from: pit, to: i };
    if (i >= base && i <= base + 5 && p[i] === 1 && p[12 - i]) { p[store] += p[12 - i] + 1; p[i] = 0; p[12 - i] = 0; }
    const side = k => p.slice(k * 7, k * 7 + 6).reduce((a, b) => a + b, 0);
    if (!side(0) || !side(1)) {
      for (const k of [0, 1]) for (let j = k * 7; j < k * 7 + 6; j++) { p[k * 7 + 6] += p[j]; p[j] = 0; }
      return end(r, p[6] === p[13] ? -1 : p[6] > p[13] ? 0 : 1);
    }
    if (i !== store) r.turn = 1 - seat;
  },
  view: r => ({ pits: r.s.pits, last: r.s.last }),
};

// ---------- Dots and Boxes: 5x5 boxes. Lines 0-29 are horizontal (6 rows of 5), 30-59 vertical (5 rows of 6). ----------
const DB = 5;
const boxLines = b => { const y = Math.floor(b / DB), x = b % DB; return [y * DB + x, (y + 1) * DB + x, 30 + y * (DB + 1) + x, 30 + y * (DB + 1) + x + 1]; };
const dots = {
  min: 2, max: 2,
  init(r) { r.s = { lines: Array(60).fill(-1), boxes: Array(DB * DB).fill(-1), last: null }; r.turn = r.starter; },
  move(r, seat, d) {
    const s = r.s, l = Number(d.line);
    if (!Number.isInteger(l) || l < 0 || l > 59 || s.lines[l] !== -1) no('Pick a line nobody has drawn.');
    s.lines[l] = seat; s.last = l; let made = 0;
    for (let b = 0; b < DB * DB; b++) if (s.boxes[b] === -1 && boxLines(b).includes(l) && boxLines(b).every(x => s.lines[x] !== -1)) { s.boxes[b] = seat; made++; }
    if (!s.boxes.includes(-1)) { const a = s.boxes.filter(x => x === 0).length, b = DB * DB - a; return end(r, a === b ? -1 : a > b ? 0 : 1); }
    if (!made) r.turn = 1 - seat;
  },
  view: r => ({ lines: r.s.lines, boxes: r.s.boxes, last: r.s.last, size: DB }),
};

// ---------- Draw and guess: each player draws a word in turn while the others type guesses. ----------
const WORDS = ['apple', 'banana', 'pizza', 'rocket', 'castle', 'guitar', 'rainbow', 'snowman', 'dragon', 'robot', 'pirate', 'volcano', 'bicycle', 'cactus', 'penguin',
  'octopus', 'lighthouse', 'umbrella', 'spider', 'tornado', 'mermaid', 'skateboard', 'campfire', 'butterfly', 'dinosaur', 'helicopter', 'sandwich', 'island', 'ghost',
  'crown', 'basketball', 'telescope', 'waterfall', 'airplane', 'giraffe', 'hamburger', 'ladder', 'mountain', 'scissors', 'treasure', 'unicorn', 'zombie', 'snail',
  'cupcake', 'kite', 'anchor', 'bridge', 'candle', 'dolphin', 'elephant', 'fireworks', 'glasses', 'hammer', 'igloo', 'jellyfish', 'keyboard', 'lemon', 'moon', 'ninja',
  'owl', 'pyramid', 'rainstorm', 'shark', 'tent', 'violin', 'whale', 'yo-yo', 'backpack', 'carrot', 'drum', 'egg', 'flower', 'goldfish', 'house', 'ice cream', 'jungle', 'key'];
const D_TIME = 80000, D_REVEAL = 5000, MAX_STROKES = 800;
const norm = t => String(t || '').toLowerCase().replace(/[^a-z]/g, '');
function drawRound(r) {
  const s = r.s;
  s.drawer = (r.starter + s.round) % s.points.length; s.word = s.words[s.round];
  s.strokes = []; s.guessed = []; s.phase = 'draw'; s.until = Date.now() + D_TIME; s.reveal = null;
}
const draw = {
  min: 2, max: 8,
  init(r) {
    const n = seats(r);
    r.s = { round: 0, rounds: n, words: shuffle([...WORDS]).slice(0, n), points: Array(n).fill(0), chat: [] };
    drawRound(r); r.turn = null;
  },
  tick(r) {
    const s = r.s, now = Date.now();
    if (s.phase === 'draw' && (now > s.until || s.guessed.length >= s.points.length - 1)) {
      s.phase = 'reveal'; s.reveal = s.word; s.until = now + D_REVEAL; r.seq++;
    } else if (s.phase === 'reveal' && now > s.until) {
      s.round++; r.seq++;
      if (s.round >= s.rounds) { s.phase = 'done'; const best = Math.max(...s.points); end(r, s.points.filter(p => p === best).length > 1 ? -1 : s.points.indexOf(best)); }
      else drawRound(r);
    }
  },
  move(r, seat, d) {
    const s = r.s, name = r.players[seat].name;
    if (s.phase !== 'draw') no('Wait for the next round.');
    if (seat === s.drawer) {
      if (d.clear) { s.strokes = []; return; }
      const pts = d.stroke;
      if (!Array.isArray(pts) || pts.length < 1 || pts.length > 400 || !pts.every(p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) no('Bad stroke.');
      if (s.strokes.length >= MAX_STROKES) no('The picture is full. Clear it to keep drawing.');
      const color = /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#111111', width = Math.min(24, Math.max(2, Number(d.width) || 4));
      s.strokes.push({ c: color, w: width, p: pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]) });
      return;
    }
    if (typeof d.guess !== 'string' || !d.guess.trim()) no('Type a guess.');
    if (s.guessed.includes(seat)) no('You already got it. Wait for the others.');
    const text = d.guess.trim().slice(0, 60);
    if (norm(text) === norm(s.word)) {
      s.guessed.push(seat);
      s.points[seat] += 100 + Math.round(100 * Math.max(0, s.until - Date.now()) / D_TIME);
      s.points[s.drawer] += 50;
      s.chat.push({ name, text: name + ' guessed the word!', good: true });
      draw.tick(r);
    } else s.chat.push({ name, text });
    if (s.chat.length > 60) s.chat.splice(0, s.chat.length - 60);
  },
  view(r, seat) {
    const s = r.s, drawing = seat === s.drawer;
    return { phase: s.phase, round: s.round + 1, rounds: s.rounds, drawer: s.drawer, left: Math.max(0, s.until - Date.now()), points: s.points, strokes: s.strokes, chat: s.chat,
      guessed: s.guessed, word: drawing || s.phase !== 'draw' || s.guessed.includes(seat) ? s.word : null, hint: s.word.replace(/[a-z]/gi, '_'), reveal: s.reveal };
  },
};

// ---------- Mafia: hidden roles. At night the mafia pick someone; the doctor protects one person.
// By day everyone talks and votes someone out. Town wins when the mafia are gone; mafia win when they match the town. ----------
const NIGHT = 45000, DAY_T = 120000, M_REVEAL = 6000;
const alive = s => s.alive.map((a, i) => a ? i : -1).filter(i => i >= 0);
function mafiaCheck(r) {
  const s = r.s, live = alive(s), m = live.filter(i => s.roles[i] === 'mafia').length;
  if (!m) { s.won = 'town'; s.phase = 'done'; end(r, -1); return true; }
  if (m >= live.length - m) { s.won = 'mafia'; s.phase = 'done'; end(r, -1); return true; }
  return false;
}
function mafiaNext(r, phase) {
  const s = r.s; s.phase = phase; s.until = Date.now() + (phase === 'night' ? NIGHT : DAY_T); s.votes = {}; s.kill = {}; s.save = null; if (phase === 'night') s.day++;
}
const mafia = {
  min: 4, max: 10,
  init(r) {
    const n = seats(r), roles = Array(n).fill('town'), order = shuffle([...Array(n).keys()]);
    const m = n >= 8 ? 3 : n >= 6 ? 2 : 1;
    for (let k = 0; k < m; k++) roles[order[k]] = 'mafia';
    if (n >= 5) roles[order[m]] = 'doctor';
    r.s = { roles, alive: Array(n).fill(true), day: 0, log: ['Night falls. Everyone has a secret role.'], chat: [], mchat: [], won: null };
    mafiaNext(r, 'night'); r.turn = null;
  },
  tick(r) {
    const s = r.s, now = Date.now(); if (s.phase === 'done') return;
    const live = alive(s);
    if (s.phase === 'night') {
      const mafs = live.filter(i => s.roles[i] === 'mafia'), doc = live.find(i => s.roles[i] === 'doctor');
      if (now <= s.until && !(mafs.every(i => i in s.kill) && (doc === undefined || s.save !== null))) return;
      const tally = {}; for (const t of Object.values(s.kill)) tally[t] = (tally[t] || 0) + 1;
      const top = Object.entries(tally).sort((a, b) => b[1] - a[1]);
      const target = top.length && (top.length === 1 || top[0][1] > top[1][1]) ? Number(top[0][0]) : top.length ? Number(top[randomInt(top.length)][0]) : null;
      if (target === null) s.log.push('Night ' + s.day + ': the mafia did nothing.');
      else if (target === s.save) s.log.push('Night ' + s.day + ': the mafia struck, but the doctor saved ' + r.players[target].name + '.');
      else { s.alive[target] = false; s.log.push('Night ' + s.day + ': ' + r.players[target].name + ' was taken out. They were ' + (s.roles[target] === 'mafia' ? 'mafia' : s.roles[target] === 'doctor' ? 'the doctor' : 'town') + '.'); }
      r.seq++; if (!mafiaCheck(r)) mafiaNext(r, 'day');
    } else if (s.phase === 'day') {
      if (now <= s.until && Object.keys(s.votes).length < live.length) return;
      const tally = {}; for (const t of Object.values(s.votes)) tally[t] = (tally[t] || 0) + 1;
      const top = Object.entries(tally).sort((a, b) => b[1] - a[1]);
      if (!top.length || top[0][0] === '-1' || (top.length > 1 && top[0][1] === top[1][1])) s.log.push('Day ' + s.day + ': the town could not agree. Nobody was voted out.');
      else { const t = Number(top[0][0]); s.alive[t] = false; s.log.push('Day ' + s.day + ': the town voted out ' + r.players[t].name + '. They were ' + (s.roles[t] === 'mafia' ? 'mafia' : s.roles[t] === 'doctor' ? 'the doctor' : 'town') + '.'); }
      r.seq++; if (!mafiaCheck(r)) mafiaNext(r, 'night');
    }
  },
  move(r, seat, d) {
    const s = r.s, name = r.players[seat].name;
    if (s.phase === 'done') no('The game is over.');
    if (!s.alive[seat]) no('You are out. You can watch, but not talk or vote.');
    if (typeof d.say === 'string') {
      const text = d.say.trim().slice(0, 200); if (!text) no('Type something.');
      if (s.phase === 'night') { if (s.roles[seat] !== 'mafia') no('Everyone is asleep. Talk in the day.'); s.mchat.push({ name, text }); if (s.mchat.length > 60) s.mchat.shift(); }
      else { s.chat.push({ name, text }); if (s.chat.length > 80) s.chat.shift(); }
      return;
    }
    const t = Number(d.target);
    if (!Number.isInteger(t) || (t !== -1 && (t < 0 || t >= s.alive.length || !s.alive[t]))) no('Pick someone still in the game.');
    if (s.phase === 'night') {
      if (s.roles[seat] === 'mafia') { if (t === -1 || s.roles[t] === 'mafia') no('Pick someone who is not mafia.'); s.kill[seat] = t; }
      else if (s.roles[seat] === 'doctor') { if (t === -1) no('Pick someone to protect.'); s.save = t; }
      else no('You are asleep. Wait for the day.');
    } else s.votes[seat] = t;
    mafia.tick(r);
  },
  view(r, seat) {
    const s = r.s, role = s.roles[seat], over = s.phase === 'done';
    return { phase: s.phase, day: s.day, left: Math.max(0, (s.until || 0) - Date.now()), alive: s.alive, log: s.log.slice(-20), chat: s.chat.slice(-40), won: s.won,
      role: seat >= 0 ? role : null,
      mafia: over || role === 'mafia' ? s.roles.map((x, i) => x === 'mafia' ? i : -1).filter(i => i >= 0) : [],
      roles: over ? s.roles : null,
      mchat: role === 'mafia' || over ? s.mchat.slice(-30) : [],
      votes: s.phase === 'day' ? s.votes : {}, myPick: s.phase === 'night' ? (role === 'mafia' ? s.kill[seat] ?? null : role === 'doctor' ? s.save : null) : s.votes[seat] ?? null };
  },
};

export const chessCore = { legalChess, applyChess, attacked };
export const GAMES = { ttt: lineGame(3, 3, 3, false), c4: lineGame(7, 6, 4, true), chess, checkers, ships, cards, trivia, typing, mancala, dots, draw, mafia };
