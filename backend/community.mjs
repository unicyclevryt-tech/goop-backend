// Goop community features: events with RSVPs, game requests, staff-picked game collections,
// a weekly recap posted in chat, and answers to /goop commands in the website chat.
import { randomUUID } from 'node:crypto';
import { withStore, one, all, run } from './chat-store.mjs';
import { fail, clean, rate, permissions } from './chat-policy.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
const str = (v, n) => typeof v === 'string' && v.length && v.length <= n ? v : fail(400, 'Invalid input.');
async function setting(key, fallback) {
  const r = await one('SELECT value FROM site_settings WHERE key=?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
// The play-count table is created by plays.mjs on the first play, so it may not exist yet.
const safeAll = async (...a) => { try { return await all(...a); } catch { return []; } };
const SOURCES = new Set(['offline', 'ugs', 'seraph', 'truffled', 'ckv', 'fourgames', 'multiplayer']);

// ---------- Events ----------
export async function upcomingEvents(uid = null, limit = 10) {
  const rows = await all(`SELECT e.id,e.title,e.details,e.starts,u.label AS host,(SELECT count(*) FROM event_rsvps r WHERE r.event_id=e.id) AS going
    ${uid ? ',EXISTS(SELECT 1 FROM event_rsvps r WHERE r.event_id=e.id AND r.uid=?) AS mine' : ''}
    FROM events e LEFT JOIN users u ON u.id=e.by_user WHERE e.starts>? ORDER BY e.starts LIMIT ?`, ...(uid ? [uid] : []), Date.now() - 3 * 3600000, limit);
  return rows.map(r => ({ id: r.id, title: r.title, details: r.details || '', starts: Number(r.starts), host: r.host || 'Staff', going: Number(r.going), ...(uid ? { mine: !!r.mine } : {}) }));
}

// ---------- Requests from signed-in chat members ----------
export async function communityGet(action, u) {
  if (action === 'events') return { events: await upcomingEvents(u.id, 30), canCreate: !!permissions(u.staff || 0).kick };
  if (action === 'game-requests') {
    if (!permissions(u.staff || 0).reports) fail(403, 'Your staff rank cannot do that.');
    return { requests: await all("SELECT id,name,link,time,status FROM game_requests ORDER BY status='open' DESC, time DESC LIMIT 100") };
  }
  return undefined;
}
export async function communityPost(action, u, d, logMod) {
  const staff = permissions(u.staff || 0);
  if (action === 'event') {
    if (!staff.kick) fail(403, 'Moderators and above can create events.');
    if (d.remove) { await run('DELETE FROM event_rsvps WHERE event_id=?', str(d.remove, 40)); await run('DELETE FROM events WHERE id=?', d.remove); await logMod(u, 'event-remove', null, d.remove); return {}; }
    const title = clean(d.title, 'message', 80), details = d.details ? clean(d.details, 'message', 400) : '';
    const starts = Number(d.starts);
    if (!Number.isFinite(starts) || starts < Date.now() - 3600000 || starts > Date.now() + 120 * DAY) fail(400, 'Pick a time within the next 4 months.');
    if (Number((await one('SELECT count(*) AS n FROM events WHERE starts>?', Date.now())).n) >= 50) fail(409, 'There are already 50 upcoming events.');
    const id = randomUUID().slice(0, 12);
    await run('INSERT INTO events(id,title,details,starts,by_user,time) VALUES(?,?,?,?,?,?)', id, title, details, starts, u.id, Date.now());
    await logMod(u, 'event', null, title);
    return { id };
  }
  if (action === 'event-rsvp') {
    rate('rsvp:' + u.id, 30);
    const ev = await one('SELECT id FROM events WHERE id=?', str(d.event, 40));
    if (!ev) fail(404, 'That event is gone.');
    if (d.going === false) await run('DELETE FROM event_rsvps WHERE event_id=? AND uid=?', ev.id, u.id);
    else await run('INSERT OR IGNORE INTO event_rsvps(event_id,uid,time) VALUES(?,?,?)', ev.id, u.id, Date.now());
    return { going: d.going !== false };
  }
  if (action === 'game-request') {
    if (!staff.reports) fail(403, 'Your staff rank cannot do that.');
    const id = str(d.id, 40);
    if (d.status === 'remove') await run('DELETE FROM game_requests WHERE id=?', id);
    else await run('UPDATE game_requests SET status=? WHERE id=?', d.status === 'done' ? 'done' : 'open', id);
    return {};
  }
  if (action === 'collections') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const list = Array.isArray(d.collections) ? d.collections.slice(0, 12).map(c => ({
      name: clean(c?.name, 'message', 40),
      games: (Array.isArray(c?.games) ? c.games : []).slice(0, 30).map(g => ({
        source: SOURCES.has(g?.source) ? g.source : '', name: typeof g?.name === 'string' ? g.name.trim().slice(0, 160) : '' })).filter(g => g.name),
    })).filter(c => c.games.length) : fail(400, 'Send a list of collections.');
    await run("INSERT INTO site_settings(key,value) VALUES('collections',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(list));
    await logMod(u, 'collections', null, list.map(c => c.name).join(', '));
    return { collections: list };
  }
  return undefined;
}
// Public: shown on Home without signing in.
export async function communityPublic() {
  return { events: await upcomingEvents(null, 5), collections: await setting('collections', []) };
}

// ---------- Game requests (anyone, no account needed) ----------
export async function requestGame(body, ip) {
  rate('game-request:' + ip, 5, 3600000);
  const name = clean(body.name, 'message', 80);
  let link = '';
  if (body.link) {
    try { const u = new URL(String(body.link)); if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) throw 0; link = u.href.slice(0, 300); }
    catch { fail(400, 'That link does not look right. Leave it empty if you are not sure.'); }
  }
  await withStore(true, async () => {
    if (Number((await one("SELECT count(*) AS n FROM game_requests WHERE status='open'")).n) >= 300) fail(429, 'There are a lot of requests waiting already. Try again later.');
    await run("INSERT INTO game_requests(id,name,link,time,status) VALUES(?,?,?,?,'open')", randomUUID().slice(0, 12), name, link, Date.now());
  });
  return { ok: true };
}

// ---------- Weekly recap, posted in #general on Mondays ----------
async function recapText() {
  const week = today() - 7;
  const games = await safeAll('SELECT name,sum(plays) AS n FROM game_plays WHERE day>? GROUP BY source,name ORDER BY n DESC LIMIT 3', week);
  const people = await all('SELECT u.label,sum(a.msgs) AS n FROM user_activity a JOIN users u ON u.id=a.uid WHERE a.day>? GROUP BY a.uid ORDER BY n DESC LIMIT 3', week);
  const joined = Number((await one('SELECT count(*) AS n FROM profiles WHERE joined>?', Date.now() - 7 * DAY)).n);
  const messages = Number((await one('SELECT sum(msgs) AS n FROM user_activity WHERE day>?', week)).n || 0);
  const events = await upcomingEvents(null, 2);
  return '📰 Goop weekly recap\n' +
    (games.length ? '🎮 Top games: ' + games.map(g => g.name).join(', ') + '\n' : '') +
    (people.length ? '💬 Most active: ' + people.map(p => p.label).join(', ') + '\n' : '') +
    '👋 New members: ' + joined + ' · ' + messages + ' messages this week' +
    (events.length ? '\n📅 Coming up: ' + events.map(e => e.title + ' (' + new Date(e.starts).toUTCString().slice(0, 16) + ')').join(', ') : '');
}
export async function postRecapIfDue(force = false) {
  const now = new Date();
  const weekId = Math.floor((today() + 3) / 7);    // weeks starting on Monday
  if (!force && now.getUTCDay() !== 1) return false;
  return withStore(true, async () => {
    const last = await one("SELECT value FROM site_settings WHERE key='last-recap'");
    if (!force && last && Number(JSON.parse(last.value)) >= weekId) return false;
    if (!await one("SELECT 1 FROM rooms WHERE id='general'")) return false;
    const text = await recapText();
    await run("INSERT OR IGNORE INTO users(id,label) VALUES('system:goop','Goop')");
    await run('INSERT INTO msgs VALUES(?,?,?,?,?,?,?)', randomUUID(), 'general', 'system:goop', 'Goop', text, Date.now(), 'recap-' + weekId + '-' + Date.now());
    await run("INSERT INTO site_settings(key,value) VALUES('last-recap',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(weekId));
    return true;
  });
}
if (!process.env.GOOP_NO_RECAP) setInterval(() => void postRecapIfDue().catch(e => console.error('Weekly recap failed:', e.message)), 3600000).unref();

// ---------- /goop commands in the website chat (answers only the person who asked) ----------
let statusInfo = () => ({});
export function setStatusInfo(fn) { statusInfo = fn; }
const links = () => String(process.env.GOOP_LINKS || '').split(',').map(s => s.trim()).filter(Boolean);
export async function goopCommand(input) {
  const [cmd, ...rest] = String(input || '').trim().split(/\s+/);
  const arg = rest.join(' ');
  switch ((cmd || 'help').toLowerCase()) {
    case 'status': {
      const s = statusInfo();
      const parts = Object.entries(s.services || {}).map(([k, v]) => (v.state === 'ok' ? '✅ ' : v.state === 'down' ? '⚠️ ' : '⚪ ') + k);
      return '🟢 Goop is online' + (parts.length ? ' · ' + parts.join(' · ') : '');
    }
    case 'top': {
      const games = await safeAll('SELECT name,sum(plays) AS n FROM game_plays WHERE day>? GROUP BY source,name ORDER BY n DESC LIMIT 5', today() - 7);
      return games.length ? '🎮 Top games this week:\n' + games.map((g, i) => (i + 1) + '. ' + g.name).join('\n') : 'No games played this week yet.';
    }
    case 'leaderboard': {
      const rows = await all('SELECT u.label,sum(a.msgs) AS n FROM user_activity a JOIN users u ON u.id=a.uid WHERE a.day>? GROUP BY a.uid ORDER BY n DESC LIMIT 5', today() - 7);
      return rows.length ? '🏆 Most active this week:\n' + rows.map((r, i) => (i + 1) + '. ' + r.label + ' (' + r.n + ')').join('\n') : 'Nobody has chatted this week yet.';
    }
    case 'events': {
      const ev = await upcomingEvents(null, 5);
      return ev.length ? '📅 Upcoming:\n' + ev.map(e => '• ' + e.title + ' — ' + new Date(e.starts).toUTCString().replace(/:\d\d GMT$/, ' UTC') + ' (' + e.going + ' going)').join('\n') : 'No events planned right now.';
    }
    case 'link': case 'links': return links().length ? '🔗 Goop: ' + links().join(' · ') : '🔗 Ask staff for the current Goop link.';
    case 'profile': {
      if (!/^[\w-]{3,24}$/.test(arg)) return 'Use: /goop profile username';
      const who = await one('SELECT id,handle,label FROM users WHERE handle=?', arg);
      if (!who) return 'No Goop account is called ' + arg + '.';
      const xp = Number((await one('SELECT sum(msgs) AS n FROM user_activity WHERE uid=?', who.id)).n || 0);
      const base = links()[0] ? links()[0].replace(/\/$/, '') : '';
      return '👤 ' + who.label + ' (@' + who.handle + ') · level ' + (Math.floor(Math.sqrt(xp / 5)) + 1) + ' · ' + xp + ' XP' + (base ? '\n' + base + '/u/' + who.handle : '');
    }
    default:
      return 'Try: /goop status · /goop top · /goop leaderboard · /goop events · /goop link · /goop profile name';
  }
}
