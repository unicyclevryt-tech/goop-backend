// More online games for "Play a friend": a maths duel (everyone races through the same sums) and Hangman
// (take turns guessing letters; correct letters score points). Same shape as duel-games.mjs.
import { randomInt } from 'node:crypto';
import { WORDS } from './plus8.mjs';

const no = msg => { throw Object.assign(Error(msg), { status: 400 }); };
const seats = r => r.players.filter(Boolean).length;
const end = (r, winner) => { r.winner = winner; if (winner >= 0) r.score[winner] = (r.score[winner] || 0) + 1; };
const best = list => { const top = Math.max(...list); return list.filter(x => x === top).length > 1 ? -1 : list.indexOf(top); };

// ---------- Maths duel ----------
export const SUMS = 15, MATHS_TIME = 120000, MATHS_WAIT = 1500;
export function makeSum(level) {
  const n = (a, b) => a + randomInt(b - a + 1);
  const kind = level < 4 ? randomInt(2) : level < 9 ? randomInt(3) : randomInt(4);
  if (kind === 0) { const a = n(2, 10 + level * 6), b = n(2, 10 + level * 6); return [a + ' + ' + b, a + b]; }
  if (kind === 1) { const a = n(5, 15 + level * 6), b = n(1, a); return [a + ' − ' + b, a - b]; }
  if (kind === 2) { const a = n(2, level < 9 ? 9 : 12), b = n(2, 12); return [a + ' × ' + b, a * b]; }
  const b = n(2, 12), q = n(2, 12); return [b * q + ' ÷ ' + b, q];
}
const maths = {
  min: 2, max: 8,
  init(r) {
    const n = seats(r);
    r.s = { sums: Array.from({ length: SUMS }, (_, i) => makeSum(i)), starts: Date.now() + 4000, pos: Array(n).fill(0), wait: Array(n).fill(0), done: Array(n).fill(null), first: null, wrong: Array(n).fill(0) };
    r.turn = null;
  },
  tick(r) {
    const s = r.s;
    if (r.winner === null && (s.done.every(x => x !== null) || Date.now() > s.starts + MATHS_TIME)) { end(r, s.first ?? best(s.pos)); r.seq++; }
  },
  move(r, seat, d) {
    const s = r.s, now = Date.now();
    if (r.winner !== null) no('This round is over.');
    if (now < s.starts) no('Wait for the countdown.');
    if (s.done[seat] !== null) no('You already finished.');
    if (now < s.wait[seat]) no('Wait a moment after a wrong answer.');
    const a = Number(String(d.answer ?? '').trim());
    if (!Number.isFinite(a)) no('Type a number.');
    if (a !== s.sums[s.pos[seat]][1]) { s.wait[seat] = now + MATHS_WAIT; s.wrong[seat]++; return; }
    s.pos[seat]++;
    if (s.pos[seat] >= SUMS) { s.done[seat] = now - s.starts; if (s.first === null) s.first = seat; }
    maths.tick(r);
  },
  view(r, seat) {
    const s = r.s, mine = s.pos[seat] ?? 0;
    return { startsIn: s.starts - Date.now(), left: Math.max(0, s.starts + MATHS_TIME - Date.now()), total: SUMS, pos: s.pos, done: s.done, wrong: s.wrong,
      sum: mine < SUMS ? s.sums[mine][0] : null, waitFor: Math.max(0, (s.wait[seat] || 0) - Date.now()),
      answers: r.winner !== null ? s.sums.map(x => x[0] + ' = ' + x[1]) : null };
  },
};

// ---------- Hangman ----------
export const HANG_WORDS = 3, LIVES = 7, HANG_TURN = 30000, HANG_REVEAL = 4000;
const pickWords = () => { const pool = WORDS.filter(([w]) => w.length >= 4 && w.length <= 9); const out = []; while (out.length < HANG_WORDS) { const w = pool[randomInt(pool.length)]; if (!out.includes(w)) out.push(w); } return out; };
const hidden = s => [...s.words[s.round][0]].filter(c => !s.guessed.includes(c)).length;
const nextTurn = r => { r.turn = (r.turn + 1) % seats(r); r.s.until = Date.now() + HANG_TURN; };
function wordOver(r, by) {
  const s = r.s; s.phase = 'reveal'; s.until = Date.now() + HANG_REVEAL; s.solvedBy = by; r.seq++;
}
const hangman = {
  min: 2, max: 6,
  init(r) {
    r.s = { words: pickWords(), round: 0, guessed: [], lives: LIVES, points: Array(seats(r)).fill(0), phase: 'guess', until: Date.now() + HANG_TURN, log: [], solvedBy: null };
    r.turn = r.starter % seats(r);
  },
  tick(r) {
    const s = r.s, now = Date.now();
    if (r.winner !== null) return;
    if (s.phase === 'reveal' && now > s.until) {
      s.round++; s.guessed = []; s.lives = LIVES; s.solvedBy = null;
      if (s.round >= HANG_WORDS) { s.round = HANG_WORDS - 1; s.phase = 'done'; end(r, best(s.points)); r.seq++; return; }
      s.phase = 'guess'; r.turn = (r.starter + s.round) % seats(r); s.until = now + HANG_TURN; r.seq++;
    } else if (s.phase === 'guess' && now > s.until) {
      s.log.push(r.players[r.turn].name + ' ran out of time.'); s.log = s.log.slice(-8); nextTurn(r); r.seq++;
    }
  },
  move(r, seat, d) {
    const s = r.s;
    if (r.winner !== null) no('This game is over.');
    if (s.phase !== 'guess') no('The next word is coming.');
    if (r.turn !== seat) no('It is not your turn.');
    const word = s.words[s.round][0], name = r.players[seat].name;
    if (typeof d.solve === 'string') {
      const guess = d.solve.trim().toUpperCase().replace(/[^A-Z]/g, '');
      if (guess.length < 2) no('Type the whole word.');
      if (guess === word) { const bonus = 5 + hidden(s); s.points[seat] += bonus; s.guessed = [...new Set([...s.guessed, ...word])]; s.log.push(name + ' solved it: ' + word + ' (+' + bonus + ')'); s.log = s.log.slice(-8); wordOver(r, seat); return; }
      s.lives--; s.log.push(name + ' guessed ' + guess + ' (wrong)'); s.log = s.log.slice(-8);
      if (s.lives <= 0) { wordOver(r, null); return; }
      nextTurn(r); r.seq++; return;
    }
    const letter = String(d.letter || '').trim().toUpperCase();
    if (!/^[A-Z]$/.test(letter)) no('Pick a letter.');
    if (s.guessed.includes(letter)) no('That letter was already guessed.');
    s.guessed.push(letter);
    const count = [...word].filter(c => c === letter).length;
    if (count) {
      s.points[seat] += count; s.log.push(name + ' found ' + letter + (count > 1 ? ' ×' + count : '') + ' (+' + count + ')');
      if (!hidden(s)) { s.points[seat] += 2; s.log.push(name + ' finished the word (+2)'); s.log = s.log.slice(-8); wordOver(r, seat); return; }
      s.until = Date.now() + HANG_TURN;   // a right letter means another go
    } else {
      s.lives--; s.log.push(name + ' guessed ' + letter + ' (not in the word)');
      if (s.lives <= 0) { s.log = s.log.slice(-8); wordOver(r, null); return; }
      nextTurn(r);
    }
    s.log = s.log.slice(-8); r.seq++;
  },
  view(r) {
    const s = r.s, [word, hint] = s.words[s.round], show = s.phase !== 'guess';
    return { phase: s.phase, round: s.round + 1, of: HANG_WORDS, hint, mask: [...word].map(c => show || s.guessed.includes(c) ? c : '_'), length: word.length,
      guessed: s.guessed, wrong: s.guessed.filter(c => !word.includes(c)), lives: s.lives, maxLives: LIVES, points: s.points, left: Math.max(0, s.until - Date.now()),
      log: s.log, solvedBy: s.solvedBy };
  },
};

export const GAMES3 = { maths, hangman };
export const _test = { makeSum, pickWords };
