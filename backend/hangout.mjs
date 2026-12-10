// Community extras for signed-in chat members:
//   question of the day, coin gifts and tips, profile showcases, temporary voice rooms,
//   the December advent calendar, the holiday coin hunt, and staff notes about members.
//
//   GET  qotd                         -> {day, question, mine, answers:[{label,handle,text,time}], count}
//   POST qotd           {text}        -> {ok}           one answer a day (can be changed)
//   POST gift           {to, coins, message?, note?} -> {coins}   send coins to a member, or tip a message
//   GET  gifts                        -> {received:[...], sent:[...]}
//   POST showcase       {team, song}  -> {ok}           favourite team and a song on your profile
//   POST voice-rooms    {name}        -> {id}           a temporary voice room, removed once empty
//   GET  advent                       -> {active, today, opened:[days], rewards}
//   POST advent         {day}         -> {coins, item?}
//   POST coin-hunt                    -> {coins, left}   found a hidden holiday coin
//   GET  mod-notes/<uid>              -> {notes}         staff only
//   POST mod-note       {target,text} -> {ok}            staff only
//   POST mod-note-delete {id}         -> {ok}            staff only
import { randomUUID } from 'node:crypto';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, logCoins } from './economy.mjs';
import { voiceCount } from './chat-voice.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);

// ---------- Question of the day ----------
export const QUESTIONS = [
  'What game could you play forever without getting bored?', 'If you could live in any video game world, which one would it be?',
  'What is the best movie you watched this year?', 'Pineapple on pizza: yes or no?', 'What song is stuck in your head right now?',
  'What is a game everyone loves that you just do not get?', 'What would you do with a free day and no homework?',
  'Which superpower would you pick, and why?', 'What is your go-to snack while gaming?', 'What is the hardest game you have ever beaten?',
  'Cats or dogs?', 'What is a show you would recommend to anyone?', 'If you could add one feature to Goop, what would it be?',
  'What was your first video game?', 'Summer or winter?', 'What is your favourite sports team?', 'What is the best game soundtrack ever?',
  'Morning person or night owl?', 'What is a skill you want to learn this year?', 'What is the funniest thing that happened to you this week?',
  'Which fictional character would be your best friend?', 'What is your favourite manga or comic?', 'Which board game is the best?',
  'What would your dream house have in it?', 'What is the best way to spend a snow day?', 'Which game deserves a sequel?',
  'What is a food you could eat every day?', 'If you could visit any country, where would you go?', 'What app do you use the most?',
  'What is the most overrated movie?', 'What is your favourite holiday?', 'What would you name a pet dragon?', 'What is the best Minecraft block?',
  'Which song always puts you in a good mood?', 'What is your favourite school subject?', 'Would you rather explore space or the deep ocean?',
  'What is the best game to play with friends?', 'Which villain is actually right?', 'What is your hot take of the day?',
  'What is something small that made you happy today?', 'If you made a game, what would it be about?', 'What is the best cereal?',
  'Which decade had the best music?', 'What is your favourite word?', 'What is a game you are proud of being good at?',
  'Tell us about your favourite teacher (no names).', 'What is your comfort movie?', 'Which emoji do you use the most?',
  'What is the best thing about weekends?', 'If you could master one instrument, which would it be?', 'What is your favourite season to play games in?',
  'What is the best pizza topping?', 'Which game character has the best design?', 'What would you do if you won a million Goop coins?',
  'What is your dream job?', 'What is your favourite thing about the Goop community?', 'Which game has the best story?', 'What is your biggest gaming rage moment?',
  'What is the coolest animal?', 'What is a movie that made you cry?',
];
export const questionFor = d => QUESTIONS[(d * 7 + 3) % QUESTIONS.length];
async function qotd(u) {
  const d = today();
  const rows = await all(`SELECT q.uid,q.text,q.time,u.label,u.handle FROM qotd q JOIN users u ON u.id=q.uid
    WHERE q.day=? AND q.uid NOT IN (SELECT target FROM blocks WHERE owner=?) ORDER BY q.time DESC LIMIT 60`, d, u?.id || '');
  const mine = u ? rows.find(r => r.uid === u.id) || await one('SELECT text FROM qotd WHERE day=? AND uid=?', d, u.id) : null;
  const count = Number((await one('SELECT count(*) AS n FROM qotd WHERE day=?', d)).n);
  return { day: d, question: questionFor(d), mine: mine ? mine.text : null, count, answers: rows.map(r => ({ label: r.label, handle: r.handle, text: r.text, time: Number(r.time) })) };
}
export async function hangoutPublic() {
  const d = today();
  const sample = await all('SELECT q.text,u.label FROM qotd q JOIN users u ON u.id=q.uid WHERE q.day=? ORDER BY q.time DESC LIMIT 3', d);
  const bl = await one("SELECT value FROM site_settings WHERE key='backup-links'");
  return { backupLinks: bl ? JSON.parse(bl.value) : [], qotd: { question: questionFor(d), count: Number((await one('SELECT count(*) AS n FROM qotd WHERE day=?', d)).n), sample } };
}

// ---------- Coin gifts and tips ----------
const GIFT_DAILY = 1000;
async function gift(u, d) {
  rate('gift:' + u.id, 20, 600000);
  if (u.muted > Date.now()) fail(403, 'You cannot send coins while muted.');
  const coins = Number(d.coins);
  if (!Number.isInteger(coins) || coins < 1 || coins > 500) fail(400, 'Send between 1 and 500 coins.');
  let to = null, message = null;
  if (typeof d.message === 'string' && d.message) {
    const m = await one('SELECT id,uid,room FROM msgs WHERE id=?', d.message.slice(0, 80));
    if (!m) fail(404, 'That message is gone.');
    to = m.uid; message = m.id;
  } else if (typeof d.to === 'string') {
    to = (await one('SELECT id FROM users WHERE id=? OR handle=?', d.to.slice(0, 80), d.to.slice(0, 80).replace(/^@/, '').toLowerCase()))?.id;
  }
  if (!to) fail(404, 'No account has that name.');
  if (to === u.id) fail(400, 'You cannot send coins to yourself.');
  if (await one('SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)', u.id, to, to, u.id)) fail(403, 'You cannot send coins to this account.');
  const sentToday = Number((await one('SELECT sum(coins) AS n FROM gifts WHERE sender=? AND time>?', u.id, today() * DAY))?.n || 0);
  if (sentToday + coins > GIFT_DAILY) fail(400, 'You can send up to ' + GIFT_DAILY + ' coins a day. ' + Math.max(0, GIFT_DAILY - sentToday) + ' left today.');
  const w = Number((await one('SELECT coins FROM wallets WHERE uid=?', u.id))?.coins || 0);
  if (w < coins) fail(400, 'You only have ' + w + ' coins.');
  const note = d.note ? clean(String(d.note).slice(0, 120), 'message', 120) : '';
  await run('UPDATE wallets SET coins=coins-? WHERE uid=?', coins, u.id);
  await logCoins(u.id, -coins, 'Sent coins');
  await add(to, coins, 'Coins from a member');
  await run('INSERT INTO gifts(id,sender,recipient,coins,message,note,time) VALUES(?,?,?,?,?,?,?)', randomUUID(), u.id, to, coins, message, note, Date.now());
  await run('DELETE FROM gifts WHERE time<?', Date.now() - 60 * DAY);
  return { coins: w - coins };
}
async function gifts(u) {
  const q = (col, other) => all(`SELECT g.coins,g.note,g.time,g.message,x.label,x.handle FROM gifts g JOIN users x ON x.id=g.${other} WHERE g.${col}=? ORDER BY g.time DESC LIMIT 20`, u.id);
  return { received: await q('recipient', 'sender'), sent: await q('sender', 'recipient') };
}
// Tips on each message, shown next to it.
export async function tipsFor(ids) {
  if (!ids.length) return {};
  const rows = await all(`SELECT message,sum(coins) AS n FROM gifts WHERE message IN (${ids.map(() => '?').join(',')}) GROUP BY message`, ...ids);
  return Object.fromEntries(rows.map(r => [r.message, Number(r.n)]));
}

// ---------- Profile showcase ----------
async function showcase(u, d) {
  const team = d.team ? clean(String(d.team).slice(0, 40), 'name', 40) : '';
  const song = d.song && typeof d.song === 'object' ? { title: clean(String(d.song.title || '').slice(0, 80), 'message', 80), artist: d.song.artist ? clean(String(d.song.artist).slice(0, 60), 'name', 60) : '' } : null;
  if (song && !song.title) fail(400, 'Type the song name.');
  await run('INSERT INTO showcases(uid,data) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET data=excluded.data', u.id, JSON.stringify({ team, song }));
  return { ok: true };
}
export async function showcaseOf(uid) {
  const r = await one('SELECT data FROM showcases WHERE uid=?', uid);
  try { return r ? JSON.parse(r.data) : null; } catch { return null; }
}

// ---------- Temporary voice rooms ----------
async function voiceRoom(u, d) {
  rate('voice-room:' + u.id, 5, 3600000);
  if (u.muted > Date.now()) fail(403, 'You cannot make rooms while muted.');
  const name = clean(d.name, 'channel name', 28);
  if (await one('SELECT 1 FROM temp_rooms WHERE owner=?', u.id)) fail(409, 'You already have a voice room open. It closes by itself once everyone leaves.');
  if (Number((await one('SELECT count(*) AS n FROM temp_rooms')).n) >= 10) fail(409, 'There are already 10 voice rooms. Join one of those.');
  const id = 'tmp-' + randomUUID().slice(0, 12);
  if (!await run('INSERT OR IGNORE INTO rooms VALUES(?,?,?)', id, name, 'voice')) fail(409, 'A channel already has that name.');
  await run('INSERT INTO temp_rooms(room,owner,created,busy) VALUES(?,?,?,?)', id, u.id, Date.now(), Date.now());
  return { id, name };
}
// Removes temporary rooms that have been empty for 5 minutes.
async function sweepRooms() {
  const rows = await all('SELECT room,busy FROM temp_rooms');
  if (!rows.length) return;
  const tables = (await all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('rooms','temp_rooms')")).map(r => r.name);
  const withRoom = [];
  for (const t of tables) if ((await all(`PRAGMA table_info(${t})`)).some(c => c.name === 'room')) withRoom.push(t);
  for (const r of rows) {
    if (voiceCount(r.room) > 0) { await run('UPDATE temp_rooms SET busy=? WHERE room=?', Date.now(), r.room); continue; }
    if (Date.now() - Number(r.busy) < (Number(process.env.GOOP_TEMP_ROOM_IDLE) || 5 * 60000)) continue;
    for (const t of withRoom) await run(`DELETE FROM ${t} WHERE room=?`, r.room);
    await run('DELETE FROM temp_rooms WHERE room=?', r.room);
    await run('DELETE FROM rooms WHERE id=?', r.room);
  }
}
setInterval(() => { withStore(true, sweepRooms).catch(e => console.error('Voice rooms:', e.message)); }, Number(process.env.GOOP_TEMP_ROOM_SWEEP) || 60000).unref();
export const sweepNow = () => withStore(true, sweepRooms);

// ---------- December: advent calendar and the holiday coin hunt ----------
const decDay = () => { const n = new Date(Date.now() + Number(process.env.GOOP_CLOCK_SKEW || 0)); return n.getUTCMonth() === 11 ? n.getUTCDate() : 0; };
const adventCoins = day => day === 25 ? 100 : 10 + day * 2;
const ADVENT_ITEMS = { 12: 'color-holly', 24: 'frame-candy' };
async function advent(u, d) {
  const day = decDay(), year = new Date().getUTCFullYear();
  if (d === undefined) {
    const opened = (await all('SELECT day FROM advent WHERE uid=? AND year=?', u.id, year)).map(r => Number(r.day));
    return { active: day > 0 && day <= 25, today: day, opened, rewards: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [i + 1, { coins: adventCoins(i + 1), item: ADVENT_ITEMS[i + 1] || null }])) };
  }
  const want = Number(d.day);
  if (!day || day > 25) fail(409, 'The advent calendar is open from December 1 to 25.');
  if (want !== day) fail(400, want > day ? 'No peeking! That door opens on December ' + want + '.' : 'That door has closed. Open today’s door.');
  if (!await run('INSERT OR IGNORE INTO advent(uid,year,day) VALUES(?,?,?)', u.id, year, day)) fail(409, 'You already opened today’s door.');
  await add(u.id, adventCoins(day), 'Advent calendar');
  const item = ADVENT_ITEMS[day] || null;
  if (item) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, item, Date.now());
  return { coins: adventCoins(day), item };
}
const HUNT = { coins: 5, cap: 5 };
async function coinHunt(u) {
  if (!decDay()) fail(409, 'The coin hunt is only in December.');
  rate('hunt:' + u.id, 10, 600000);
  const used = Number((await one("SELECT n FROM earn_log WHERE uid=? AND day=? AND kind='hunt'", u.id, today()))?.n || 0);
  if (used >= HUNT.cap) return { coins: 0, left: 0 };
  await run("INSERT INTO earn_log(uid,day,kind,n) VALUES(?,?,'hunt',1) ON CONFLICT(uid,day,kind) DO UPDATE SET n=n+1", u.id, today());
  await add(u.id, HUNT.coins, 'Seasonal hunt');
  return { coins: HUNT.coins, left: HUNT.cap - used - 1 };
}

// ---------- Staff notes about members ----------
const staffOnly = u => { if (!permissions(u.staff || 0).timeout) fail(403, 'Your staff rank cannot do that.'); };
async function modNotes(u, target) {
  staffOnly(u);
  const user = await one('SELECT id,muted FROM users WHERE id=? OR handle=?', target, target);
  if (!user) fail(404, 'No account has that name.');
  const notes = await all('SELECT n.id,n.text,n.time,a.handle AS author FROM mod_notes n LEFT JOIN users a ON a.id=n.author WHERE n.target=? ORDER BY n.time DESC LIMIT 50', user.id);
  const reports = Number((await one('SELECT count(*) AS n FROM reports WHERE target=?', user.id)).n);
  return { notes: notes.map(n => ({ ...n, time: Number(n.time) })), mutedUntil: Number(user.muted) > Date.now() ? Number(user.muted) : null, reports };
}
// Auto-timeout: when 3 different people report the same member within an hour, they're timed out for 15 minutes
// until a moderator looks. Staff are never auto-muted.
export async function autoMute(target, logMod, isStaff) {
  const n = Number((await one('SELECT count(DISTINCT by_user) AS n FROM reports WHERE target=? AND time>?', target, Date.now() - 3600000)).n);
  if (n < 3) return false;
  const user = await one('SELECT id,muted FROM users WHERE id=?', target);
  if (!user || isStaff(target) || Number(user.muted) > Date.now()) return false;
  await run('UPDATE users SET muted=? WHERE id=?', Date.now() + 15 * 60000, target);
  await logMod({ id: null }, 'auto-timeout', target, n + ' reports in an hour: 15 minutes');
  return true;
}

// ---------- Shared playlists: a code anyone can open to copy the playlist ----------
const songField = v => typeof v === 'string' ? v.slice(0, 300) : typeof v === 'number' && Number.isFinite(v) ? v : undefined;
async function sharePlaylist(u, d) {
  rate('playlist-share:' + u.id, 10, 3600000);
  const name = clean(d.name, 'name', 40);
  if (!Array.isArray(d.songs) || !d.songs.length || d.songs.length > 200) fail(400, 'A playlist needs 1 to 200 songs.');
  const songs = d.songs.map(x => { if (!x || typeof x !== 'object') return null; const o = {}; for (const [k, v] of Object.entries(x).slice(0, 12)) { const f = songField(v); if (f !== undefined && /^[a-zA-Z]{1,20}$/.test(k)) o[k] = f; } return o; }).filter(Boolean);
  const data = JSON.stringify(songs); if (data.length > 80000) fail(413, 'That playlist is too big to share.');
  const code = randomUUID().replace(/-/g, '').slice(0, 8);
  await run('INSERT INTO shared_playlists(code,owner,name,songs,time) VALUES(?,?,?,?,?)', code, u.id, name, data, Date.now());
  await run('DELETE FROM shared_playlists WHERE time<?', Date.now() - 180 * DAY);
  return { code };
}
export async function sharedPlaylist(code) {
  if (!/^[a-f0-9]{8}$/.test(code)) fail(404, 'No playlist has that code.');
  return withStore(false, async () => {
    const r = await one('SELECT p.name,p.songs,p.time,u.label FROM shared_playlists p LEFT JOIN users u ON u.id=p.owner WHERE p.code=?', code);
    if (!r) fail(404, 'No playlist has that code.');
    return { name: r.name, by: r.label || 'Someone', time: Number(r.time), songs: JSON.parse(r.songs) };
  });
}

// ---------- Suggestions for Goop, from anyone; staff read them in the dashboard ----------
export async function suggest(body, ip) {
  rate('suggest:' + ip, 5, 3600000);
  const text = clean(body.text, 'message', 500);
  const from = body.name ? clean(String(body.name).slice(0, 24), 'name', 24) : '';
  await withStore(true, async () => {
    if (Number((await one("SELECT count(*) AS n FROM suggestions WHERE status='open'")).n) >= 500) fail(429, 'There are lots of suggestions waiting already. Try again later.');
    await run("INSERT INTO suggestions(id,text,name,time,status) VALUES(?,?,?,?,'open')", randomUUID().slice(0, 12), text, from, Date.now());
  });
  return { ok: true };
}

export async function hangoutGet(action, u) {
  if (action === 'suggestions') { if (!permissions(u.staff || 0).reports) fail(403, 'Your staff rank cannot do that.'); return { suggestions: await all("SELECT id,text,name,time,status FROM suggestions ORDER BY status='open' DESC, time DESC LIMIT 100") }; }
  if (action === 'qotd') return qotd(u);
  if (action === 'gifts') return gifts(u);
  if (action === 'advent') return advent(u);
  if (/^mod-notes\/[\w:@-]{1,80}$/.test(action)) return modNotes(u, action.slice(10).replace(/^@/, ''));
  return undefined;
}
export async function hangoutPost(action, u, d) {
  if (action === 'qotd') {
    rate('qotd:' + u.id, 10, 600000);
    if (u.muted > Date.now()) fail(403, 'You cannot answer while muted.');
    const text = clean(d.text, 'message', 200);
    await run('INSERT INTO qotd(day,uid,text,time) VALUES(?,?,?,?) ON CONFLICT(day,uid) DO UPDATE SET text=excluded.text', today(), u.id, text, Date.now());
    await run('DELETE FROM qotd WHERE day<?', today() - 14);
    return { ok: true };
  }
  if (action === 'gift') return gift(u, d);
  if (action === 'showcase') return showcase(u, d);
  if (action === 'voice-rooms') return voiceRoom(u, d);
  if (action === 'advent') return advent(u, d);
  if (action === 'coin-hunt') return coinHunt(u);
  if (action === 'mod-note') {
    staffOnly(u);
    const target = (await one('SELECT id FROM users WHERE id=? OR handle=?', String(d.target || ''), String(d.target || '')))?.id;
    if (!target) fail(404, 'No account has that name.');
    const text = String(d.text || '').trim().slice(0, 500); if (!text) fail(400, 'Write the note first.');
    await run('INSERT INTO mod_notes(id,target,author,text,time) VALUES(?,?,?,?,?)', randomUUID(), target, u.id, text, Date.now());
    return { ok: true };
  }
  if (action === 'playlist-share') return sharePlaylist(u, d);
  if (action === 'suggestion') {
    if (!permissions(u.staff || 0).reports) fail(403, 'Your staff rank cannot do that.');
    const id = String(d.id || '').slice(0, 20);
    if (d.status === 'remove') await run('DELETE FROM suggestions WHERE id=?', id); else await run('UPDATE suggestions SET status=? WHERE id=?', d.status === 'done' ? 'done' : 'open', id);
    return { ok: true };
  }
  if (action === 'backup-links') {
    if (!permissions(u.staff || 0).manage) fail(403, 'Your staff rank cannot do that.');
    const links = (Array.isArray(d.links) ? d.links : []).slice(0, 20).map(l => { try { const x = new URL(String(l.url || l)); if (x.protocol !== 'https:' || x.username || x.password) throw 0; return { url: x.href.slice(0, 200), name: l.name ? clean(String(l.name).slice(0, 40), 'name', 40) : x.hostname }; } catch { fail(400, 'Every backup link must start with https://'); } });
    await run("INSERT INTO site_settings(key,value) VALUES('backup-links',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(links));
    return { links };
  }
  if (action === 'mod-note-delete') { staffOnly(u); await run('DELETE FROM mod_notes WHERE id=?', String(d.id || '')); return { ok: true }; }
  return undefined;
}
