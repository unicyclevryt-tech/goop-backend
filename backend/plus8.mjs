// Goop chat and community, part 8: a weekly crossword everyone solves together, bingo nights hosted by staff,
// full reply threads, statuses that clear themselves, a welcome squad for new members, sticker packs made from
// Studio pixel art, and staff on duty.
//
// Through the chat API (signed in):
//   GET  crossword                       -> {week, size, ends, entries:[{num,dir,row,col,len,clue,answer?,by?}], solvers:[{handle,label,words}], solved, total}
//   POST crossword-guess {num, dir, answer}                 -> {correct, already?, coins?, entry?}
//   GET  bingo                           -> {game:{id,host,started,every,called,prize,winner,players,over}|null, card|null, joined}
//   POST bingo-start {prize} (staff) / bingo-stop (staff) / bingo-join / bingo-claim
//   POST thread {room, id}               -> {root, replies:[{id,uid,label,handle,text,time,replyTo,image}]}
//   GET  status-expiry -> {until} / POST status-expiry {minutes}   0 keeps the status until it is changed
//   GET  welcome       -> {member, newcomers:[{handle,label,joined,greets,greeted}], recent:[handle], squad:[{handle,label}]}
//   POST welcome-join {on} / welcome-greet {handle}
//   GET  stickers      -> {mine:[name], saved:[{handle,label,stickers}]}
//   POST sticker-add {name, image} / sticker-remove {name} / sticker-pack {handle} / sticker-save {handle, on}
//   GET  duty          -> {staff:[{handle,label,since}], me}
//   POST duty {on} (staff)
import { createHash } from 'node:crypto';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add as addCoins } from './economy.mjs';
import { postAsGoop } from './hundred.mjs';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const statusMinute = () => Number(process.env.GOOP_STATUS_MINUTE_MS) || MIN;   // shorter in tests
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);           // weeks start on Monday
const isStaff = u => (u.staff || 0) >= 1;
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hashNum = s => parseInt(createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);
function shuffle(list, r) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- The weekly crossword ----------
export const WORDS = [
  ['GOOP', 'This website, for short'], ['PIXEL', 'One tiny dot on a screen'], ['ROCKET', 'It blasts off into space'], ['PLANET', 'Earth is one'], ['COMET', 'Icy space traveller with a tail'],
  ['MOON', 'It lights up the night sky'], ['STAR', 'The Sun is one'], ['ORBIT', 'Path around a planet'], ['GALAXY', 'The Milky Way is one'], ['ASTEROID', 'Space rock'],
  ['PIZZA', 'Food sold by the slice'], ['TACO', 'Folded tortilla with filling'], ['BAGEL', 'Bread with a hole'], ['WAFFLE', 'Breakfast with little squares'], ['NOODLE', 'Long pasta strand'],
  ['APPLE', 'Red or green fruit'], ['BANANA', 'Yellow fruit monkeys love'], ['GRAPE', 'Fruit that grows in bunches'], ['LEMON', 'Sour yellow fruit'], ['MANGO', 'Tropical orange fruit'],
  ['TIGER', 'Big striped cat'], ['ZEBRA', 'Striped horse of Africa'], ['PANDA', 'Black and white bamboo eater'], ['KOALA', 'Australian tree hugger'], ['OTTER', 'Swims on its back holding a shell'],
  ['EAGLE', 'Bird with sharp eyes'], ['SHARK', 'Ocean hunter with a fin'], ['WHALE', 'Biggest animal in the sea'], ['RABBIT', 'Hopping pet with long ears'], ['TURTLE', 'Slow walker with a shell'],
  ['PENGUIN', 'Bird that cannot fly but swims'], ['DOLPHIN', 'Clever sea mammal'], ['OWL', 'Night bird that hoots'], ['FOX', 'Clever orange animal'], ['BEE', 'Makes honey'],
  ['SOCCER', 'Sport called football in most countries'], ['TENNIS', 'Sport with rackets and a net'], ['HOCKEY', 'Played with sticks and a puck'], ['GOLF', 'Hit the ball into the hole'], ['CHESS', 'Game with kings and queens'],
  ['RACE', 'Who finishes first?'], ['GOAL', 'Score one in soccer'], ['MEDAL', 'Prize at the Olympics'], ['TEAM', 'Players on the same side'], ['COACH', 'Trains the players'],
  ['GUITAR', 'Six-string instrument'], ['PIANO', 'Black and white keys'], ['DRUM', 'You hit it with sticks'], ['SONG', 'Music with words'], ['RADIO', 'Listen to stations on it'],
  ['CASTLE', 'Home of a king'], ['DRAGON', 'Fire-breathing creature'], ['WIZARD', 'Casts spells'], ['KNIGHT', 'Wears armour'], ['PIRATE', 'Sails for treasure'],
  ['TREASURE', 'Gold in a chest'], ['MAP', 'Shows the way'], ['ISLAND', 'Land with water all around'], ['RIVER', 'Flows to the sea'], ['OCEAN', 'Very big body of salt water'],
  ['FOREST', 'Lots of trees'], ['DESERT', 'Hot and sandy place'], ['VOLCANO', 'Mountain that erupts'], ['CANYON', 'Deep valley'], ['GLACIER', 'Slow river of ice'],
  ['SNOW', 'Winter flakes'], ['RAIN', 'Falls from clouds'], ['CLOUD', 'Fluffy white thing in the sky'], ['THUNDER', 'Boom after lightning'], ['RAINBOW', 'Colours after the rain'],
  ['WINTER', 'Coldest season'], ['SUMMER', 'Season for holidays'], ['SPRING', 'Flowers bloom in this season'], ['AUTUMN', 'Leaves fall in this season'], ['HOLIDAY', 'A day off'],
  ['ROBOT', 'Machine that can move by itself'], ['LASER', 'Very bright beam of light'], ['MAGNET', 'Sticks to the fridge'], ['BATTERY', 'Powers a remote'], ['SCREEN', 'You watch it'],
  ['MOUSE', 'Computer pointer or small animal'], ['KEYBOARD', 'You type on it'], ['CAMERA', 'Takes photos'], ['PHONE', 'Call and text with it'], ['EMAIL', 'Electronic letter'],
  ['LEVEL', 'Beat it to move on in a game'], ['SCORE', 'Points so far'], ['PLAYER', 'Person in a game'], ['QUEST', 'Adventure with a goal'], ['BOSS', 'Hard enemy at the end of a level'],
  ['PUZZLE', 'Something to solve'], ['RIDDLE', 'Tricky question'], ['CLUE', 'Helps you solve a mystery'], ['SECRET', 'Keep it to yourself'], ['MAGIC', 'Abracadabra!'],
  ['SCHOOL', 'Where you learn'], ['PENCIL', 'Write with it, rub it out'], ['ERASER', 'Removes pencil marks'], ['BOOK', 'Read it'], ['LIBRARY', 'Borrow books here'],
  ['MATH', 'Numbers subject'], ['SCIENCE', 'Experiments subject'], ['HISTORY', 'Subject about the past'], ['ART', 'Painting and drawing'], ['MUSIC', 'Songs and instruments'],
  ['FRIEND', 'Someone you like to hang out with'], ['SMILE', 'Happy face'], ['LAUGH', 'Ha ha ha'], ['PARTY', 'Celebration with friends'], ['GIFT', 'Present'],
  ['CAKE', 'Birthday dessert'], ['CANDY', 'Sweet treat'], ['COOKIE', 'Baked sweet biscuit'], ['POPCORN', 'Movie snack'], ['JUICE', 'Fruit drink'],
  ['TRAIN', 'Runs on rails'], ['PLANE', 'Flies passengers'], ['BOAT', 'Floats on water'], ['BIKE', 'Two wheels and pedals'], ['TRUCK', 'Big road vehicle'],
];
const SIZE = 13;
function buildCrossword(week) {
  const r = rng(week * 7919 + 11);
  const words = shuffle(WORDS.filter(([w]) => /^[A-Z]{3,9}$/.test(w)), r);
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(''));
  const dirAt = Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => ({ a: false, d: false })));
  const placed = [];
  const at = (y, x) => (y >= 0 && x >= 0 && y < SIZE && x < SIZE) ? grid[y][x] : '';
  function fits(w, y, x, dir) {
    const dy = dir === 'down' ? 1 : 0, dx = dir === 'down' ? 0 : 1;
    const ey = y + dy * (w.length - 1), ex = x + dx * (w.length - 1);
    if (y < 0 || x < 0 || ey >= SIZE || ex >= SIZE) return -1;
    if (at(y - dy, x - dx) || at(ey + dy, ex + dx)) return -1;
    let cross = 0;
    for (let k = 0; k < w.length; k++) {
      const cy = y + dy * k, cx = x + dx * k, c = grid[cy][cx];
      if (c) { if (c !== w[k] || (dir === 'down' ? dirAt[cy][cx].d : dirAt[cy][cx].a)) return -1; cross++; }
      else if (dir === 'down' ? (at(cy, cx - 1) || at(cy, cx + 1)) : (at(cy - 1, cx) || at(cy + 1, cx))) return -1;
    }
    return cross;
  }
  function put(w, clue, y, x, dir) {
    for (let k = 0; k < w.length; k++) { const cy = y + (dir === 'down' ? k : 0), cx = x + (dir === 'down' ? 0 : k); grid[cy][cx] = w[k]; dirAt[cy][cx][dir === 'down' ? 'd' : 'a'] = true; }
    placed.push({ word: w, clue, row: y, col: x, dir });
  }
  const first = words.find(([w]) => w.length >= 6 && w.length <= 8) || words[0];
  put(first[0], first[1], Math.floor(SIZE / 2), Math.floor((SIZE - first[0].length) / 2), 'across');
  for (const [w, clue] of words) {
    if (placed.length >= 14) break;
    if (placed.some(p => p.word === w)) continue;
    let best = null;
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      if (!grid[y][x]) continue;
      for (let k = 0; k < w.length; k++) {
        if (w[k] !== grid[y][x]) continue;
        for (const dir of ['across', 'down']) {
          const sy = dir === 'down' ? y - k : y, sx = dir === 'down' ? x : x - k, c = fits(w, sy, sx, dir);
          if (c > 0) { const score = c * 10 + r(); if (!best || score > best.score) best = { score, y: sy, x: sx, dir }; }
        }
      }
    }
    if (best) put(w, clue, best.y, best.x, best.dir);
  }
  // Number the squares where words start, top to bottom then left to right.
  const starts = [...new Set(placed.map(p => p.row * SIZE + p.col))].sort((a, b) => a - b);
  const entries = placed.map(p => ({ num: starts.indexOf(p.row * SIZE + p.col) + 1, dir: p.dir, row: p.row, col: p.col, len: p.word.length, clue: p.clue, word: p.word }))
    .sort((a, b) => (a.dir === b.dir ? a.num - b.num : a.dir === 'across' ? -1 : 1));
  return { week, size: SIZE, entries };
}
const puzzles = new Map();
const puzzleFor = week => { if (!puzzles.has(week)) { puzzles.set(week, buildCrossword(week)); if (puzzles.size > 4) puzzles.delete(puzzles.keys().next().value); } return puzzles.get(week); };
async function crossword() {
  const week = weekOf(today()), p = puzzleFor(week);
  const solved = new Map((await all('SELECT c.word,u.handle,u.label FROM crossword_solved c LEFT JOIN users u ON u.id=c.uid WHERE c.week=?', week)).map(r => [r.word, r]));
  const entries = p.entries.map(({ word, ...e }) => solved.has(word) ? { ...e, answer: word, by: solved.get(word).label || solved.get(word).handle } : e);
  const solvers = (await all('SELECT u.handle,u.label,count(*) AS n FROM crossword_solved c JOIN users u ON u.id=c.uid WHERE c.week=? GROUP BY c.uid ORDER BY n DESC, max(c.time) ASC LIMIT 10', week))
    .map(r => ({ handle: r.handle, label: r.label, words: Number(r.n) }));
  return { week, size: p.size, ends: (week * 7 - 3 + 7) * DAY, entries, solvers, solved: entries.filter(e => e.answer).length, total: entries.length };
}
async function crosswordGuess(u, d) {
  rate('crossword:' + u.id, 40, MIN);
  const week = weekOf(today()), p = puzzleFor(week);
  const e = p.entries.find(x => x.num === Number(d.num) && x.dir === (d.dir === 'down' ? 'down' : 'across'));
  if (!e) fail(404, 'That clue is not in this week’s crossword.');
  const answer = str(d.answer, 20).toUpperCase().replace(/[^A-Z]/g, '');
  if (answer !== e.word) return { correct: false };
  const before = await one('SELECT 1 FROM crossword_solved WHERE week=? AND word=?', week, e.word);
  if (before) return { correct: true, already: true };
  await run('INSERT OR IGNORE INTO crossword_solved(week,word,uid,time) VALUES(?,?,?,?)', week, e.word, u.id, Date.now());
  await addCoins(u.id, 10, 'Crossword word');
  const left = p.entries.length - Number((await one('SELECT count(*) AS n FROM crossword_solved WHERE week=?', week)).n);
  if (!left) try { await postAsGoop('Everyone finished this week’s Goop crossword together. A new one comes on Monday!'); } catch {}
  return { correct: true, coins: 10, entry: { num: e.num, dir: e.dir, answer: e.word }, left };
}

// ---------- Bingo night ----------
const bingoEvery = () => Math.max(200, Number(process.env.GOOP_BINGO_EVERY) || 8000);
const falseClaims = new Map();
function calls(g, at = Date.now()) {
  const order = shuffle(Array.from({ length: 75 }, (_, i) => i + 1), rng(Number(g.seed)));
  const end = g.won_at ? Number(g.won_at) : at;
  const n = Math.max(0, Math.min(75, Math.floor((end - Number(g.started)) / Number(g.every)) + 1));
  return order.slice(0, n);
}
export function bingoCard(seed, uid) {
  const r = rng((Number(seed) ^ hashNum(uid)) >>> 0), cols = [];
  for (let c = 0; c < 5; c++) cols.push(shuffle(Array.from({ length: 15 }, (_, i) => c * 15 + i + 1), r).slice(0, 5));
  const card = Array.from({ length: 5 }, (_, row) => cols.map(col => col[row]));
  card[2][2] = 0;
  return card;
}
export function hasLine(card, called) {
  const ok = n => n === 0 || called.has(n), lines = [];
  for (let i = 0; i < 5; i++) { lines.push([0, 1, 2, 3, 4].map(j => card[i][j])); lines.push([0, 1, 2, 3, 4].map(j => card[j][i])); }
  lines.push([0, 1, 2, 3, 4].map(j => card[j][j])); lines.push([0, 1, 2, 3, 4].map(j => card[j][4 - j]));
  return lines.some(l => l.every(ok));
}
const isOver = g => !!g.ended || !!g.winner || Date.now() > Number(g.started) + 77 * Number(g.every);
const latest = () => one('SELECT * FROM bingo ORDER BY started DESC LIMIT 1');
async function bingo(u) {
  const g = await latest();
  if (!g || (isOver(g) && Date.now() - Number(g.won_at || g.ended || (Number(g.started) + 77 * Number(g.every))) > HOUR)) return { game: null, card: null, joined: false };
  const joined = !!(await one('SELECT 1 FROM bingo_players WHERE game=? AND uid=?', g.id, u.id));
  const host = await one('SELECT handle,label FROM users WHERE id=?', g.host), winner = g.winner ? await one('SELECT handle,label FROM users WHERE id=?', g.winner) : null;
  const players = Number((await one('SELECT count(*) AS n FROM bingo_players WHERE game=?', g.id)).n);
  return { game: { id: g.id, host: host?.label || host?.handle || 'Staff', started: Number(g.started), every: Number(g.every), called: calls(g), prize: Number(g.prize), winner: winner ? (winner.label || winner.handle) : null, players, over: isOver(g) },
    card: joined ? bingoCard(g.seed, u.id) : null, joined, now: Date.now() };
}
async function bingoPost(action, u, d) {
  const g = await latest();
  if (action === 'bingo-start') {
    if (!isStaff(u)) fail(403, 'Only staff can host bingo.');
    if (g && !isOver(g)) fail(409, 'A bingo game is already running.');
    const prize = Math.max(0, Math.min(300, Math.round(Number(d.prize) || 100)));
    const id = createHash('sha256').update(u.id + Date.now() + Math.random()).digest('hex').slice(0, 12);
    // A short wait before the first number so people can join.
    const started = Date.now() + Math.min(60000, Math.max(0, Number(d.delay ?? 30) * 1000));
    await run('INSERT INTO bingo(id,host,started,every,seed,prize) VALUES(?,?,?,?,?,?)', id, u.id, started, bingoEvery(), hashNum(id) >>> 0, prize);
    try { await postAsGoop('Bingo night is on! ' + (prize ? 'The first full line wins ' + prize + ' coins. ' : '') + 'Join from Community, Bingo.'); } catch {}
    return { id, started, prize };
  }
  if (!g || isOver(g)) fail(404, 'There is no bingo game running right now.');
  if (action === 'bingo-stop') {
    if (!isStaff(u)) fail(403, 'Only staff can stop bingo.');
    await run('UPDATE bingo SET ended=? WHERE id=?', Date.now(), g.id);
    return { ok: true };
  }
  if (action === 'bingo-join') {
    rate('bingo-join:' + u.id, 10, MIN);
    await run('INSERT OR IGNORE INTO bingo_players(game,uid) VALUES(?,?)', g.id, u.id);
    return { card: bingoCard(g.seed, u.id) };
  }
  // bingo-claim
  rate('bingo-claim:' + u.id, 10, MIN);
  if (!(await one('SELECT 1 FROM bingo_players WHERE game=? AND uid=?', g.id, u.id))) fail(400, 'Join the game first.');
  if ((falseClaims.get(u.id) || 0) > Date.now()) fail(429, 'Wait a few seconds before calling bingo again.');
  if (!hasLine(bingoCard(g.seed, u.id), new Set(calls(g)))) { falseClaims.set(u.id, Date.now() + 20000); return { won: false }; }
  const now = Date.now();
  const r = await run('UPDATE bingo SET winner=?, won_at=? WHERE id=? AND winner IS NULL', u.id, now, g.id);
  if (!r) return { won: false, late: true };
  if (Number(g.prize)) await addCoins(u.id, Number(g.prize), 'Won bingo');
  try { await postAsGoop('BINGO! ' + (u.label || u.handle) + ' wins' + (Number(g.prize) ? ' ' + g.prize + ' coins' : '') + '. Thanks for playing!'); } catch {}
  return { won: true, prize: Number(g.prize) };
}

// ---------- Reply threads ----------
async function threadOf(u, d, canRead) {
  rate('thread:' + u.id, 60, MIN);
  const room = str(d.room, 80), id = str(d.id, 80);
  if (!room || !id) fail(400, 'Choose a message.');
  await canRead(room, u);
  const rows = await all(`WITH RECURSIVE t(id,depth) AS (SELECT ?,0 UNION ALL SELECT r.message_id,t.depth+1 FROM msg_replies r JOIN t ON r.reply_to=t.id WHERE t.depth<20)
    SELECT m.id,m.uid,m.label,u.handle,m.text,m.time,r.reply_to AS replyTo,(SELECT 1 FROM msg_images i WHERE i.message_id=m.id) AS image
    FROM t JOIN msgs m ON m.id=t.id LEFT JOIN users u ON u.id=m.uid LEFT JOIN msg_replies r ON r.message_id=m.id WHERE m.room=? ORDER BY m.time LIMIT 300`, id, room);
  const hidden = new Set((await all('SELECT CASE WHEN owner=? THEN target ELSE owner END AS id FROM blocks WHERE owner=? OR target=?', u.id, u.id, u.id)).map(r => r.id));
  const list = rows.filter(m => !hidden.has(m.uid)).map(m => ({ id: m.id, uid: m.uid, label: m.label, handle: m.handle || null, text: m.text, time: Number(m.time), replyTo: m.replyTo || null, image: !!m.image }));
  const root = list.find(m => m.id === id);
  if (!root) fail(404, 'That message is gone.');
  return { root, replies: list.filter(m => m.id !== id) };
}

// ---------- Statuses that clear themselves ----------
async function sweepStatuses() {
  const now = Date.now(), due = await all('SELECT uid FROM status_until WHERE until<=?', now);
  for (const r of due) await run('UPDATE profile_extra SET status_text=NULL,status_emoji=NULL WHERE uid=?', r.uid);
  if (due.length) await run('DELETE FROM status_until WHERE until<=?', now);
}
async function statusExpiry(u, d) {
  rate('status-expiry:' + u.id, 20, 10 * MIN);
  const minutes = Math.round(Number(d.minutes) || 0);
  if (minutes < 0 || minutes > 7 * 24 * 60) fail(400, 'Pick up to 7 days.');
  if (!minutes) { await run('DELETE FROM status_until WHERE uid=?', u.id); return { until: 0 }; }
  const until = Date.now() + minutes * statusMinute();
  await run('INSERT INTO status_until(uid,until) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET until=excluded.until', u.id, until);
  return { until };
}

// ---------- The welcome squad ----------
async function welcome(u) {
  const member = !!(await one('SELECT 1 FROM welcome_squad WHERE uid=?', u.id));
  const newcomers = (await all(`SELECT u.id,u.handle,u.label,p.joined,(SELECT count(*) FROM welcome_greets g WHERE g.new_uid=u.id) AS greets,
      (SELECT 1 FROM welcome_greets g WHERE g.new_uid=u.id AND g.by_uid=?) AS mine
    FROM profiles p JOIN users u ON u.id=p.uid WHERE p.joined>=? AND u.id<>? AND u.handle IS NOT NULL ORDER BY p.joined DESC LIMIT 30`, u.id, Date.now() - 3 * DAY, u.id))
    .map(r => ({ handle: r.handle, label: r.label, joined: Number(r.joined), greets: Number(r.greets), greeted: !!r.mine }));
  const recent = (await all('SELECT u.handle FROM profiles p JOIN users u ON u.id=p.uid WHERE p.joined>=? AND u.handle IS NOT NULL ORDER BY p.joined DESC LIMIT 300', Date.now() - 7 * DAY)).map(r => r.handle);
  const squad = (await all('SELECT u.handle,u.label FROM welcome_squad w JOIN users u ON u.id=w.uid ORDER BY w.since LIMIT 50')).map(r => ({ handle: r.handle, label: r.label }));
  return { member, newcomers, recent, squad };
}
async function welcomeGreet(u, d) {
  rate('welcome-greet:' + u.id, 30, HOUR);
  if (!(await one('SELECT 1 FROM welcome_squad WHERE uid=?', u.id))) fail(403, 'Join the welcome squad first.');
  const who = await one('SELECT u.id,u.handle,p.joined FROM users u JOIN profiles p ON p.uid=u.id WHERE u.handle=?', str(d.handle, 40));
  if (!who || Number(who.joined) < Date.now() - 7 * DAY) fail(404, 'That member is not new any more.');
  if (who.id === u.id) fail(400, 'You cannot welcome yourself.');
  const r = await run('INSERT OR IGNORE INTO welcome_greets(new_uid,by_uid,time) VALUES(?,?,?)', who.id, u.id, Date.now());
  let coins = 0;
  if (r) {
    const todays = Number((await one('SELECT count(*) AS n FROM welcome_greets WHERE by_uid=? AND time>=?', u.id, today() * DAY)).n);
    if (todays <= 5) { coins = 5; await addCoins(u.id, 5, 'Welcomed a new member'); }
  }
  return { ok: true, coins };
}

// ---------- Sticker packs (pixel art from Goop Studio) ----------
const isPicture = (type, b) => type === 'image/png' ? b[0] === 0x89 && b[1] === 0x50 : type === 'image/gif' ? b.subarray(0, 3).toString() === 'GIF' : type === 'image/webp' ? b.subarray(8, 12).toString() === 'WEBP' : false;
export const stickerCode = uid => createHash('sha256').update('sticker:' + uid).digest('hex').slice(0, 5);
const stickerNames = async uid => (await all('SELECT name FROM stickers WHERE uid=? ORDER BY time', uid)).map(r => r.name);
async function stickers(u) {
  const saved = [];
  for (const r of await all('SELECT u.id,u.handle,u.label FROM sticker_saves s JOIN users u ON u.id=s.owner WHERE s.uid=? ORDER BY s.time LIMIT 20', u.id)) {
    const names = await stickerNames(r.id); if (names.length) saved.push({ handle: r.handle, label: r.label, stickers: names });
  }
  return { mine: await stickerNames(u.id), saved };
}
async function stickerAdd(u, d) {
  rate('sticker-add:' + u.id, 20, HOUR);
  if (u.muted > Date.now()) fail(403, 'Your account is muted.');
  const short = typeof d.name === 'string' && /^[a-z0-9]{2,12}$/.test(d.name) ? d.name : fail(400, 'Name it with 2–12 lowercase letters or numbers.');
  clean(short, 'message', 12);
  const m = typeof d.image === 'string' && d.image.match(/^data:(image\/(?:png|webp|gif));base64,([A-Za-z0-9+/=]{20,})$/);
  if (!m) fail(400, 'Use a PNG, WebP or GIF picture.');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > 50000 || !isPicture(m[1], bytes)) fail(400, 'Sticker pictures must be under 50 KB.');
  const name = 'st_' + stickerCode(u.id) + '_' + short;
  const taken = await one('SELECT uid FROM stickers WHERE name=?', name);
  if (!taken && Number((await one('SELECT count(*) AS n FROM stickers WHERE uid=?', u.id)).n) >= 16) fail(409, 'You can have up to 16 stickers. Remove one first.');
  if (!taken && await one('SELECT 1 FROM emojis WHERE name=?', name)) fail(409, 'That name is taken.');
  await run('INSERT INTO emojis(name,type,data,by_user,time) VALUES(?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET type=excluded.type,data=excluded.data', name, m[1], m[2], u.id, Date.now());
  await run('INSERT OR IGNORE INTO stickers(name,uid,time) VALUES(?,?,?)', name, u.id, Date.now());
  return { name };
}
async function stickerPost(action, u, d) {
  if (action === 'sticker-add') return stickerAdd(u, d);
  if (action === 'sticker-remove') {
    const s = await one('SELECT name,uid FROM stickers WHERE name=?', str(d.name, 40));
    if (!s) fail(404, 'That sticker is gone.');
    if (s.uid !== u.id && !permissions(u.staff || 0).timeout) fail(403, 'You can only remove your own stickers.');
    await run('DELETE FROM emojis WHERE name=?', s.name); await run('DELETE FROM stickers WHERE name=?', s.name);
    return { ok: true };
  }
  rate('sticker-pack:' + u.id, 60, MIN);
  const owner = await one('SELECT id,handle,label FROM users WHERE handle=?', str(d.handle, 40));
  if (!owner) fail(404, 'No account has that name.');
  if (action === 'sticker-pack') return { handle: owner.handle, label: owner.label, stickers: await stickerNames(owner.id), saved: !!(await one('SELECT 1 FROM sticker_saves WHERE uid=? AND owner=?', u.id, owner.id)) };
  // sticker-save
  if (owner.id === u.id) fail(400, 'Your own stickers are already in your picker.');
  if (d.on === false) { await run('DELETE FROM sticker_saves WHERE uid=? AND owner=?', u.id, owner.id); return { saved: false }; }
  if (Number((await one('SELECT count(*) AS n FROM sticker_saves WHERE uid=?', u.id)).n) >= 20) fail(409, 'You can save up to 20 sticker packs.');
  await run('INSERT OR IGNORE INTO sticker_saves(uid,owner,time) VALUES(?,?,?)', u.id, owner.id, Date.now());
  return { saved: true };
}

// ---------- Staff on duty ----------
const DUTY_HOURS = 4;
async function duty(u) {
  const rows = await all('SELECT u.handle,u.label,d.since,d.uid FROM staff_duty d JOIN users u ON u.id=d.uid WHERE d.since>=? ORDER BY d.since', Date.now() - DUTY_HOURS * HOUR);
  return { staff: rows.map(r => ({ handle: r.handle, label: r.label, since: Number(r.since) })), me: rows.some(r => r.uid === u.id), hours: DUTY_HOURS };
}
async function dutySet(u, d) {
  if (!isStaff(u)) fail(403, 'Only staff can go on duty.');
  rate('duty:' + u.id, 20, HOUR);
  if (d.on === false) await run('DELETE FROM staff_duty WHERE uid=?', u.id);
  else await run('INSERT INTO staff_duty(uid,since) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET since=excluded.since', u.id, Date.now());
  return duty(u);
}

const GETS = new Set(['crossword', 'bingo', 'status-expiry', 'welcome', 'stickers', 'duty']);
const POSTS = new Set(['crossword-guess', 'bingo-start', 'bingo-stop', 'bingo-join', 'bingo-claim', 'thread', 'status-expiry', 'welcome-join', 'welcome-greet',
  'sticker-add', 'sticker-remove', 'sticker-pack', 'sticker-save', 'duty']);
export async function plus8Get(action, u) {
  if (!GETS.has(action)) return undefined;
  switch (action) {
    case 'crossword': return crossword();
    case 'bingo': return bingo(u);
    case 'status-expiry': { const r = await one('SELECT until FROM status_until WHERE uid=?', u.id); return { until: r && Number(r.until) > Date.now() ? Number(r.until) : 0 }; }
    case 'welcome': return welcome(u);
    case 'stickers': return stickers(u);
    case 'duty': return duty(u);
  }
}
export async function plus8Post(action, u, d, canRead) {
  if (!POSTS.has(action)) return undefined;
  switch (action) {
    case 'crossword-guess': return crosswordGuess(u, d);
    case 'bingo-start': case 'bingo-stop': case 'bingo-join': case 'bingo-claim': return bingoPost(action, u, d);
    case 'thread': return threadOf(u, d, canRead);
    case 'status-expiry': return statusExpiry(u, d);
    case 'welcome-join':
      if (d.on === false) await run('DELETE FROM welcome_squad WHERE uid=?', u.id);
      else { if (u.muted > Date.now()) fail(403, 'Your account is muted.'); await run('INSERT OR IGNORE INTO welcome_squad(uid,since) VALUES(?,?)', u.id, Date.now()); }
      return welcome(u);
    case 'welcome-greet': return welcomeGreet(u, d);
    case 'duty': return dutySet(u, d);
    default: return stickerPost(action, u, d);
  }
}
// Clears statuses whose time is up, once a minute.
export function startPlus8() {
  setInterval(() => void withStore(true, sweepStatuses).catch(() => {}), Math.min(MIN, statusMinute())).unref();
}
export const _test = { buildCrossword, bingoCard, hasLine, calls, sweepStatuses, WORDS };
