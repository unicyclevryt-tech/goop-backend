// Goop accounts and community, part 5: cloud game saves, player tips, difficulty votes, coins for confirmed
// dead-game reports, a bigger profile showcase, song of the day, study rooms, a shared pixel board,
// a weekly caption contest, friend suggestions, and movie ratings you can compare with friends.
//
//   POST cloud-list {game}                         -> {slots:[{slot,kind,size,time}]}
//   POST cloud-load {game, slot}                   -> {kind, data, time}
//   POST cloud-save {game, slot, kind, data}       -> {time}       kind 'storage' (JSON) or 'state' (base64), up to 1.5 MB
//   POST cloud-delete {game, slot}                 -> {ok}
//   POST game-tips {game}                          -> {tips:[{id,text,label,handle,score,mine,vote}]}
//   POST tip-add {game, text} / tip-vote {id, v} / tip-delete {id}
//   GET  difficulty-all                            -> {games:{game:[avg,n]}}
//   POST difficulty-vote {game, v:1..5}            -> {avg, n}
//   POST game-report-confirm {id}                  -> {paid}       admins: pays everyone who reported that game
//   POST showcase-plus {games, movie, hours}       -> {ok}         shown on the profile card
//   POST song-today {}                               -> {song, avg, n, mine, week, nominated}
//   POST song-nominate {title, artist, videoId} / song-rate {stars}
//   POST study-create {name, focus, rest} / study-join {code} / study-leave {code} / study-say {code, text} / study-status {code, status}
//   GET  study/<code>                              -> room with timer, members and quiet chat
//   GET  pixels | pixels/<version>                 -> {size, palette, data | changes, version, wait}
//   POST pixel {x, y, c}                           -> {wait}
//   POST caption {}                                  -> this week's picture, captions and votes
//   POST caption-add {text} / caption-vote {id} / caption-image {image} (staff)
//   GET  friend-suggestions                        -> {people:[{handle,label,reasons}]}
//   POST movie-rate {id, kind, title, stars}       -> {ok}
//   POST movie-ratings {id, kind}                  -> {avg, n, mine, friends:[{label,handle,stars}]}
import { randomUUID, randomBytes } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add as addCoins } from './economy.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const gameKey = v => str(v, 200);
const staffCan = (u, p) => !!permissions(u.staff || 0)[p];


// ---------- Cloud saves ----------
export const CLOUD_MAX = 1_500_000;
const SLOT_MAX = 3, USER_MAX = 40_000_000;
async function cloudSave(u, d) {
  rate('cloud-save:' + u.id, 60, HOUR);
  const game = gameKey(d.game), slot = Number(d.slot ?? 0), kind = d.kind === 'state' ? 'state' : 'storage';
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_MAX) fail(400, 'Pick slot 1, 2 or 3.');
  const data = typeof d.data === 'string' ? d.data : fail(400, 'Nothing to save.');
  if (data.length > CLOUD_MAX) fail(413, 'That save is too big for the cloud (1.5 MB at most).');
  if (kind === 'storage') { try { const o = JSON.parse(data); if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0; } catch { fail(400, 'Invalid save.'); } }
  else if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) fail(400, 'Invalid save state.');
  const used = Number((await one('SELECT COALESCE(sum(size),0) AS n FROM cloud_saves WHERE uid=? AND NOT (game=? AND slot=?)', u.id, game, slot)).n);
  if (used + data.length > USER_MAX) fail(409, 'Your cloud saves are full. Delete some old ones first.');
  const time = Date.now();
  await run('INSERT INTO cloud_saves(uid,game,slot,kind,data,size,time) VALUES(?,?,?,?,?,?,?) ON CONFLICT(uid,game,slot) DO UPDATE SET kind=excluded.kind,data=excluded.data,size=excluded.size,time=excluded.time',
    u.id, game, slot, kind, data, data.length, time);
  return { time };
}

// ---------- Player tips ----------
async function tipsFor(u, d) {
  const game = gameKey(d.game);
  const rows = await all(`SELECT t.id,t.text,t.time,t.uid,us.label,us.handle,
      COALESCE((SELECT sum(v) FROM tip_votes v WHERE v.tip=t.id),0) AS score,(SELECT v FROM tip_votes v WHERE v.tip=t.id AND v.uid=?) AS vote
    FROM game_tips t JOIN users us ON us.id=t.uid WHERE t.game=? ORDER BY score DESC,t.time DESC LIMIT 40`, u.id, game);
  return { tips: rows.map(r => ({ id: r.id, text: r.text, time: Number(r.time), label: r.label, handle: r.handle, score: Number(r.score), vote: Number(r.vote) || 0, mine: r.uid === u.id })) };
}
async function tipAdd(u, d) {
  rate('tip:' + u.id, 10, HOUR);
  if (u.muted > Date.now()) fail(403, 'You cannot post while muted.');
  const game = gameKey(d.game), text = clean(d.text, 'message', 300);
  if (text.length < 8) fail(400, 'Write a little more so the tip helps.');
  if (Number((await one('SELECT count(*) AS n FROM game_tips WHERE game=? AND uid=?', game, u.id)).n) >= 5) fail(409, 'You can post up to 5 tips per game.');
  const id = randomUUID().slice(0, 12);
  await run('INSERT INTO game_tips(id,game,uid,text,time) VALUES(?,?,?,?,?)', id, game, u.id, text, Date.now());
  return { id };
}

// ---------- Difficulty votes ----------
let diffCache = null;
async function difficultyAll() {
  if (diffCache && Date.now() - diffCache.at < 60000) return diffCache.value;
  const rows = await all('SELECT game,avg(v) AS a,count(*) AS n FROM game_difficulty GROUP BY game');
  const value = { games: Object.fromEntries(rows.map(r => [r.game, [Math.round(Number(r.a) * 10) / 10, Number(r.n)]])) };
  diffCache = { at: Date.now(), value };
  return value;
}

// ---------- Profile showcase extras ----------
async function showcasePlus(u, d) {
  const games = (Array.isArray(d.games) ? d.games : []).slice(0, 3).map(g => clean(String(g || '').slice(0, 80), 'message', 80)).filter(Boolean);
  const movie = d.movie ? clean(String(d.movie).slice(0, 100), 'message', 100) : '';
  const hours = d.hours && typeof d.hours === 'object' ? Object.fromEntries(Object.entries(d.hours).slice(0, 5).map(([k, v]) => [clean(String(k).slice(0, 80), 'message', 80), Math.max(0, Math.min(1e6, Math.round(Number(v) || 0)))])) : {};
  const total = Math.max(0, Math.min(1e7, Math.round(Number(d.total) || 0)));
  await run('INSERT INTO showcase_plus(uid,data) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET data=excluded.data', u.id, JSON.stringify({ games, movie, hours, total }));
  return { ok: true };
}
export async function showcasePlusOf(uid) {
  const r = await one('SELECT data FROM showcase_plus WHERE uid=?', uid);
  let s = null; try { s = r ? JSON.parse(r.data) : null; } catch {}
  const scores = await all('SELECT game,score FROM high_scores WHERE uid=? ORDER BY time DESC LIMIT 6', uid);
  if (!s && !scores.length) return null;
  return { ...(s || {}), scores: scores.map(x => ({ game: x.game, score: Number(x.score) })) };
}

// ---------- Song of the day ----------
async function songToday(u) {
  const day = today();
  let song = await one('SELECT title,artist,video FROM song_days WHERE day=?', day);
  if (!song) {
    // The most-nominated song from the last week that hasn't been the song of the day yet.
    const pick = await one(`SELECT title,artist,max(video) AS video,count(*) AS n FROM song_noms WHERE day>=? AND day<=?
        AND lower(title||'|'||artist) NOT IN (SELECT lower(title||'|'||artist) FROM song_days)
        GROUP BY lower(title||'|'||artist) ORDER BY n DESC, min(day) ASC LIMIT 1`, day - 7, day);
    if (pick) { await run('INSERT OR IGNORE INTO song_days(day,title,artist,video) VALUES(?,?,?,?)', day, pick.title, pick.artist, pick.video || null); song = await one('SELECT title,artist,video FROM song_days WHERE day=?', day); }
  }
  const r = await one('SELECT avg(stars) AS a,count(*) AS n FROM song_ratings WHERE day=?', day);
  const mine = await one('SELECT stars FROM song_ratings WHERE day=? AND uid=?', day, u.id);
  const week = await all(`SELECT d.day,d.title,d.artist,d.video,avg(r.stars) AS a,count(r.uid) AS n FROM song_days d LEFT JOIN song_ratings r ON r.day=d.day
      WHERE d.day>=? AND d.day<=? GROUP BY d.day ORDER BY a DESC, n DESC`, day - 7, day);
  const nominated = await one('SELECT title,artist FROM song_noms WHERE uid=? AND day=?', u.id, day);
  return { day, song: song ? { title: song.title, artist: song.artist, videoId: song.video || '' } : null, avg: r.n ? Math.round(Number(r.a) * 10) / 10 : null, n: Number(r.n),
    mine: mine ? Number(mine.stars) : 0, nominated: nominated || null,
    week: week.map(w => ({ day: Number(w.day), title: w.title, artist: w.artist, videoId: w.video || '', avg: w.n ? Math.round(Number(w.a) * 10) / 10 : null, n: Number(w.n) })) };
}

// ---------- Study rooms (kept in memory; they close when everyone leaves) ----------
const study = new Map();
function studyPhase(r, now = Date.now()) {
  const cycle = (r.focus + r.rest) * 60000, t = (now - r.start) % cycle, focus = t < r.focus * 60000;
  return { phase: focus ? 'focus' : 'break', left: focus ? r.focus * 60000 - t : cycle - t, round: Math.floor((now - r.start) / cycle) + 1 };
}
function studyView(r, u) {
  const now = Date.now();
  for (const [id, m] of r.members) if (now - m.seen > 10 * 60000) r.members.delete(id);
  return { code: r.code, name: r.name, focus: r.focus, rest: r.rest, ...studyPhase(r, now), host: r.host === u.id,
    members: [...r.members.values()].map(m => ({ handle: m.handle, label: m.label, status: now - m.seen > 90000 ? 'away' : m.status, since: m.since, me: m.uid === u.id })),
    chat: r.chat.slice(-40) };
}
function studyRoom(code) {
  const r = study.get(String(code || '').toUpperCase());
  if (!r) fail(404, 'That study room has closed or the code is wrong.');
  return r;
}
setInterval(() => { const now = Date.now(); for (const [k, r] of study) { for (const [id, m] of r.members) if (now - m.seen > 10 * 60000) r.members.delete(id); if (!r.members.size && now - r.created > 60000) study.delete(k); } }, 60000).unref();
function studyJoin(r, u) {
  if (!r.members.has(u.id) && r.members.size >= 30) fail(409, 'This study room is full.');
  const m = r.members.get(u.id) || { uid: u.id, handle: u.handle, label: u.label, status: 'studying', since: Date.now() };
  m.seen = Date.now(); r.members.set(u.id, m);
}

// ---------- Pixel board ----------
const PX = 64, PALETTE = ['#ffffff', '#e4e4e7', '#a1a1aa', '#52525b', '#18181b', '#fecaca', '#ef4444', '#991b1b', '#fed7aa', '#f97316', '#fde047', '#a3e635', '#22c55e', '#166534',
  '#67e8f9', '#06b6d4', '#3b82f6', '#1e3a8a', '#c4b5fd', '#8b5cf6', '#f0abfc', '#ec4899', '#a16207', '#78350f'];
const PIXEL_WAIT = 20000;
const CH = '0123456789abcdefghijklmnopqrstuvwxyz';
let pixelVersion = 0, pixelLog = [], pixelCache = null;
async function pixelBoard() {
  if (!pixelCache) { const cells = Array(PX * PX).fill('0'); for (const r of await all('SELECT i,c FROM pixel_board')) cells[Number(r.i)] = CH[Number(r.c)] || '0'; pixelCache = cells; }
  return pixelCache;
}
async function pixelWait(u) { const w = await one('SELECT time FROM pixel_wait WHERE uid=?', u.id); return w ? Math.max(0, Number(w.time) + PIXEL_WAIT - Date.now()) : 0; }

// ---------- Caption contest ----------
const CAPTION_PRIZE = 100;
async function captionWeek(week) {
  let w = await one('SELECT week,image,credit,paid FROM caption_weeks WHERE week=?', week);
  if (w) return w;
  // A free picture each week: Wikimedia Commons' picture of the day for that Monday.
  const monday = new Date((week * 7 - 3) * DAY), ymd = monday.toISOString().slice(0, 10).split('-');
  try {
    const res = await fetch('https://api.wikimedia.org/feed/v1/wikipedia/en/featured/' + ymd.join('/'), { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'GoopCaptionContest/1.0' } });
    const j = await res.json(), img = j?.image;
    const src = img?.thumbnail?.source || img?.image?.source;
    if (src && /^https:\/\/upload\.wikimedia\.org\//.test(src)) {
      const credit = String(img?.artist?.text || img?.credit?.text || 'Wikimedia Commons').replace(/\s+/g, ' ').slice(0, 120) + ' · Wikimedia Commons';
      await run('INSERT OR IGNORE INTO caption_weeks(week,image,credit) VALUES(?,?,?)', week, src, credit);
      return one('SELECT week,image,credit,paid FROM caption_weeks WHERE week=?', week);
    }
  } catch {}
  return null;
}
async function payCaption(week) {
  const w = await one('SELECT paid FROM caption_weeks WHERE week=?', week);
  if (!w || Number(w.paid)) return;
  const top = await one('SELECT c.id,c.uid,count(v.uid) AS n FROM captions c LEFT JOIN caption_votes v ON v.caption=c.id WHERE c.week=? GROUP BY c.id ORDER BY n DESC, c.time ASC LIMIT 1', week);
  await run('UPDATE caption_weeks SET paid=1 WHERE week=? AND paid=0', week);
  if (top && Number(top.n) > 0) await addCoins(top.uid, CAPTION_PRIZE, 'Caption contest win');
}
async function caption(u) {
  const week = weekOf(today());
  await payCaption(week - 1).catch(() => {});
  const w = await captionWeek(week);
  const caps = await all(`SELECT c.id,c.text,c.uid,us.label,us.handle,(SELECT count(*) FROM caption_votes v WHERE v.caption=c.id) AS votes FROM captions c JOIN users us ON us.id=c.uid WHERE c.week=? ORDER BY votes DESC, c.time ASC`, week);
  const vote = await one('SELECT caption FROM caption_votes WHERE week=? AND uid=?', week, u.id);
  const last = await one(`SELECT c.text,us.label,(SELECT count(*) FROM caption_votes v WHERE v.caption=c.id) AS votes,cw.image FROM captions c JOIN users us ON us.id=c.uid JOIN caption_weeks cw ON cw.week=c.week
      WHERE c.week=? ORDER BY votes DESC, c.time ASC LIMIT 1`, week - 1);
  const ends = (week * 7 + 4) * DAY;
  return { week, image: w?.image || null, credit: w?.credit || '', ends, prize: CAPTION_PRIZE, myVote: vote?.caption || null,
    captions: caps.map(c => ({ id: c.id, text: c.text, label: c.label, handle: c.handle, votes: Number(c.votes), mine: c.uid === u.id })),
    lastWinner: last && Number(last.votes) ? { text: last.text, label: last.label, votes: Number(last.votes), image: last.image } : null };
}

// ---------- Friend suggestions: people who share clubs and games with you ----------
async function friendSuggestions(u) {
  const known = new Set([u.id, ...(await all('SELECT CASE WHEN a=? THEN b ELSE a END AS x FROM friends WHERE a=? OR b=?', u.id, u.id, u.id)).map(r => r.x),
    ...(await all('SELECT target AS x FROM blocks WHERE owner=? UNION SELECT owner AS x FROM blocks WHERE target=?', u.id, u.id)).map(r => r.x)]);
  const score = new Map(), why = new Map();
  const bump = (uid, n, reason) => { if (known.has(uid)) return; score.set(uid, (score.get(uid) || 0) + n); if (!why.has(uid)) why.set(uid, new Set()); if (why.get(uid).size < 3) why.get(uid).add(reason); };
  for (const r of await all('SELECT m2.uid,c.name FROM club_members m1 JOIN club_members m2 ON m2.club=m1.club JOIN clubs c ON c.id=m1.club WHERE m1.uid=? AND m2.uid<>? LIMIT 400', u.id, u.id)) bump(r.uid, 3, 'Both in ' + r.name);
  const mine = await one('SELECT recent_games,fav_games FROM profile_style WHERE uid=?', u.id);
  const names = g => (Array.isArray(g) ? g : []).map(x => String(x?.name || x || '').toLowerCase()).filter(Boolean);
  let myGames = []; try { myGames = [...names(JSON.parse(mine?.recent_games || '[]')), ...names(JSON.parse(mine?.fav_games || '[]'))]; } catch {}
  const mySet = new Set(myGames);
  if (mySet.size) for (const r of await all("SELECT uid,recent_games,fav_games FROM profile_style WHERE uid<>? AND (recent_games IS NOT NULL OR fav_games IS NOT NULL) LIMIT 2000", u.id)) {
    let theirs = []; try { theirs = [...names(JSON.parse(r.recent_games || '[]')), ...names(JSON.parse(r.fav_games || '[]'))]; } catch {}
    const shared = [...new Set(theirs)].filter(g => mySet.has(g));
    if (shared.length) bump(r.uid, shared.length, 'Also plays ' + shared.slice(0, 2).join(', '));
  }
  const top = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const people = [];
  for (const [uid] of top) { const p = await one('SELECT handle,label FROM users WHERE id=?', uid); if (p?.handle) people.push({ handle: p.handle, label: p.label, reasons: [...why.get(uid)] }); }
  return { people };
}

// ---------- Movie ratings with friends ----------
async function movieRatings(u, d) {
  const mid = String(d.kind === 'tv' ? 'tv' : 'movie') + ':' + str(String(d.id ?? ''), 40);
  const r = await one('SELECT avg(stars) AS a,count(*) AS n FROM movie_ratings WHERE mid=?', mid);
  const mine = await one('SELECT stars FROM movie_ratings WHERE mid=? AND uid=?', mid, u.id);
  const friends = await all(`SELECT us.label,us.handle,m.stars FROM movie_ratings m JOIN users us ON us.id=m.uid
      WHERE m.mid=? AND m.uid IN (SELECT CASE WHEN a=? THEN b ELSE a END FROM friends WHERE (a=? OR b=?) AND status='friends') ORDER BY m.time DESC LIMIT 20`, mid, u.id, u.id, u.id);
  return { avg: r.n ? Math.round(Number(r.a) * 10) / 10 : null, n: Number(r.n), mine: mine ? Number(mine.stars) : 0, friends: friends.map(f => ({ label: f.label, handle: f.handle, stars: Number(f.stars) })) };
}

// ---------- Requests ----------
export async function plus5Get(action, u) {
  if (!/^(difficulty-all|study\/[A-Z0-9]{5}|pixels(\/\d+)?|friend-suggestions)$/.test(action)) return undefined;
  if (action === 'difficulty-all') return difficultyAll();
  if (action.startsWith('study/')) { const r = studyRoom(action.slice(6)); if (r.members.has(u.id)) r.members.get(u.id).seen = Date.now(); return studyView(r, u); }
  if (action === 'pixels' || action.startsWith('pixels/')) {
    const since = action.includes('/') ? Number(action.slice(7)) : -1, board = await pixelBoard(), wait = await pixelWait(u);
    if (since >= 0 && since <= pixelVersion && pixelVersion - since <= pixelLog.length) return { version: pixelVersion, changes: pixelLog.slice(pixelLog.length - (pixelVersion - since)), wait };
    return { size: PX, palette: PALETTE, data: board.join(''), version: pixelVersion, wait, cooldown: PIXEL_WAIT };
  }
  if (action === 'friend-suggestions') return friendSuggestions(u);
}
const POSTS = new Set(['song-today', 'caption', 'cloud-list', 'cloud-load', 'cloud-save', 'cloud-delete', 'game-tips', 'tip-add', 'tip-vote', 'tip-delete', 'difficulty-vote', 'game-report-confirm', 'showcase-plus',
  'song-nominate', 'song-rate', 'study-create', 'study-join', 'study-leave', 'study-say', 'study-status', 'pixel', 'caption-add', 'caption-vote', 'caption-image', 'movie-rate', 'movie-ratings']);
export async function plus5Post(action, u, d) {
  if (!POSTS.has(action)) return undefined;
  switch (action) {
    case 'song-today': return songToday(u);
    case 'caption': return caption(u);
    case 'cloud-list': return { slots: (await all('SELECT slot,kind,size,time FROM cloud_saves WHERE uid=? AND game=? ORDER BY slot', u.id, gameKey(d.game))).map(r => ({ slot: Number(r.slot), kind: r.kind, size: Number(r.size), time: Number(r.time) })),
      used: Number((await one('SELECT COALESCE(sum(size),0) AS n FROM cloud_saves WHERE uid=?', u.id)).n), max: USER_MAX };
    case 'cloud-load': { const r = await one('SELECT kind,data,time FROM cloud_saves WHERE uid=? AND game=? AND slot=?', u.id, gameKey(d.game), Number(d.slot) || 0); if (!r) fail(404, 'No cloud save in that slot.'); return { kind: r.kind, data: r.data, time: Number(r.time) }; }
    case 'cloud-save': return cloudSave(u, d);
    case 'cloud-delete': await run('DELETE FROM cloud_saves WHERE uid=? AND game=? AND slot=?', u.id, gameKey(d.game), Number(d.slot) || 0); return { ok: true };
    case 'game-tips': return tipsFor(u, d);
    case 'tip-add': return tipAdd(u, d);
    case 'tip-vote': {
      const id = str(d.id, 20), v = Math.sign(Number(d.v) || 0);
      const t = await one('SELECT uid FROM game_tips WHERE id=?', id); if (!t) fail(404, 'Tip not found.');
      if (t.uid === u.id) fail(400, 'You cannot vote on your own tip.');
      if (!v) await run('DELETE FROM tip_votes WHERE tip=? AND uid=?', id, u.id);
      else await run('INSERT INTO tip_votes(tip,uid,v) VALUES(?,?,?) ON CONFLICT(tip,uid) DO UPDATE SET v=excluded.v', id, u.id, v);
      return { ok: true };
    }
    case 'tip-delete': {
      const id = str(d.id, 20), t = await one('SELECT uid FROM game_tips WHERE id=?', id); if (!t) fail(404, 'Tip not found.');
      if (t.uid !== u.id && !staffCan(u, 'deleteAny')) fail(403, 'You can only delete your own tips.');
      await run('DELETE FROM game_tips WHERE id=?', id); await run('DELETE FROM tip_votes WHERE tip=?', id); return { ok: true };
    }
    case 'difficulty-vote': {
      rate('difficulty:' + u.id, 60, HOUR);
      const game = gameKey(d.game), v = Number(d.v);
      if (!Number.isInteger(v) || v < 1 || v > 5) fail(400, 'Pick 1 (easy) to 5 (very hard).');
      await run('INSERT INTO game_difficulty(game,uid,v) VALUES(?,?,?) ON CONFLICT(game,uid) DO UPDATE SET v=excluded.v', game, u.id, v);
      diffCache = null; const r = await one('SELECT avg(v) AS a,count(*) AS n FROM game_difficulty WHERE game=?', game);
      return { avg: Math.round(Number(r.a) * 10) / 10, n: Number(r.n) };
    }
    case 'game-report-confirm': {
      if (!u.admin) fail(403, 'Admin access is required.');
      const rep = await one('SELECT source,title FROM game_reports WHERE id=?', str(d.id, 64)); if (!rep) fail(404, 'Report not found.');
      const who = await all('SELECT uid FROM game_reports WHERE source=? AND title=?', rep.source, rep.title);
      for (const w of who) await addCoins(w.uid, 25, 'Reported a broken game: ' + String(rep.title).slice(0, 40));
      await run('DELETE FROM game_reports WHERE source=? AND title=?', rep.source, rep.title);
      return { paid: who.length };
    }
    case 'showcase-plus': return showcasePlus(u, d);
    case 'song-nominate': {
      rate('song-nom:' + u.id, 10, HOUR);
      const title = clean(String(d.title || '').slice(0, 100), 'message', 100), artist = clean(String(d.artist || 'Unknown artist').slice(0, 80), 'message', 80);
      const video = typeof d.videoId === 'string' && /^[\w-]{11}$/.test(d.videoId) ? d.videoId : null;
      await run('DELETE FROM song_noms WHERE uid=? AND day=?', u.id, today());
      await run('INSERT INTO song_noms(id,title,artist,video,uid,day) VALUES(?,?,?,?,?,?)', randomUUID().slice(0, 12), title, artist, video, u.id, today());
      return { ok: true };
    }
    case 'song-rate': {
      const stars = Number(d.stars); if (!Number.isInteger(stars) || stars < 1 || stars > 5) fail(400, 'Pick 1 to 5 stars.');
      if (!await one('SELECT 1 FROM song_days WHERE day=?', today())) fail(409, 'There is no song of the day yet.');
      await run('INSERT INTO song_ratings(day,uid,stars) VALUES(?,?,?) ON CONFLICT(day,uid) DO UPDATE SET stars=excluded.stars', today(), u.id, stars);
      return { ok: true };
    }
    case 'study-create': {
      rate('study-create:' + u.id, 10, HOUR);
      if (study.size >= 200) fail(503, 'Too many study rooms right now.');
      const name = d.name ? clean(String(d.name).slice(0, 40), 'channel name', 40) : u.label + '’s study room';
      const focus = Math.max(5, Math.min(90, Math.round(Number(d.focus) || 25))), rest = Math.max(1, Math.min(30, Math.round(Number(d.rest) || 5)));
      let code; do code = randomBytes(4).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 5); while (!code || code.length < 5 || study.has(code));
      const r = { code, name, focus, rest, start: Date.now(), created: Date.now(), host: u.id, members: new Map(), chat: [] };
      study.set(code, r); studyJoin(r, u); return studyView(r, u);
    }
    case 'study-join': { const r = studyRoom(d.code); studyJoin(r, u); return studyView(r, u); }
    case 'study-leave': { const r = study.get(String(d.code || '').toUpperCase()); if (r) r.members.delete(u.id); return { ok: true }; }
    case 'study-status': { const r = studyRoom(d.code); studyJoin(r, u); r.members.get(u.id).status = ['studying', 'break', 'done'].includes(d.status) ? d.status : 'studying'; return studyView(r, u); }
    case 'study-say': {
      const r = studyRoom(d.code); if (!r.members.has(u.id)) fail(403, 'Join the room first.');
      rate('study-say:' + u.id, 20, 60000);
      if (u.muted > Date.now()) fail(403, 'You cannot post while muted.');
      if (studyPhase(r).phase === 'focus') fail(409, 'Shh, it is focus time. Chat opens on the break.');
      r.chat.push({ label: u.label, text: clean(d.text, 'message', 200), time: Date.now() }); if (r.chat.length > 80) r.chat.shift();
      r.members.get(u.id).seen = Date.now(); return studyView(r, u);
    }
    case 'pixel': {
      const x = Number(d.x), y = Number(d.y), c = Number(d.c);
      if (![x, y].every(v => Number.isInteger(v) && v >= 0 && v < PX) || !Number.isInteger(c) || c < 0 || c >= PALETTE.length) fail(400, 'Pick a square and a colour.');
      if (u.muted > Date.now()) fail(403, 'You cannot draw while muted.');
      const wait = await pixelWait(u); if (wait > 0) fail(429, 'Wait ' + Math.ceil(wait / 1000) + ' more seconds.');
      const i = y * PX + x, board = await pixelBoard();
      await run('INSERT INTO pixel_board(i,c,uid,time) VALUES(?,?,?,?) ON CONFLICT(i) DO UPDATE SET c=excluded.c,uid=excluded.uid,time=excluded.time', i, c, u.id, Date.now());
      await run('INSERT INTO pixel_wait(uid,time) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET time=excluded.time', u.id, Date.now());
      board[i] = CH[c]; pixelVersion++; pixelLog.push([i, c]); if (pixelLog.length > 2000) pixelLog = pixelLog.slice(-1000);
      return { wait: PIXEL_WAIT, version: pixelVersion };
    }
    case 'caption-add': {
      rate('caption:' + u.id, 10, HOUR);
      if (u.muted > Date.now()) fail(403, 'You cannot post while muted.');
      const week = weekOf(today()); if (!await one('SELECT 1 FROM caption_weeks WHERE week=?', week)) fail(409, 'There is no picture this week yet.');
      const text = clean(d.text, 'message', 140);
      await run('INSERT INTO captions(id,week,uid,text,time) VALUES(?,?,?,?,?) ON CONFLICT(week,uid) DO UPDATE SET text=excluded.text', randomUUID().slice(0, 12), week, u.id, text, Date.now());
      return { ok: true };
    }
    case 'caption-vote': {
      const week = weekOf(today()), id = str(d.id, 20), c = await one('SELECT uid FROM captions WHERE id=? AND week=?', id, week);
      if (!c) fail(404, 'Caption not found.'); if (c.uid === u.id) fail(400, 'Vote for someone else’s caption.');
      await run('INSERT INTO caption_votes(week,uid,caption) VALUES(?,?,?) ON CONFLICT(week,uid) DO UPDATE SET caption=excluded.caption', week, u.id, id);
      return { ok: true };
    }
    case 'caption-image': {
      if (!staffCan(u, 'manage') && !u.admin) fail(403, 'Only staff can change the picture.');
      const image = typeof d.image === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(d.image) && d.image.length < 500000 ? d.image : fail(400, 'Send a PNG, JPEG, WebP or GIF under 360 KB.');
      const week = weekOf(today());
      await run('INSERT INTO caption_weeks(week,image,credit) VALUES(?,?,?) ON CONFLICT(week) DO UPDATE SET image=excluded.image,credit=excluded.credit', week, image, 'Picked by staff');
      return { ok: true };
    }
    case 'movie-rate': {
      rate('movie-rate:' + u.id, 60, HOUR);
      const mid = String(d.kind === 'tv' ? 'tv' : 'movie') + ':' + str(String(d.id ?? ''), 40), stars = Number(d.stars);
      if (!Number.isInteger(stars) || stars < 0 || stars > 5) fail(400, 'Pick 1 to 5 stars.');
      if (!stars) { await run('DELETE FROM movie_ratings WHERE uid=? AND mid=?', u.id, mid); return { ok: true }; }
      await run('INSERT INTO movie_ratings(uid,mid,title,stars,time) VALUES(?,?,?,?,?) ON CONFLICT(uid,mid) DO UPDATE SET stars=excluded.stars,title=excluded.title,time=excluded.time',
        u.id, mid, String(d.title || '').slice(0, 120), stars, Date.now());
      return { ok: true };
    }
    case 'movie-ratings': return movieRatings(u, d);
  }
}
