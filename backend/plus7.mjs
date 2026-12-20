// Goop part 7: free content and a few account extras.
//
// Public (no account), all cached on the server so the free upstreams see few requests:
//   GET /api/content/space                 -> {apod:[{date,title,text,image,video,credit}], launches:[{name,when,provider,pad,status,image,mission}]}
//   GET /api/content/news?topic=           -> {topic, items:[{title,link,date,source,summary}]}   topics: kids, world, science, tech, sports, space
//   GET /api/content/ebooks?q=             -> {books:[{id,title,author,downloads}]}               Project Gutenberg, through Gutendex
//   GET /api/content/ebook?id=&page=       -> {id,title,author,page,pages,text}
//   GET /api/content/chess                 -> today's puzzle {id,rating,themes,color,board,solution:[[from,to,promo]],boards:[...]}
//   GET /api/content/player?q=             -> {players:[{id,name,sport,league,team}]}
//   GET /api/content/player?sport=&league=&id= -> {player:{...}}
// Signed in, through the chat API:
//   POST play-minutes {minutes}            minutes spent in catalog games since the last report (Goop sends it every few minutes)
//   GET  play-hours                        -> {week:[{handle,label,minutes}], mine}
//   POST chapter-comments {key}            -> {comments:[{id,text,handle,label,time,mine}]}
//   POST chapter-comment {key,text}        -> {comments:[...]}
//   POST chapter-comment-delete {id}       -> {ok}
//   POST save-share {game, slot}           -> {code, until}   share a save state from your cloud slots for 14 days
//   POST save-code {code}                  -> {game, kind, data, from}
import { randomBytes } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { chessCore } from './duel-games.mjs';

const HOUR = 3600000, DAY = 24 * HOUR, WEEK = 7 * DAY;
const UP = {
  nasa: () => process.env.GOOP_NASA_API || 'https://api.nasa.gov',
  launches: () => process.env.GOOP_LAUNCH_API || 'https://ll.thespacedevs.com',
  gutendex: () => process.env.GOOP_GUTENDEX_API || 'https://gutendex.com',
  gutenberg: () => process.env.GOOP_GUTENBERG || 'https://www.gutenberg.org',
  lichess: () => process.env.GOOP_LICHESS_API || 'https://lichess.org',
  espn: () => process.env.GOOP_ESPN_SEARCH || 'https://site.api.espn.com',
  feeds: () => process.env.GOOP_FEED_BASE || '',
};
const line = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const httpsUrl = v => /^https:\/\//i.test(String(v || '')) ? String(v).slice(0, 600) : null;

// ---------- A small cache in front of every upstream ----------
const cache = new Map(), inflight = new Map();
async function cached(key, ttl, make) {
  const hit = cache.get(key); if (hit && Date.now() - hit.at < ttl) return hit.data;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try { const data = await make(); if (cache.size > 400) cache.clear(); cache.set(key, { at: Date.now(), data }); return data; }
    catch (e) { if (hit) return hit.data; throw e; }
    finally { inflight.delete(key); }
  })();
  inflight.set(key, job); return job;
}
async function fetchText(url, { ms = 15000, max = 3e6, accept = '*/*' } = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Goop/1.0 (+https://github.com/goopunblocked)', Accept: accept }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) fail(502, 'That service answered HTTP ' + r.status + '.');
  const reader = r.body.getReader(), parts = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > max) { reader.cancel(); fail(413, 'That is too big to load.'); } parts.push(value); }
  return Buffer.concat(parts).toString('utf8');
}
const fetchJson = async (url, ms) => { const t = await fetchText(url, { ms, accept: 'application/json' }); try { return JSON.parse(t); } catch { fail(502, 'That service sent something unexpected.'); } };

// ---------- Space: NASA picture of the day and upcoming launches ----------
async function space() {
  return cached('space', 3 * HOUR, async () => {
    const key = process.env.GOOP_NASA_KEY || 'DEMO_KEY', start = new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10);
    const [apodR, launchR] = await Promise.allSettled([
      fetchJson(UP.nasa() + '/planetary/apod?thumbs=true&start_date=' + start + '&api_key=' + encodeURIComponent(key)),
      fetchJson(UP.launches() + '/2.2.0/launch/upcoming/?limit=8&mode=normal'),
    ]);
    const apod = (apodR.status === 'fulfilled' && Array.isArray(apodR.value) ? apodR.value : []).reverse().map(a => ({
      date: line(a.date, 10), title: line(a.title, 160), text: line(a.explanation, 2000), credit: line(a.copyright, 120),
      image: a.media_type === 'image' ? httpsUrl(a.url) : httpsUrl(a.thumbnail_url), hd: a.media_type === 'image' ? httpsUrl(a.hdurl) : null,
      video: a.media_type === 'video' && /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\/[\w-]{11}/.test(String(a.url || '')) ? String(a.url).split('?')[0] : null,
    })).filter(a => a.title && (a.image || a.video));
    const launches = (launchR.status === 'fulfilled' ? launchR.value.results || [] : []).map(l => ({
      name: line(l.name, 140), when: Date.parse(l.net) || null, provider: line(l.launch_service_provider?.name, 80), pad: line(l.pad?.location?.name || l.pad?.name, 120),
      status: line(l.status?.name, 60), image: httpsUrl(l.image), mission: line(l.mission?.description, 600),
    })).filter(l => l.name);
    if (!apod.length && !launches.length) fail(502, 'Space news is not available right now.');
    return { apod, launches };
  });
}

// ---------- News headlines, with a filter that keeps them suitable for school ----------
const FEEDS = {
  kids: [['BBC Newsround', 'https://feeds.bbci.co.uk/newsround/rss.xml']],
  world: [['BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml'], ['NPR', 'https://feeds.npr.org/1004/rss.xml']],
  science: [['BBC Science', 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml'], ['ScienceDaily', 'https://www.sciencedaily.com/rss/top/science.xml']],
  tech: [['BBC Technology', 'https://feeds.bbci.co.uk/news/technology/rss.xml'], ['NPR Technology', 'https://feeds.npr.org/1019/rss.xml']],
  sports: [['BBC Sport', 'https://feeds.bbci.co.uk/sport/rss.xml']],
  space: [['NASA', 'https://www.nasa.gov/news-release/feed/']],
};
// Headlines about violence, crime, death, drugs, sex or abuse are left out.
const UNSAFE = /\b(kill(s|ed|ing|er)?|murder\w*|shoot(ing|er|s)?|shot dead|stab\w*|rape\w*|sex\w*|porn\w*|nude\w*|abuse\w*|assault\w*|suicid\w*|terror\w*|bomb(s|ing|ed)?|massacre\w*|dead|death\w*|die[sd]?|dying|corpse|body found|bodies|gun(s|man|men|fire)?|war crime\w*|torture\w*|hostage\w*|overdose\w*|drug\w*|cocaine|heroin|fentanyl|execut\w*|kidnap\w*|trafficking|paedophil\w*|pedophil\w*|grooming|graphic|explicit|strip club|escort|brothel|casino|gambl\w*|betting|alcohol|drunk\w*|violen\w*|riot\w*|slaughter\w*|genocide|beheaded|injur\w*|attack(s|ed|er)?|airstrike\w*|missile\w*|wounded|casualt\w*)\b/i;
const tag = (xml, name) => { const m = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i')); return m ? m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#8217;/g, "'").replace(/&#8216;/g, "'").replace(/&#822[01];/g, '"').replace(/&#8211;|&#8212;/g, '-').replace(/\s+/g, ' ').trim() : ''; };
export function parseNews(xml, source) {
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].slice(0, 60).map(m => {
    const it = m[0];
    return { title: tag(it, 'title').slice(0, 200), link: httpsUrl(tag(it, 'link')) || httpsUrl(tag(it, 'guid')), date: Date.parse(tag(it, 'pubDate')) || null, source, summary: tag(it, 'description').slice(0, 300) };
  }).filter(x => x.title && x.link && !UNSAFE.test(x.title + ' ' + x.summary));
}
async function news(topic) {
  if (!Object.hasOwn(FEEDS, topic)) topic = 'kids';
  return cached('news:' + topic, 30 * 60000, async () => {
    const got = await Promise.allSettled(FEEDS[topic].map(async ([source, url]) => parseNews(await fetchText(UP.feeds() ? UP.feeds() + '/feed/' + topic + '/' + encodeURIComponent(source) : url, { max: 2e6 }), source)));
    const items = got.flatMap(g => g.status === 'fulfilled' ? g.value : []).sort((a, b) => (b.date || 0) - (a.date || 0));
    const seen = new Set(), out = [];
    for (const x of items) { const k = x.title.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(x); } }
    if (!out.length) fail(502, 'Headlines are not available right now.');
    return { topic, items: out.slice(0, 40) };
  });
}

// ---------- Free ebooks from Project Gutenberg ----------
async function ebooks(q) {
  const term = line(q, 80);
  return cached('ebooks:' + term.toLowerCase(), 6 * HOUR, async () => {
    const d = await fetchJson(UP.gutendex() + '/books/?languages=en&mime_type=text%2Fplain' + (term ? '&search=' + encodeURIComponent(term) : '&sort=popular'), 20000);
    return { books: (d.results || []).slice(0, 32).map(b => ({ id: Number(b.id), title: line(b.title, 200), author: line((b.authors || []).map(a => String(a.name || '').split(', ').reverse().join(' ')).join(', '), 120), downloads: Number(b.download_count) || 0 })).filter(b => Number.isSafeInteger(b.id) && b.id > 0) };
  });
}
const PAGE = 14000;
export function splitBook(text) {
  let t = text.replace(/\r\n/g, '\n');
  const start = t.search(/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG[^\n]*\n/i);
  if (start >= 0) t = t.slice(t.indexOf('\n', start) + 1);
  const end = t.search(/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i);
  if (end >= 0) t = t.slice(0, end);
  t = t.replace(/\n{4,}/g, '\n\n\n').trim();
  const pages = [];
  for (let i = 0; i < t.length;) {
    let j = Math.min(t.length, i + PAGE);
    if (j < t.length) { const k = t.lastIndexOf('\n\n', j); if (k > i + PAGE / 2) j = k; }
    pages.push(t.slice(i, j).trim()); i = j;
  }
  return pages.length ? pages : [''];
}
async function ebook(id, page) {
  if (!/^\d{1,6}$/.test(String(id))) fail(400, 'Pick a book.');
  const book = await cached('ebook:' + id, 12 * HOUR, async () => {
    const meta = await fetchJson(UP.gutendex() + '/books/' + id, 20000).catch(() => ({}));
    const fm = meta.formats || {};
    const url = Object.entries(fm).find(([k, v]) => /^text\/plain/.test(k) && /^https:\/\/(www\.)?gutenberg\.org\//.test(String(v)) && !/\.zip$/.test(v))?.[1] || UP.gutenberg() + '/cache/epub/' + id + '/pg' + id + '.txt';
    const pages = splitBook(await fetchText(url, { ms: 30000, max: 6e6 }));
    return { id: Number(id), title: line(meta.title, 200) || 'Book ' + id, author: line((meta.authors || []).map(a => String(a.name || '').split(', ').reverse().join(' ')).join(', '), 120), pages };
  });
  const p = Math.max(0, Math.min(book.pages.length - 1, Math.floor(Number(page) || 0)));
  return { id: book.id, title: book.title, author: book.author, page: p, pages: book.pages.length, text: book.pages[p] };
}

// ---------- Daily chess puzzle (from Lichess) ----------
const { legalChess, applyChess, attacked } = chessCore;
const sqOf = s => (8 - Number(s[1])) * 8 + 'abcdefgh'.indexOf(s[0]);
const start = () => { const back = 'RNBQKBNR', board = Array(64).fill(''); for (let c = 0; c < 8; c++) { board[c] = 'b' + back[c]; board[8 + c] = 'bP'; board[48 + c] = 'wP'; board[56 + c] = 'w' + back[c]; } return { board, castle: { wK: true, wQ: true, bK: true, bQ: true }, ep: -1, color: 'w', quiet: 0, last: null }; };
export function playSan(s, san) {
  const t = san.replace(/[+#!?]+$/, '').replace(/0/g, 'O');
  const moves = legalChess(s);
  if (t === 'O-O' || t === 'O-O-O') { const m = moves.find(x => x.castle === (t === 'O-O' ? 'K' : 'Q')); if (!m) fail(502, 'Bad puzzle move ' + san); return applyChess(s, m); }
  const m = t.match(/^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([NBRQ]))?$/); if (!m) fail(502, 'Bad puzzle move ' + san);
  const piece = m[1] || 'P', to = sqOf(m[4]);
  const hits = moves.filter(x => s.board[x.from][1] === piece && x.to === to && (!m[2] || (x.from & 7) === 'abcdefgh'.indexOf(m[2])) && (!m[3] || 8 - (x.from >> 3) === Number(m[3])) && (x.promo || '') === (m[5] || (x.promo ? 'Q' : '')));
  if (hits.length !== 1) fail(502, 'Bad puzzle move ' + san);
  return applyChess(s, hits[0]);
}
export function playUci(s, uci) {
  const from = sqOf(uci.slice(0, 2)), to = sqOf(uci.slice(2, 4)), promo = uci[4] ? uci[4].toUpperCase() : '';
  const m = legalChess(s).find(x => x.from === from && x.to === to && (x.promo || '') === promo);
  if (!m) return null; return { s: applyChess(s, m), move: [from, to, promo] };
}
export function buildPuzzle(d) {
  const sans = String(d.game?.pgn || '').replace(/\{[^}]*\}/g, ' ').replace(/\d+\.(\.\.)?/g, ' ').split(/\s+/).filter(x => x && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(x));
  const sol = (d.puzzle?.solution || []).map(String).filter(x => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(x));
  if (!sans.length || !sol.length) fail(502, 'The puzzle is not available today.');
  const tryFrom = n => { let s = start(); for (const san of sans.slice(0, n)) s = playSan(s, san); return s; };
  let s = tryFrom(sans.length);
  if (!playUci(s, sol[0]) && Number.isInteger(d.puzzle.initialPly)) s = tryFrom(d.puzzle.initialPly + 1);
  const color = s.color, boardAt = s.board.slice(), solution = [], boards = [];
  for (const u of sol) { const r = playUci(s, u); if (!r) fail(502, 'The puzzle is not available today.'); s = r.s; solution.push(r.move); boards.push(s.board.slice()); }
  return { id: line(d.puzzle.id, 20), rating: Number(d.puzzle.rating) || 0, themes: (d.puzzle.themes || []).map(t => line(t, 30)).slice(0, 8), color, board: boardAt, last: null, solution, boards, check: attacked(boardAt, boardAt.indexOf(color + 'K'), color === 'w' ? 'b' : 'w') };
}
// Used when Lichess cannot be reached: classic mate-in-one positions, one per day.
const SPARE = [
  ['6k1/5ppp/8/8/8/8/5PPP/3R2K1 w', 'd1d8'], ['r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w', 'f3f7'], ['7k/6pp/8/8/8/8/1Q6/K5R1 w', 'b2g7'],
  ['k7/pp6/8/8/8/8/8/K5R1 w', 'g1g8'], ['k7/8/1K6/8/8/8/8/7Q w', 'h1h8'], ['6k1/5ppp/8/8/8/8/6PP/R6K w', 'a1a8'],
  ['1r4k1/5ppp/8/8/8/8/5PPP/6K1 b', 'b8b1'],
];
export function fromFen(fen) {
  const [rows, color] = fen.split(' '), board = [];
  for (const ch of rows.replace(/\//g, '')) { if (/\d/.test(ch)) board.push(...Array(Number(ch)).fill('')); else board.push((ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase()); }
  return { board, castle: { wK: false, wQ: false, bK: false, bQ: false }, ep: -1, color, quiet: 0, last: null };
}
function sparePuzzle() {
  const [fen, uci] = SPARE[Math.floor(Date.now() / DAY) % SPARE.length]; const s = fromFen(fen), r = playUci(s, uci);
  return { id: 'goop-' + uci, rating: 800, themes: ['mateIn1'], color: s.color, board: s.board, last: null, solution: [r.move], boards: [r.s.board], check: false, spare: true };
}
async function chess() {
  return cached('chess:' + Math.floor(Date.now() / DAY), 6 * HOUR, async () => {
    try { return buildPuzzle(await fetchJson(UP.lichess() + '/api/puzzle/daily', 15000)); } catch { return sparePuzzle(); }
  });
}

// ---------- Sports player lookup (ESPN) ----------
async function player(q) {
  const id = String(q.get('id') || ''), sport = String(q.get('sport') || ''), league = String(q.get('league') || '');
  if (id) {
    if (!/^\d{1,10}$/.test(id) || !/^[a-z-]{2,30}$/.test(sport) || !/^[a-z0-9.-]{2,30}$/.test(league)) fail(400, 'Pick a player.');
    return cached('player:' + sport + league + id, 6 * HOUR, async () => {
      const a = (await fetchJson(UP.espn() + '/apis/common/v3/sports/' + sport + '/' + league + '/athletes/' + id)).athlete || {};
      return { player: { id, name: line(a.displayName, 80), jersey: line(a.displayJersey || a.jersey, 6), position: line(a.position?.displayName, 40), team: line(a.team?.displayName, 80), teamLogo: httpsUrl(a.team?.logos?.[0]?.href), photo: httpsUrl(a.headshot?.href),
        age: Number(a.age) || null, height: line(a.displayHeight, 20), weight: line(a.displayWeight, 20), born: line(a.displayBirthPlace, 80), experience: line(a.displayExperience, 40), draft: line(a.displayDraft, 80), status: line(a.status?.name, 30),
        stats: { title: line(a.statsSummary?.displayName, 80), list: (a.statsSummary?.statistics || []).slice(0, 8).map(s => ({ name: line(s.displayName, 50), short: line(s.abbreviation || s.shortDisplayName, 8), value: line(s.displayValue, 12), rank: line(s.rankDisplayValue, 12) })) } } };
    });
  }
  const term = line(q.get('q'), 60); if (term.length < 2) fail(400, 'Type a player’s name.');
  return cached('players:' + term.toLowerCase(), 6 * HOUR, async () => {
    const d = await fetchJson(UP.espn() + '/apis/common/v3/search?type=player&limit=20&query=' + encodeURIComponent(term));
    return { players: (d.items || []).filter(p => p.type === 'player' && /^\d+$/.test(String(p.id))).map(p => ({ id: String(p.id), name: line(p.displayName, 80), sport: line(p.sport, 30), league: line(p.league, 30), team: line(p.teamRelationships?.[0]?.displayName || p.teamRelationships?.[0]?.core?.displayName, 80) })).filter(p => p.sport && p.league).slice(0, 15) };
  });
}

// ---------- Public route ----------
const send = (res, status, body, cache) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache || 'no-store' }); res.end(JSON.stringify(body)); };
const ipOf = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
export async function content(req, res, pathname) {
  try {
    if (req.method !== 'GET') fail(405, 'Method not allowed.');
    rate('content:' + ipOf(req), 90, 60000);
    const kind = pathname.slice('/api/content/'.length), q = new URL(req.url, 'http://x').searchParams;
    if (kind === 'space') return send(res, 200, await space(), 'public, max-age=900');
    if (kind === 'news') return send(res, 200, await news(String(q.get('topic') || 'kids')), 'public, max-age=600');
    if (kind === 'ebooks') return send(res, 200, await ebooks(q.get('q')), 'public, max-age=3600');
    if (kind === 'ebook') return send(res, 200, await ebook(q.get('id'), q.get('page')), 'public, max-age=86400');
    if (kind === 'chess') return send(res, 200, await chess(), 'public, max-age=1800');
    if (kind === 'player') return send(res, 200, await player(q), 'public, max-age=3600');
    fail(404, 'Not found.');
  } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong.' }); }
}

// ---------- Weekly play hours (catalog games) ----------
const week = () => Math.floor((Date.now() + 3 * DAY) / WEEK); // weeks start on Monday (UTC)
async function playMinutes(u, d) {
  rate('play-minutes:' + u.id, 30, HOUR);
  const add = Math.floor(Number(d.minutes)); if (!Number.isSafeInteger(add) || add < 1 || add > 30) fail(400, 'Send 1 to 30 minutes.');
  const w = week(), row = await one('SELECT minutes,last FROM play_minutes WHERE week=? AND uid=?', w, u.id);
  // Never more than the real time since the last report, so the board stays honest.
  const since = row ? Math.max(0, Math.floor((Date.now() - Number(row.last)) / 60000) + 1) : 30;
  const n = Math.min(add, since);
  if (row) await run('UPDATE play_minutes SET minutes=minutes+?, last=? WHERE week=? AND uid=?', n, Date.now(), w, u.id);
  else await run('INSERT INTO play_minutes(week,uid,minutes,last) VALUES(?,?,?,?)', w, u.id, n, Date.now());
  return { added: n };
}
async function playHours(u) {
  const w = week();
  const rows = await all('SELECT p.minutes,us.handle,us.label,p.uid FROM play_minutes p JOIN users us ON us.id=p.uid WHERE p.week=? ORDER BY p.minutes DESC LIMIT 25', w);
  const me = await one('SELECT minutes FROM play_minutes WHERE week=? AND uid=?', w, u.id);
  return { week: rows.map(r => ({ handle: r.handle, label: r.label, minutes: Number(r.minutes), me: r.uid === u.id })), mine: Number(me?.minutes || 0), ends: (w + 1) * WEEK - 3 * DAY };
}

// ---------- Manga chapter discussions ----------
const chapterKey = v => { const k = String(v || ''); if (!/^[\w:.\/-]{3,160}$/.test(k)) fail(400, 'Pick a chapter.'); return k; };
async function chapterComments(u, key) {
  const rows = await all(`SELECT c.id,c.text,c.time,c.uid,us.handle,us.label FROM chapter_comments c JOIN users us ON us.id=c.uid WHERE c.key=? ORDER BY c.time DESC LIMIT 100`, key);
  return { comments: rows.map(r => ({ id: r.id, text: r.text, time: Number(r.time), handle: r.handle, label: r.label, mine: r.uid === u.id })) };
}
async function chapterComment(u, d) {
  if (u.muted) fail(403, 'You are muted right now.');
  rate('chapter-comment:' + u.id, 10, 10 * 60000);
  const key = chapterKey(d.key), text = clean(d.text, 'message', 500);
  await run('INSERT INTO chapter_comments(id,key,uid,text,time) VALUES(?,?,?,?,?)', randomBytes(8).toString('hex'), key, u.id, text, Date.now());
  return chapterComments(u, key);
}
async function chapterDelete(u, d) {
  const r = await one('SELECT uid FROM chapter_comments WHERE id=?', String(d.id || ''));
  if (!r) fail(404, 'That comment is gone.');
  if (r.uid !== u.id && !permissions(u.staff || 0).timeout && !u.admin) fail(403, 'You can only delete your own comments.');
  await run('DELETE FROM chapter_comments WHERE id=?', String(d.id)); return { ok: true };
}

// ---------- Retro save states shared as a code ----------
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => [...randomBytes(8)].map(b => CODE_CHARS[b % CODE_CHARS.length]).join('');
async function saveShare(u, d) {
  rate('save-share:' + u.id, 10, HOUR);
  const slot = Number(d.slot); if (![1, 2].includes(slot)) fail(400, 'Pick slot 1 or 2.');
  const game = String(d.game || '').slice(0, 200);
  const s = await one('SELECT kind,data FROM cloud_saves WHERE uid=? AND game=? AND slot=?', u.id, game, slot);
  if (!s) fail(404, 'Save to that slot first.');
  await run('DELETE FROM save_shares WHERE until<?', Date.now());
  const mine = await all('SELECT code FROM save_shares WHERE uid=? ORDER BY until', u.id);
  if (mine.length >= 10) await run('DELETE FROM save_shares WHERE code=?', mine[0].code);
  const code = newCode(), until = Date.now() + 14 * DAY;
  await run('INSERT INTO save_shares(code,uid,game,kind,data,until) VALUES(?,?,?,?,?,?)', code, u.id, game, s.kind, s.data, until);
  return { code, until };
}
async function saveCode(u, d) {
  rate('save-code:' + u.id, 30, HOUR);
  const code = String(d.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) fail(400, 'Save codes are 8 letters and numbers.');
  const r = await one('SELECT s.game,s.kind,s.data,s.until,us.handle FROM save_shares s JOIN users us ON us.id=s.uid WHERE s.code=?', code);
  if (!r || Number(r.until) < Date.now()) fail(404, 'That code does not exist or has expired.');
  return { game: r.game, kind: r.kind, data: r.data, from: r.handle };
}

const GETS = new Set(['play-hours']);
const POSTS = new Set(['play-minutes', 'chapter-comments', 'chapter-comment', 'chapter-comment-delete', 'save-share', 'save-code']);
export async function plus7Get(action, u) {
  if (!GETS.has(action)) return undefined;
  return playHours(u);
}
export async function plus7Post(action, u, d) {
  if (!POSTS.has(action)) return undefined;
  switch (action) {
    case 'play-minutes': return playMinutes(u, d);
    case 'chapter-comments': rate('chapter-read:' + u.id, 120, 60000); return chapterComments(u, chapterKey(d.key));
    case 'chapter-comment': return chapterComment(u, d);
    case 'chapter-comment-delete': return chapterDelete(u, d);
    case 'save-share': return saveShare(u, d);
    case 'save-code': return saveCode(u, d);
  }
}
export const _test = { parseNews, splitBook, buildPuzzle, playSan, fromFen, SPARE, week };
