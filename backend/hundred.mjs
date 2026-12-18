// Goop at 100 members: founding badges, the celebration gift, double coins, invite rewards, community goals,
// club wars, free seasons, the level maker, Goop Plaza, the live game show, game tags, synced lists,
// suggestion voting (also posted to Discord), Discord account linking with role sync, and small extras.
//
//   GET  hundred                              -> {members, number, founder, claimed, double, goal, season}
//   POST hundred-claim                        -> {coins, items}        once per account
//   POST double-coins     {hours|off}         -> {until}              staff (manage)
//   GET  invites                              -> {code, invited:[...], invitedBy, reward, days}
//   POST invite-claim     {code}              -> {inviter}            within 7 days of joining
//   GET  goal / POST goal-claim / POST goal-set {target, reward} (staff)
//   GET  club-wars                            -> {week, endsAt, clubs:[{id,name,score,members}], last}
//   GET  season / POST season-claim {tier}
//   GET  maker-levels / GET maker-level/<id> / POST maker-save {id?, name, tiles} / maker-like {id} / maker-play {id} / maker-delete {id}
//   POST plaza            {x, y, say?, leave?} -> {people:[...], me}
//   GET  show / POST show-start {count} (staff) / show-answer {choice} / show-end (staff)
//   POST game-tag         {game, tag, on}     (GET public-game-tags is public, in chat.mjs)
//   GET  activity-calendar                    -> {days:[day numbers], today, streak}
//   GET  sync/<key> / POST sync {key, value}  -> watchlist, bookmarks
//   GET  suggestion-board / POST suggestion-vote {id, v} / POST suggestion-share {id} (staff)
//   GET  discord-link / POST discord-link-code / POST discord-unlink
import { randomUUID, randomBytes } from 'node:crypto';
import { one, all, run, withStore, trimMessages } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';
import { add, ITEMS } from './economy.mjs';
import { TRIVIA } from './duel-content.mjs';

const DAY = 86400000, HOUR = 3600000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);
const weekStart = week => week * 7 - 3;
const shortId = () => randomUUID().replace(/-/g, '').slice(0, 12);
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const num = r => Number(r?.n || 0);
async function setting(key, fallback) { const r = await one('SELECT value FROM site_settings WHERE key=?', key); try { return r ? JSON.parse(r.value) : fallback; } catch { return fallback; } }
async function saveSetting(key, value) { await run('INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value)); }
async function once(uid, key) { return !!(await run('INSERT OR IGNORE INTO one_time(uid,key,time) VALUES(?,?,?)', uid, key, Date.now())); }
const done = async (uid, key) => !!(await one('SELECT 1 FROM one_time WHERE uid=? AND key=?', uid, key));
const needStaff = (u, perm = 'manage') => { if (!permissions(u.staff || 0)[perm]) fail(403, 'Your staff rank cannot do that.'); };
const level = xp => Math.floor(Math.sqrt(xp / 5)) + 1;

// ---------- Discord (the same settings as the chat bridge) ----------
function discordConfig() {
  const token = process.env.DISCORD_BOT_TOKEN?.trim(), channel = process.env.DISCORD_CHANNEL_ID?.trim();
  const ok = v => typeof v === 'string' && /^[1-9]\d{16,19}$/.test(v);
  if (!token || !ok(channel)) return null;
  const suggest = process.env.GOOP_DISCORD_SUGGEST_CHANNEL?.trim();
  return { token, channel, suggest: ok(suggest) ? suggest : channel, room: process.env.GOOP_CHAT_ROOM_ID?.trim() || 'general' };
}
async function discordApi(path, body, method) {
  const c = discordConfig(); if (!c) throw Error('Discord is not set up.');
  const r = await fetch('https://discord.com/api/v10' + path, { method: method || (body ? 'POST' : 'GET'), redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Authorization: 'Bot ' + c.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw Object.assign(Error('Discord HTTP ' + r.status), { status: r.status });
  return r.status === 204 ? {} : r.json();
}

// ---------- Messages from Goop itself (welcomes, results) ----------
export async function mainRoom() {
  const c = discordConfig();
  for (const id of [c?.room, 'general']) if (id && await one("SELECT 1 FROM rooms WHERE id=? AND kind='text'", id)) return id;
  return (await one("SELECT id FROM rooms WHERE kind='text' ORDER BY rowid LIMIT 1"))?.id || null;
}
export async function postAsGoop(text, room) {
  room = room || await mainRoom(); if (!room) return null;
  await run("INSERT OR IGNORE INTO users(id,label) VALUES('goop-bot','Goop')");
  const id = randomUUID();
  await run('INSERT INTO msgs(id,room,uid,label,text,time,nonce) VALUES(?,?,?,?,?,?,?)', id, room, 'goop-bot', 'Goop', String(text).slice(0, 1200), Date.now(), id);
  const c = discordConfig();
  if (c && c.room === room) await run('INSERT INTO discord_links(goop_id,channel) VALUES(?,?)', id, c.channel);
  await trimMessages(room);
  return id;
}

// ---------- Founding 100, member numbers, anniversaries ----------
export async function memberNumber(uid) {
  const p = await one('SELECT joined FROM profiles WHERE uid=?', uid);
  if (!p?.joined) return null;
  return num(await one('SELECT count(*) AS n FROM profiles WHERE joined IS NOT NULL AND joined<?', p.joined)) + 1;
}
export async function isFounder(uid) { const n = await memberNumber(uid); return !!n && n <= 100; }
export function anniversaryBadge(joined) {
  if (!joined) return null;
  const months = Math.floor((Date.now() - joined) / (30.44 * DAY));
  if (months >= 24) return Math.floor(months / 12) + ' years on Goop';
  if (months >= 12) return '1 year on Goop';
  if (months >= 6) return '6 months on Goop';
  if (months >= 3) return '3 months on Goop';
  if (months >= 1) return '1 month on Goop';
  return null;
}
export async function welcome(uid) {
  try {
    const u = await one('SELECT handle,label FROM users WHERE id=?', uid), n = await memberNumber(uid);
    if (u?.handle) await postAsGoop('Welcome @' + u.handle + ' to Goop! You are member #' + n + '. Say hi!');
  } catch {}
}

// ---------- The 100 members celebration ----------
const HUNDRED_COINS = 100, FOUNDER_COINS = 150;
async function doubleState() {
  const s = await setting('double-coins', null);
  // The first double coins weekend celebrates 100 members (ends Monday morning, US time).
  const until = s ? Number(s.until) : Number(process.env.GOOP_DOUBLE_UNTIL ?? Date.UTC(2026, 11, 14, 8));
  return { until, on: Date.now() < until };
}
async function hundred(u) {
  const number = await memberNumber(u.id), founder = !!number && number <= 100;
  return { members: num(await one('SELECT count(*) AS n FROM profiles WHERE joined IS NOT NULL')), number, founder,
    claimed: await done(u.id, 'hundred'), gift: HUNDRED_COINS + (founder ? FOUNDER_COINS : 0), double: await doubleState() };
}
async function hundredClaim(u) {
  const founder = await isFounder(u.id);
  if (!await once(u.id, 'hundred')) return { coins: 0, items: [], already: true };
  const coins = HUNDRED_COINS + (founder ? FOUNDER_COINS : 0);
  await add(u.id, coins, '100 members celebration');
  const items = founder ? ['frame-founder', 'badge-founder'] : [];
  for (const i of items) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, i, Date.now());
  return { coins, items };
}

// ---------- Invite rewards ----------
const INVITE_COINS = 150, INVITE_DAYS = 3;
const activeDays = async uid => num(await one('SELECT count(DISTINCT day) AS n FROM (SELECT day FROM earn_log WHERE uid=? UNION SELECT day FROM user_activity WHERE uid=?)', uid, uid));
export async function recordInvite(invitee, code) {
  const inviter = await one('SELECT id FROM users WHERE handle=?', String(code || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40));
  if (!inviter || inviter.id === invitee) return null;
  const a = await one('SELECT joined FROM profiles WHERE uid=?', inviter.id), b = await one('SELECT joined FROM profiles WHERE uid=?', invitee);
  if (!a?.joined || (b?.joined && a.joined >= b.joined)) return null;
  return (await run('INSERT OR IGNORE INTO invites(invitee,inviter,time,paid) VALUES(?,?,?,0)', invitee, inviter.id, Date.now())) ? inviter.id : null;
}
async function payInvites(uid) {
  const rows = await all('SELECT invitee,inviter FROM invites WHERE paid=0 AND (invitee=? OR inviter=?)', uid, uid);
  for (const r of rows) if (await activeDays(r.invitee) >= INVITE_DAYS && await run('UPDATE invites SET paid=1 WHERE invitee=? AND paid=0', r.invitee)) {
    await add(r.invitee, INVITE_COINS, 'Joined with an invite'); await add(r.inviter, INVITE_COINS, 'Invited a friend');
  }
}
async function invites(u) {
  await payInvites(u.id);
  const me = await one('SELECT handle FROM users WHERE id=?', u.id);
  const invited = await all('SELECT x.label,x.handle,i.paid,i.invitee FROM invites i JOIN users x ON x.id=i.invitee WHERE i.inviter=? ORDER BY i.time DESC LIMIT 50', u.id);
  for (const r of invited) { r.days = Math.min(INVITE_DAYS, await activeDays(r.invitee)); r.paid = !!r.paid; delete r.invitee; }
  const by = await one('SELECT x.label,x.handle,i.paid FROM invites i JOIN users x ON x.id=i.inviter WHERE i.invitee=?', u.id);
  const joined = (await one('SELECT joined FROM profiles WHERE uid=?', u.id))?.joined;
  return { code: me?.handle || null, invited, invitedBy: by ? { label: by.label, handle: by.handle, paid: !!by.paid } : null,
    canClaim: !by && !!joined && Date.now() - joined < 7 * DAY, reward: INVITE_COINS, days: INVITE_DAYS };
}

// ---------- Community goals ----------
async function goal(u) {
  const week = weekOf(today()), cfg = await setting('goal', { target: 2000, reward: 100 });
  const progress = num(await one("SELECT sum(n) AS n FROM activity_hours WHERE kind='play' AND day>=? AND day<?", weekStart(week), weekStart(week + 1)));
  const out = { week, target: Number(cfg.target), reward: Number(cfg.reward), progress, endsAt: weekStart(week + 1) * DAY, done: progress >= Number(cfg.target) };
  if (u) { out.claimed = await done(u.id, 'goal-' + week); out.active = !!(await one('SELECT 1 FROM earn_log WHERE uid=? AND day>=?', u.id, weekStart(week))); }
  return out;
}
async function goalClaim(u) {
  const g = await goal(u);
  if (!g.done) fail(400, 'The goal is not finished yet.');
  if (!g.active) fail(400, 'Play a game or chat this week to get the reward.');
  if (!await once(u.id, 'goal-' + g.week)) return { coins: 0, already: true };
  await add(u.id, g.reward, 'Community goal'); return { coins: g.reward };
}

// ---------- Points for club wars and seasons (from the daily earning log) ----------
const POINTS = { message: 1, play: 3, challenge: 10, login: 5, study: 5 };
const pointsSql = `sum(n*CASE kind WHEN 'message' THEN 1 WHEN 'play' THEN 3 WHEN 'challenge' THEN 10 WHEN 'login' THEN 5 WHEN 'study' THEN 5 ELSE 0 END)`;
async function clubScores(week) {
  const from = weekStart(week), to = weekStart(week + 1);
  const rows = await all(`SELECT c.id,c.name,(SELECT count(*) FROM club_members m WHERE m.club=c.id) AS members,
    COALESCE((SELECT ${pointsSql} FROM earn_log e WHERE e.day>=? AND e.day<? AND e.uid IN (SELECT uid FROM club_members WHERE club=c.id)),0)
    + 50*(SELECT count(*) FROM tourney_wins w WHERE w.day>=? AND w.day<? AND w.uid IN (SELECT uid FROM club_members WHERE club=c.id)) AS score
    FROM clubs c ORDER BY score DESC, c.name LIMIT 30`, from, to, from, to);
  return rows.map(r => ({ id: r.id, name: r.name, members: Number(r.members), score: Number(r.score) }));
}
export async function lastClubWinner() {
  const week = weekOf(today()) - 1, key = 'club-war-' + week;
  let w = await setting(key, undefined);
  if (w === undefined) { const top = (await clubScores(week))[0]; w = top && top.score > 0 ? { id: top.id, name: top.name, score: top.score } : null; try { await saveSetting(key, w); } catch {} }
  return w;
}
async function clubWars() {
  const week = weekOf(today());
  return { week, endsAt: weekStart(week + 1) * DAY, clubs: await clubScores(week), last: await lastClubWinner(), points: POINTS };
}

// ---------- Seasons: 4 weeks each, with a free reward track ----------
const SEASON_ZERO = Date.UTC(2026, 11, 7) / DAY, SEASON_DAYS = 28;
export const SEASON_TIERS = [{ xp: 60, coins: 50 }, { xp: 180, coins: 100 }, { xp: 400, item: 'frame' }, { xp: 700, item: 'theme' }, { xp: 1000, item: 'badge', coins: 200 }];
const seasonNow = () => Math.floor((today() - SEASON_ZERO) / SEASON_DAYS) + 1;
async function season(u) {
  const s = seasonNow(), from = SEASON_ZERO + (s - 1) * SEASON_DAYS;
  const xp = num(await one(`SELECT ${pointsSql} AS n FROM earn_log WHERE uid=? AND day>=? AND day<?`, u.id, from, from + SEASON_DAYS));
  const claimed = new Set((await all("SELECT key FROM one_time WHERE uid=? AND key LIKE ?", u.id, 'season-' + s + '-%')).map(r => Number(r.key.split('-')[2])));
  return { season: s, endsAt: (from + SEASON_DAYS) * DAY, xp, points: POINTS,
    tiers: SEASON_TIERS.map((t, i) => ({ ...t, item: t.item ? 'season' + ((s - 1) % 12 + 1) + '-' + t.item : undefined, itemName: t.item ? 'Season ' + s + ' ' + t.item : undefined, reached: xp >= t.xp, claimed: claimed.has(i) })) };
}
async function seasonClaim(u, d) {
  const st = await season(u), i = Number(d.tier), t = st.tiers[i];
  if (!t) fail(400, 'Unknown reward.');
  if (!t.reached) fail(400, 'Earn ' + (t.xp - st.xp) + ' more season points first.');
  if (!await once(u.id, 'season-' + st.season + '-' + i)) return { already: true };
  if (t.coins) await add(u.id, t.coins, 'Season ' + st.season + ' reward');
  if (t.item) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, t.item, Date.now());
  return { coins: t.coins || 0, item: t.item || null };
}

// ---------- The level maker: tile platformer levels made by members ----------
export const MAKER_W = 32, MAKER_H = 16;
function checkTiles(tiles) {
  if (typeof tiles !== 'string' || tiles.length !== MAKER_W * MAKER_H || !/^[.#^oGSb]+$/.test(tiles)) fail(400, 'That level is not valid.');
  if ((tiles.match(/S/g) || []).length !== 1) fail(400, 'Put exactly one start point in your level.');
  if (!tiles.includes('G')) fail(400, 'Put at least one goal flag in your level.');
  return tiles;
}
const levelRow = r => ({ id: r.id, name: r.name, by: r.label, handle: r.handle, plays: Number(r.plays), likes: Number(r.likes), time: Number(r.time) });
async function makerLevels(u) {
  const base = 'SELECT l.id,l.name,l.plays,l.likes,l.time,x.label,x.handle FROM maker_levels l JOIN users x ON x.id=l.uid';
  const week = weekOf(today());
  let featured = await one(`${base} WHERE l.time>=? AND l.time<? ORDER BY l.likes DESC,l.plays DESC LIMIT 1`, weekStart(week - 1) * DAY, weekStart(week) * DAY);
  featured ||= await one(`${base} ORDER BY l.likes DESC,l.plays DESC LIMIT 1`);
  return { featured: featured ? levelRow(featured) : null, newest: (await all(`${base} ORDER BY l.time DESC LIMIT 30`)).map(levelRow),
    top: (await all(`${base} ORDER BY l.likes DESC,l.plays DESC LIMIT 30`)).map(levelRow), mine: (await all(`${base} WHERE l.uid=? ORDER BY l.time DESC`, u.id)).map(levelRow),
    liked: (await all('SELECT lid FROM maker_likes WHERE uid=?', u.id)).map(r => r.lid) };
}
async function makerPost(action, u, d) {
  if (action === 'maker-save') {
    rate('maker:' + u.id, 30, HOUR);
    const name = clean(str(d.name, 40), 'name', 40), tiles = checkTiles(d.tiles);
    if (d.id) {
      const l = await one('SELECT uid FROM maker_levels WHERE id=?', str(d.id, 20));
      if (!l || l.uid !== u.id) fail(403, 'You can only change your own levels.');
      await run('UPDATE maker_levels SET name=?,tiles=? WHERE id=?', name, tiles, d.id); return { id: d.id };
    }
    if (num(await one('SELECT count(*) AS n FROM maker_levels WHERE uid=?', u.id)) >= 20) fail(409, 'You can share up to 20 levels. Delete one first.');
    const id = shortId();
    await run('INSERT INTO maker_levels(id,uid,name,tiles,time,plays,likes) VALUES(?,?,?,?,?,0,0)', id, u.id, name, tiles, Date.now());
    return { id };
  }
  const l = await one('SELECT id,uid FROM maker_levels WHERE id=?', str(d.id, 20));
  if (!l) fail(404, 'That level is gone.');
  if (action === 'maker-like') {
    if (l.uid === u.id) fail(400, 'You cannot like your own level.');
    if (d.off) { if (await run('DELETE FROM maker_likes WHERE lid=? AND uid=?', l.id, u.id)) await run('UPDATE maker_levels SET likes=likes-1 WHERE id=?', l.id); }
    else if (await run('INSERT OR IGNORE INTO maker_likes(lid,uid) VALUES(?,?)', l.id, u.id)) await run('UPDATE maker_levels SET likes=likes+1 WHERE id=?', l.id);
    return { likes: Number((await one('SELECT likes FROM maker_levels WHERE id=?', l.id)).likes) };
  }
  if (action === 'maker-play') { rate('maker-play:' + u.id + ':' + l.id, 3, HOUR); await run('UPDATE maker_levels SET plays=plays+1 WHERE id=?', l.id); return {}; }
  if (action === 'maker-delete') {
    if (l.uid !== u.id) needStaff(u, 'timeout');
    await run('DELETE FROM maker_likes WHERE lid=?', l.id); await run('DELETE FROM maker_levels WHERE id=?', l.id); return {};
  }
}

// ---------- Goop Plaza: a shared space where everyone's avatar walks around ----------
const plaza = new Map(); // uid -> {x, y, label, color, say, sayAt, at}
export const PLAZA_W = 1200, PLAZA_H = 800;
async function plazaPost(u, d) {
  rate('plaza:' + u.id, 240, 60000);
  const now = Date.now();
  for (const [k, p] of plaza) if (now - p.at > 15000) plaza.delete(k);
  if (d.leave) { plaza.delete(u.id); return { people: [] }; }
  const x = Math.max(0, Math.min(PLAZA_W, Math.round(Number(d.x) || 0))), y = Math.max(0, Math.min(PLAZA_H, Math.round(Number(d.y) || 0)));
  const me = plaza.get(u.id) || { label: u.label, color: null };
  if (!me.color) { const c = await one('SELECT color FROM profile_style WHERE uid=?', u.id); me.color = c?.color || '#7c3aed'; }
  Object.assign(me, { x, y, at: now, label: u.label });
  if (typeof d.say === 'string' && d.say.trim()) {
    rate('plaza-say:' + u.id, 12, 60000);
    const muted = await one('SELECT muted FROM users WHERE id=?', u.id);
    if (Number(muted?.muted) > now) fail(403, 'You are timed out.');
    me.say = clean(d.say.trim().slice(0, 120), 'message', 120); me.sayAt = now;
  }
  plaza.set(u.id, me);
  const people = [...plaza.entries()].filter(([k]) => k !== u.id).map(([id, p]) => ({ id, x: p.x, y: p.y, label: p.label, color: p.color, say: p.say && now - p.sayAt < 8000 ? p.say : null }));
  return { people, me: { x, y }, count: plaza.size };
}
export const plazaCount = () => [...plaza.values()].filter(p => Date.now() - p.at < 15000).length;

// ---------- The live game show ----------
let show = null; // {id, host, hostLabel, questions:[], index, phase:'lobby'|'question'|'reveal'|'done', phaseAt, answers:Map, scores:Map}
const SHOW_Q = 15000, SHOW_REVEAL = 6000, SHOW_LOBBY = 20000, SHOW_PRIZES = [150, 100, 50];
function shuffle(a) { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
async function showTick() {
  if (!show || show.phase === 'done') return;
  const now = Date.now(), el = now - show.phaseAt;
  if (show.phase === 'lobby' && el >= SHOW_LOBBY) { show.phase = 'question'; show.phaseAt = now; show.answers = new Map(); }
  else if (show.phase === 'question' && el >= SHOW_Q) {
    const q = show.questions[show.index];
    for (const [uid, a] of show.answers) if (a.choice === q[2]) { const s = show.scores.get(uid); s.score += 100 + Math.max(0, Math.round(100 * (1 - (a.at - show.phaseAt) / SHOW_Q))); }
    show.phase = 'reveal'; show.phaseAt = now;
  } else if (show.phase === 'reveal' && el >= SHOW_REVEAL) {
    if (show.index + 1 >= show.questions.length) await showFinish();
    else { show.index++; show.phase = 'question'; show.phaseAt = now; show.answers = new Map(); }
  }
}
async function showFinish() {
  if (!show || show.phase === 'done') return;
  show.phase = 'done'; show.phaseAt = Date.now();
  const ranked = [...show.scores.entries()].filter(([, s]) => s.score > 0).sort((a, b) => b[1].score - a[1].score);
  show.winners = ranked.slice(0, 3).map(([uid, s], i) => ({ label: s.label, score: s.score, coins: SHOW_PRIZES[i] }));
  for (const [i, [uid]] of ranked.slice(0, 3).entries()) await add(uid, SHOW_PRIZES[i], 'Game show prize');
  if (show.winners.length) await postAsGoop('Game show results: ' + show.winners.map((w, i) => (i + 1) + '. ' + w.label + ' (' + w.score + ')').join(', ') + '. Thanks for playing!');
}
async function showState(u) {
  await showTick();
  if (!show) return { show: null };
  const q = show.questions[show.index], now = Date.now();
  const out = { id: show.id, host: show.hostLabel, phase: show.phase, index: show.index, total: show.questions.length, players: show.scores.size,
    endsAt: show.phaseAt + ({ lobby: SHOW_LOBBY, question: SHOW_Q, reveal: SHOW_REVEAL }[show.phase] || 0), now,
    joined: show.scores.has(u.id), myScore: show.scores.get(u.id)?.score || 0,
    top: [...show.scores.values()].sort((a, b) => b.score - a.score).slice(0, 5).map(s => ({ label: s.label, score: s.score })) };
  if (show.phase === 'question' || show.phase === 'reveal') { out.question = q[0]; out.options = q[1]; out.answered = show.answers.has(u.id) ? show.answers.get(u.id).choice : null; }
  if (show.phase === 'reveal') out.answer = q[2];
  if (show.phase === 'done') out.winners = show.winners;
  return { show: out };
}
async function showPost(action, u, d) {
  if (action === 'show-start') {
    needStaff(u, 'kick');
    if (show && show.phase !== 'done') fail(409, 'A game show is already on.');
    const count = Math.max(5, Math.min(20, Number(d.count) || 10));
    show = { id: shortId(), host: u.id, hostLabel: u.label, questions: shuffle(TRIVIA).slice(0, count), index: 0, phase: 'lobby', phaseAt: Date.now(), answers: new Map(), scores: new Map() };
    await postAsGoop('The Goop game show starts in 20 seconds! Open Community, then Game show, to play. Top 3 win coins.');
    return showState(u);
  }
  if (action === 'show-end') { needStaff(u, 'kick'); if (show) await showFinish(); return showState(u); }
  if (action === 'show-join') { await showTick(); if (!show || show.phase === 'done') fail(404, 'No game show is on right now.'); if (!show.scores.has(u.id)) show.scores.set(u.id, { label: u.label, score: 0 }); return showState(u); }
  if (action === 'show-answer') {
    await showTick();
    if (!show || show.phase !== 'question') fail(409, 'Wait for the next question.');
    if (!show.scores.has(u.id)) show.scores.set(u.id, { label: u.label, score: 0 });
    const c = Number(d.choice); if (!Number.isInteger(c) || c < 0 || c > 3) fail(400, 'Pick an answer.');
    if (!show.answers.has(u.id)) show.answers.set(u.id, { choice: c, at: Date.now() });
    return showState(u);
  }
}

// ---------- Game tags voted by members ----------
export const GAME_TAGS = ['2 player', 'quick', 'hard', 'chill', 'long', 'online'];
export async function publicGameTags() {
  const rows = await all('SELECT game,tag,count(*) AS n FROM game_tags GROUP BY game,tag HAVING count(*)>=?', Number(process.env.GOOP_TAG_VOTES) || 2);
  const tags = {}; for (const r of rows) (tags[r.game] ||= []).push(r.tag);
  return { tags, choices: GAME_TAGS };
}
async function gameTag(u, d) {
  rate('tag:' + u.id, 60, HOUR);
  const game = str(d.game, 120), tag = String(d.tag);
  if (!GAME_TAGS.includes(tag)) fail(400, 'Unknown tag.');
  if (d.on === false) await run('DELETE FROM game_tags WHERE game=? AND tag=? AND uid=?', game, tag, u.id);
  else await run('INSERT OR IGNORE INTO game_tags(game,tag,uid) VALUES(?,?,?)', game, tag, u.id);
  return { mine: (await all('SELECT tag FROM game_tags WHERE game=? AND uid=?', game, u.id)).map(r => r.tag) };
}

// ---------- Login calendar ----------
async function calendar(u) {
  const from = today() - 41;
  const days = (await all('SELECT DISTINCT day FROM (SELECT day FROM earn_log WHERE uid=? AND day>=? UNION SELECT day FROM user_activity WHERE uid=? AND day>=?) ORDER BY day', u.id, from, u.id, from)).map(r => Number(r.day));
  const set = new Set(days); let streak = 0; for (let d = set.has(today()) ? today() : today() - 1; set.has(d); d--) streak++;
  return { days, today: today(), streak };
}

// ---------- Lists synced to the account ----------
const SYNC_KEYS = ['watchlist', 'bookmarks', 'continue', 'homework'];
async function syncPost(u, d) {
  if (!SYNC_KEYS.includes(d.key)) fail(400, 'Unknown list.');
  rate('sync:' + u.id, 120, HOUR);
  const value = typeof d.value === 'string' ? d.value : JSON.stringify(d.value ?? null);
  if (value.length > 60000) fail(413, 'That list is too big to save.');
  try { JSON.parse(value); } catch { fail(400, 'Invalid list.'); }
  await run('INSERT INTO synced_lists(uid,key,value,time) VALUES(?,?,?,?) ON CONFLICT(uid,key) DO UPDATE SET value=excluded.value,time=excluded.time', u.id, d.key, value, Date.now());
  return { time: Date.now() };
}

// ---------- Suggestion voting (shared by staff from the suggestion box, also posted to Discord) ----------
async function suggestionBoard(u) {
  const rows = await all(`SELECT s.id,s.text,s.time,s.status,s.discord_up,s.discord_down,
    (SELECT count(*) FROM suggestion_votes v WHERE v.sid=s.id AND v.v=1) AS up,(SELECT count(*) FROM suggestion_votes v WHERE v.sid=s.id AND v.v=-1) AS down,
    (SELECT v FROM suggestion_votes v WHERE v.sid=s.id AND v.uid=?) AS mine FROM suggestion_board s ORDER BY s.time DESC LIMIT 60`, u.id);
  return { suggestions: rows.map(r => ({ id: r.id, text: r.text, time: Number(r.time), status: r.status, up: Number(r.up) + Number(r.discord_up || 0), down: Number(r.down) + Number(r.discord_down || 0), mine: r.mine == null ? 0 : Number(r.mine) })), discord: !!discordConfig() };
}
async function suggestionPost(action, u, d) {
  if (action === 'suggestion-share') {
    needStaff(u, 'reports');
    const s = await one('SELECT id,text FROM suggestions WHERE id=?', str(d.id, 20));
    if (!s) fail(404, 'That suggestion is gone.');
    await run("INSERT OR IGNORE INTO suggestion_board(id,text,time,status) VALUES(?,?,?,'open')", s.id, s.text, Date.now());
    await run("UPDATE suggestions SET status='shared' WHERE id=?", s.id);
    return { ok: true };
  }
  if (action === 'suggestion-status') {
    needStaff(u, 'reports');
    if (!['open', 'planned', 'done', 'no'].includes(d.status) && d.status !== 'remove') fail(400, 'Unknown status.');
    if (d.status === 'remove') { await run('DELETE FROM suggestion_votes WHERE sid=?', d.id); await run('DELETE FROM suggestion_board WHERE id=?', d.id); }
    else await run('UPDATE suggestion_board SET status=? WHERE id=?', d.status, d.id);
    return { ok: true };
  }
  if (action === 'suggestion-vote') {
    rate('svote:' + u.id, 60, HOUR);
    if (!await one('SELECT 1 FROM suggestion_board WHERE id=?', str(d.id, 20))) fail(404, 'That suggestion is gone.');
    const v = Number(d.v);
    if (v === 0) await run('DELETE FROM suggestion_votes WHERE sid=? AND uid=?', d.id, u.id);
    else if (v === 1 || v === -1) await run('INSERT INTO suggestion_votes(sid,uid,v) VALUES(?,?,?) ON CONFLICT(sid,uid) DO UPDATE SET v=excluded.v', d.id, u.id, v);
    else fail(400, 'Vote up or down.');
    return { ok: true };
  }
}
async function suggestionsToDiscord() {
  const c = discordConfig(); if (!c) return;
  const fresh = await withStore(false, () => all('SELECT id,text FROM suggestion_board WHERE discord_id IS NULL ORDER BY time LIMIT 5'));
  for (const s of fresh) {
    const m = await discordApi('/channels/' + c.suggest + '/messages', { content: '**New Goop suggestion:** ' + s.text.replace(/@/g, '@​') + '\nVote with the reactions below, or on Goop in Community.', allowed_mentions: { parse: [] } });
    await withStore(true, () => run('UPDATE suggestion_board SET discord_id=? WHERE id=?', m.id, s.id));
    for (const e of ['%F0%9F%91%8D', '%F0%9F%91%8E']) { try { await discordApi('/channels/' + c.suggest + '/messages/' + m.id + '/reactions/' + e + '/@me', {}, 'PUT'); } catch {} }
  }
  const posted = await withStore(false, () => all("SELECT id,discord_id FROM suggestion_board WHERE discord_id IS NOT NULL AND status='open' ORDER BY time DESC LIMIT 20"));
  for (const s of posted) {
    try {
      const m = await discordApi('/channels/' + c.suggest + '/messages/' + s.discord_id);
      const count = e => Math.max(0, Number((m.reactions || []).find(r => r.emoji?.name === e)?.count || 0) - 1);
      await withStore(true, () => run('UPDATE suggestion_board SET discord_up=?,discord_down=? WHERE id=?', count('\u{1F44D}'), count('\u{1F44E}'), s.id));
    } catch (e) { if (e.status === 404) await withStore(true, () => run("UPDATE suggestion_board SET discord_id='gone' WHERE id=?", s.id)); }
  }
}

// ---------- Discord account linking and role sync ----------
const linkCodes = new Map(); // code -> {uid, exp}
export async function claimLinkCode(text, discordId) {
  const m = /^\s*goop-link\s+([A-Z0-9]{6})\s*$/i.exec(String(text || ''));
  if (!m) return false;
  const code = m[1].toUpperCase(), entry = linkCodes.get(code);
  if (!entry || entry.exp < Date.now()) return true; // Looks like a code: never import it as a chat message.
  linkCodes.delete(code);
  await run('DELETE FROM discord_accounts WHERE uid=? OR discord_id=?', entry.uid, discordId);
  await run('INSERT INTO discord_accounts(uid,discord_id,time,roles) VALUES(?,?,?,?)', entry.uid, discordId, Date.now(), '[]');
  if (await once(entry.uid, 'discord-link')) await add(entry.uid, 50, 'Linked Discord');
  return true;
}
function roleConfig() {
  const ok = v => /^[1-9]\d{16,19}$/.test(String(v || '').trim()) ? String(v).trim() : null;
  const levels = String(process.env.DISCORD_LEVEL_ROLES || '').split(',').map(p => p.split(':')).filter(([l, r]) => Number(l) > 0 && ok(r)).map(([l, r]) => [Number(l), r.trim()]);
  return { linked: ok(process.env.DISCORD_ROLE_LINKED), founder: ok(process.env.DISCORD_ROLE_FOUNDER), staff: ok(process.env.DISCORD_ROLE_STAFF), levels };
}
let guildId = null;
async function syncRoles() {
  const c = discordConfig(), rc = roleConfig();
  if (!c || (!rc.linked && !rc.founder && !rc.staff && !rc.levels.length)) return;
  guildId ||= (await discordApi('/channels/' + c.channel)).guild_id;
  const managed = [rc.linked, rc.founder, rc.staff, ...rc.levels.map(l => l[1])].filter(Boolean);
  const linked = await withStore(false, () => all('SELECT d.uid,d.discord_id,d.roles,u.admin FROM discord_accounts d JOIN users u ON u.id=d.uid'));
  for (const a of linked) {
    const xp = num(await withStore(false, () => one('SELECT sum(msgs) AS n FROM user_activity WHERE uid=?', a.uid))), lv = level(xp);
    const want = new Set([rc.linked, (await withStore(false, () => isFounder(a.uid))) && rc.founder, a.admin && rc.staff, ...rc.levels.filter(([l]) => lv >= l).map(l => l[1])].filter(Boolean));
    let had = []; try { had = JSON.parse(a.roles || '[]'); } catch {}
    for (const r of want) if (!had.includes(r)) { try { await discordApi(`/guilds/${guildId}/members/${a.discord_id}/roles/${r}`, {}, 'PUT'); } catch (e) { if (e.status === 404) continue; throw e; } }
    for (const r of had) if (managed.includes(r) && !want.has(r)) { try { await discordApi(`/guilds/${guildId}/members/${a.discord_id}/roles/${r}`, {}, 'DELETE'); } catch {} }
    await withStore(true, () => run('UPDATE discord_accounts SET roles=? WHERE uid=?', JSON.stringify([...want]), a.uid));
  }
}
async function discordLink(u) {
  const a = await one('SELECT discord_id,time FROM discord_accounts WHERE uid=?', u.id);
  return { linked: !!a, since: a ? Number(a.time) : null, available: !!discordConfig(), reward: 50, rewarded: await done(u.id, 'discord-link') };
}

// ---------- Public bits for the home page ----------
export async function hundredPublic() {
  const g = await goal(null).catch(() => null);
  return { members: num(await one('SELECT count(*) AS n FROM profiles WHERE joined IS NOT NULL')), double: await doubleState(),
    goal: g ? { target: g.target, progress: g.progress, reward: g.reward, done: g.done } : null, clubWinner: await lastClubWinner().catch(() => null), plaza: plazaCount() };
}
export async function doubleCoinsOn() { try { return (await doubleState()).on; } catch { return false; } }

// ---------- Background work: Discord suggestions and roles ----------
export function startHundred() {
  if (!discordConfig()) return;
  let n = 0;
  const tick = async () => {
    try { await suggestionsToDiscord(); } catch (e) { if (n % 30 === 0) console.warn('Discord suggestions failed (' + (e.status || e.message) + ').'); }
    try { if (n % 10 === 0) await syncRoles(); } catch (e) { console.warn('Discord role sync failed (' + (e.status || e.message) + '). The bot needs Manage Roles, above the roles it gives.'); }
    n++; setTimeout(tick, 60000).unref();
  };
  setTimeout(tick, 15000).unref();
}

// ---------- Routing ----------
export async function hundredGet(action, u) {
  if (action === 'hundred') return hundred(u);
  if (action === 'invites') return invites(u);
  if (action === 'goal') return goal(u);
  if (action === 'club-wars') return clubWars();
  if (action === 'season') return season(u);
  if (action === 'maker-levels') return makerLevels(u);
  if (/^maker-level\/\w{1,20}$/.test(action)) {
    const l = await one('SELECT l.id,l.name,l.tiles,l.plays,l.likes,l.time,l.uid,x.label,x.handle FROM maker_levels l JOIN users x ON x.id=l.uid WHERE l.id=?', action.slice(12));
    if (!l) fail(404, 'That level is gone.');
    return { ...levelRow(l), tiles: l.tiles, mine: l.uid === u.id, w: MAKER_W, h: MAKER_H };
  }
  if (action === 'show') return showState(u);
  if (action === 'activity-calendar') return calendar(u);
  if (/^sync\/[\w-]{1,20}$/.test(action)) {
    const key = action.slice(5); if (!SYNC_KEYS.includes(key)) fail(400, 'Unknown list.');
    const r = await one('SELECT value,time FROM synced_lists WHERE uid=? AND key=?', u.id, key);
    return r ? { value: r.value, time: Number(r.time) } : { value: null };
  }
  if (action === 'suggestion-board') return suggestionBoard(u);
  if (action === 'discord-link') return discordLink(u);
  if (action === 'my-game-tags') return { tags: (await all('SELECT game,tag FROM game_tags WHERE uid=?', u.id)) };
  return undefined;
}
export async function hundredPost(action, u, d) {
  if (action === 'hundred-claim') return hundredClaim(u);
  if (action === 'double-coins') {
    needStaff(u, 'manage');
    const until = d.off ? Date.now() : Date.now() + Math.max(1, Math.min(96, Number(d.hours) || 48)) * HOUR;
    await saveSetting('double-coins', { until });
    if (!d.off) await postAsGoop('Double coins are on until ' + new Date(until).toUTCString().replace(':00 GMT', ' UTC') + '! Every coin you earn from chatting, playing and daily rewards counts twice.');
    return { until };
  }
  if (action === 'invite-claim') {
    const info = await invites(u);
    if (!info.canClaim) fail(400, info.invitedBy ? 'You already said who invited you.' : 'You can only do this in your first 7 days.');
    const inviter = await recordInvite(u.id, d.code);
    if (!inviter) fail(404, 'No member has that invite code, or they joined after you.');
    return { inviter: (await one('SELECT label FROM users WHERE id=?', inviter)).label };
  }
  if (action === 'goal-claim') return goalClaim(u);
  if (action === 'goal-set') {
    needStaff(u, 'manage');
    const target = Math.round(Number(d.target)), reward = Math.round(Number(d.reward));
    if (!(target >= 1 && target <= 1e6) || !(reward >= 0 && reward <= 1000)) fail(400, 'Pick a goal from 1 play and a reward up to 1000 coins.');
    await saveSetting('goal', { target, reward }); return { target, reward };
  }
  if (action === 'season-claim') return seasonClaim(u, d);
  if (action.startsWith('maker-')) return makerPost(action, u, d);
  if (action === 'plaza') return plazaPost(u, d);
  if (action.startsWith('show-')) return showPost(action, u, d);
  if (action === 'game-tag') return gameTag(u, d);
  if (action === 'sync') return syncPost(u, d);
  if (action.startsWith('suggestion-')) return suggestionPost(action, u, d);
  if (action === 'discord-link-code') {
    rate('link:' + u.id, 10, HOUR);
    if (!discordConfig()) fail(503, 'Discord is not connected to this Goop server yet.');
    for (const [k, v] of linkCodes) if (v.uid === u.id || v.exp < Date.now()) linkCodes.delete(k);
    const code = randomBytes(6).toString('base64').replace(/[^A-Za-z0-9]/g, 'X').slice(0, 6).toUpperCase();
    linkCodes.set(code, { uid: u.id, exp: Date.now() + 15 * 60000 });
    return { code: 'goop-link ' + code, expires: Date.now() + 15 * 60000 };
  }
  if (action === 'discord-unlink') { await run('DELETE FROM discord_accounts WHERE uid=?', u.id); return { linked: false }; }
  return undefined;
}
