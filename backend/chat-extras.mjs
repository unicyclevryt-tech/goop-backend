// Goop Chat extras: profile looks, levels and streaks, friends and who's online, typing and "seen by",
// custom emoji, announcements, rules, auto-mod words, per-member slow mode and poll end times.
import { one, all, run } from './chat-store.mjs';
import { fail, clean, rate, permissions, isImage } from './chat-policy.mjs';
import { usageSummary, health, forgetBlockedCache } from './usage.mjs';
import { spamShield } from './social.mjs';
import { showcaseOf } from './hangout.mjs';
import { showcasePlusOf } from './plus5.mjs';
import { earn, levelBonus, cosmeticsFor, championBadges } from './economy.mjs';
import { receiptsOff, isRichest } from './more.mjs';
import { pinnedBadge } from './plus2.mjs';
import { memberWeekWinner } from './plus3.mjs';
import { anniversaryBadge } from './hundred.mjs';
import { currentlyAdmin } from './chat-visit.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
const BANNERS = ['none', 'aurora', 'sunset', 'ocean', 'space', 'forest'];
const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})[\u{FE0F}\u{200D}\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}]{0,8}$/u;
const SOURCES = new Set(['offline', 'ugs', 'seraph', 'truffled', 'ckv', 'fourgames', 'gnmath', 'multiplayer']);
const str = (v, n) => typeof v === 'string' && v.length && v.length <= n ? v : fail(400, 'Invalid input.');
const level = xp => Math.floor(Math.sqrt(xp / 5)) + 1;

// ---------- Things kept in memory: who's online, what they're playing, who's typing ----------
const presence = new Map();   // uid -> {at, playing, playingAt}
const typing = new Map();     // room -> Map(uid -> {label, at})
setInterval(() => {
  const now = Date.now();
  for (const [k, p] of presence) if (now - p.at > 10 * 60000) presence.delete(k);
  for (const [room, m] of typing) { for (const [k, t] of m) if (now - t.at > 8000) m.delete(k); if (!m.size) typing.delete(room); }
}, 60000).unref();
export function touch(u) {
  const p = presence.get(u.id) || {};
  p.at = Date.now(); presence.set(u.id, p);
}
const online = uid => Date.now() - (presence.get(uid)?.at || 0) < 2 * 60000;
// What others see: invisible looks offline; idle and do-not-disturb show as chosen while online.
const PRESENCES = ['online', 'idle', 'dnd', 'invisible'];
async function shownPresence(uid) {
  if (!online(uid)) return 'offline';
  const x = await one('SELECT presence FROM profile_extra WHERE uid=?', uid);
  const p = x?.presence || 'online';
  return p === 'invisible' ? 'offline' : p;
}
const listeningNow = uid => { const p = presence.get(uid); return p?.listening && Date.now() - p.listeningAt < 10 * 60000 ? p.listening : null; };
const watchingNow = uid => { const p = presence.get(uid); return p?.watching && Date.now() - p.watchingAt < 15 * 60000 ? p.watching : null; };
const readingNow = uid => { const p = presence.get(uid); return p?.reading && Date.now() - p.readingAt < 20 * 60000 ? p.reading : null; };
const playingNow = uid => { const p = presence.get(uid); return p?.playing && Date.now() - p.playingAt < 15 * 60000 ? p.playing : null; };

// ---------- Called around sending a message ----------
async function setting(key, fallback) {
  const r = await one('SELECT value FROM site_settings WHERE key=?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
export async function beforeSend(u, text, isStaff) {
  if (!isStaff) {
    spamShield(u.id, text);
    const words = await setting('automod', []);
    const plain = ' ' + String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ') + ' ';
    if (words.some(w => plain.includes(' ' + w + ' '))) fail(400, 'Please choose different wording. A server rule blocked this message.');
    const slow = await one('SELECT seconds,until FROM user_slowmode WHERE uid=?', u.id);
    if (slow && slow.until > Date.now()) {
      const last = await one('SELECT max(time) AS t FROM msgs WHERE uid=?', u.id);
      const wait = last?.t ? slow.seconds * 1000 - (Date.now() - last.t) : 0;
      if (wait > 0) fail(429, 'A moderator put you on slow mode. You can send again in ' + Math.ceil(wait / 1000) + ' seconds.');
    }
  }
}
export async function afterSend(u, room) {
  await run('INSERT INTO user_activity(uid,day,msgs) VALUES(?,?,1) ON CONFLICT(uid,day) DO UPDATE SET msgs=msgs+1', u.id, today());
  await earn(u.id, 'message'); await levelBonus(u.id);
  typing.get(room)?.delete(u.id);
}
export function pollEnds(d) {
  const hours = Number(d.poll?.hours || 0);
  if (!hours) return null;
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) fail(400, 'A poll can run for 1 hour to 7 days.');
  return Date.now() + hours * 3600000;
}
export async function savePollEnd(id, ends) { if (ends) await run('INSERT INTO poll_settings(message_id,ends) VALUES(?,?)', id, ends); }
export async function pollOpen(id) {
  const s = await one('SELECT ends FROM poll_settings WHERE message_id=?', id);
  if (s?.ends && s.ends < Date.now()) fail(409, 'This poll has closed.');
}

// ---------- Added to the messages list ----------
export async function roomExtras(room, uid, messages) {
  const now = Date.now();
  const typers = [...(typing.get(room) || new Map())].filter(([k, t]) => k !== uid && now - t.at < 6000).map(([, t]) => t.label).slice(0, 5);
  const last = messages.at(-1);
  let seenBy = [];
  // Read receipts can be turned off: then you neither show as "seen" nor see who has seen yours.
  if (last && last.uid === uid && !await receiptsOff(uid)) {
    seenBy = (await all(`SELECT u.label FROM room_reads r JOIN users u ON u.id=r.uid WHERE r.room=? AND r.uid<>? AND r.seen>=? AND r.uid NOT IN (SELECT uid FROM user_prefs WHERE key='receipts' AND value='off') ORDER BY r.seen DESC LIMIT 8`,
      room, uid, last.time)).map(r => r.label);
  }
  const ids = [...new Set(messages.map(m => m.uid))];
  const looks = {};
  if (ids.length) {
    const rows = await all(`SELECT uid,color,emoji,avatar_type IS NOT NULL AS picture FROM profile_style WHERE uid IN (${ids.map(() => '?').join(',')})`, ...ids);
    for (const r of rows) looks[r.uid] = { color: r.color || null, emoji: r.emoji || null, picture: !!r.picture };
    const cos = await cosmeticsFor(ids);
    for (const [uid, c] of Object.entries(cos)) looks[uid] = { ...(looks[uid] || {}), cosmetic: c };
    // Owners get a crown next to their name in chat.
    for (const id of ids) if (currentlyAdmin(id) >= 5) looks[id] = { ...(looks[id] || {}), owner: true };
  }
  const pollIds = messages.filter(m => m.poll).map(m => m.id);
  if (pollIds.length) {
    const ends = await all(`SELECT message_id,ends FROM poll_settings WHERE message_id IN (${pollIds.map(() => '?').join(',')})`, ...pollIds);
    for (const e of ends) { const m = messages.find(x => x.id === e.message_id); if (m) m.poll.ends = Number(e.ends); }
  }
  return { typing: typers, seenBy, looks, channel: await setting('look:' + room, null) };
}

// ---------- Profile extras: level, streak, badges, looks, friends' status ----------
async function stats(uid) {
  const days = await all('SELECT day,msgs FROM user_activity WHERE uid=? ORDER BY day DESC LIMIT 400', uid);
  const xp = days.reduce((n, d) => n + Number(d.msgs), 0);
  let streak = 0, expect = today();
  if (days[0] && Number(days[0].day) === expect - 1) expect--;
  for (const d of days) { if (Number(d.day) === expect) { streak++; expect--; } else break; }
  const week = days.filter(d => Number(d.day) > today() - 7).reduce((n, d) => n + Number(d.msgs), 0);
  return { xp, level: level(xp), streak, week };
}
export async function profileExtras(target, viewer) {
  const s = await stats(target.id);
  const look = await one('SELECT color,emoji,banner,fav_games,avatar_type FROM profile_style WHERE uid=?', target.id) || {};
  const badges = [];
  const early = await one('SELECT count(*) AS n FROM profiles WHERE joined IS NOT NULL AND joined<?', target.joined || Date.now());
  if (target.joined && Number(early.n) < 100) badges.push('Founding 100');
  const anniversary = anniversaryBadge(target.joined); if (anniversary) badges.push(anniversary);
  const top = await all('SELECT uid FROM user_activity WHERE day>? GROUP BY uid ORDER BY sum(msgs) DESC LIMIT 3', today() - 7);
  if (top.some(r => r.uid === target.id) && s.week > 0) badges.push('Top poster this week');
  if (s.xp >= 1000) badges.push('Chatterbox');
  if (s.streak >= 7) badges.push('' + s.streak + '-day streak');
  const polls = await one('SELECT count(*) AS n FROM polls p JOIN msgs m ON m.id=p.message_id WHERE m.uid=?', target.id);
  if (Number(polls.n) >= 5) badges.push('Poll maker');
  const friends = await one("SELECT count(*) AS n FROM friends WHERE status='friends' AND (a=? OR b=?)", target.id, target.id);
  if (Number(friends.n) >= 5) badges.push('Friendly');
  const karma = Number((await one('SELECT count(*) AS n FROM kudos WHERE uid=?', target.id))?.n || 0);
  if (karma >= 10) badges.push('Appreciated');
  const rel = viewer && viewer !== target.id ? await one('SELECT a,status FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)', viewer, target.id, target.id, viewer) : null;
  const x = await one('SELECT pronouns,status_text,status_emoji,presence,banner_color,banner_type FROM profile_extra WHERE uid=?', target.id) || {};
  const shown = await shownPresence(target.id);
  badges.unshift(...await championBadges(target.id));
  if (await isRichest(target.id)) badges.unshift('Richest player this week');
  try { const motw = await memberWeekWinner(); if (motw && motw.uid === target.id) badges.unshift('Member of the week'); } catch {}
  const cosmetic = (await cosmeticsFor([target.id]))[target.id] || null;
  return {
    pronouns: x.pronouns || '', status: x.status_text || x.status_emoji ? { text: x.status_text || '', emoji: x.status_emoji || '' } : null,
    presence: shown, bannerColor: x.banner_color || null, bannerPicture: !!x.banner_type, cosmetic,
    ...s, badges, online: shown !== 'offline', playing: shown === 'offline' ? null : playingNow(target.id), listening: shown === 'offline' ? null : listeningNow(target.id), watching: shown === 'offline' ? null : watchingNow(target.id), reading: shown === 'offline' ? null : readingNow(target.id),
    look: { color: look.color || null, emoji: look.emoji || null, banner: look.banner || 'none', picture: !!look.avatar_type },
    favGames: look.fav_games ? JSON.parse(look.fav_games) : [], showcase: await showcaseOf(target.id), showcasePlus: await showcasePlusOf(target.id),
    memberNumber: target.joined ? Number(early.n) + 1 : null, karma, pinnedBadge: await pinnedBadge(target.id),
    friend: !rel ? 'none' : rel.status === 'friends' ? 'friends' : rel.a === viewer ? 'sent' : 'received',
  };
}

// ---------- Requests handled here ----------
export async function extrasGet(action, u, can) {
  if (action === 'friends') {
    const rows = await all(`SELECT f.a,f.b,f.status,u.id,u.handle,u.label FROM friends f JOIN users u ON u.id=CASE WHEN f.a=? THEN f.b ELSE f.a END
      WHERE f.a=? OR f.b=? ORDER BY u.handle`, u.id, u.id, u.id);
    const shown = {}; for (const r of rows) shown[r.id] = await shownPresence(r.id);
    const person = r => ({ id: r.id, handle: r.handle, label: r.label, presence: shown[r.id], online: shown[r.id] !== 'offline', playing: shown[r.id] === 'offline' ? null : playingNow(r.id), listening: shown[r.id] === 'offline' ? null : listeningNow(r.id) });
    return {
      friends: rows.filter(r => r.status === 'friends').map(person),
      incoming: rows.filter(r => r.status === 'pending' && r.b === u.id).map(person),
      outgoing: rows.filter(r => r.status === 'pending' && r.a === u.id).map(person),
    };
  }
  if (action === 'leaderboard') {
    const week = await all(`SELECT u.handle,u.label,sum(a.msgs) AS n FROM user_activity a JOIN users u ON u.id=a.uid WHERE a.day>? GROUP BY a.uid ORDER BY n DESC LIMIT 10`, today() - 7);
    const ever = await all(`SELECT u.handle,u.label,sum(a.msgs) AS n FROM user_activity a JOIN users u ON u.id=a.uid GROUP BY a.uid ORDER BY n DESC LIMIT 10`);
    const me = await stats(u.id);
    return { week: week.map(r => ({ handle: r.handle, label: r.label, messages: Number(r.n) })),
      levels: ever.map(r => ({ handle: r.handle, label: r.label, xp: Number(r.n), level: level(Number(r.n)) })), me };
  }
  if (action === 'emojis') return { emojis: (await all('SELECT name FROM emojis ORDER BY name')).map(r => r.name) };
  if (/^emoji\/[a-z0-9_]{2,24}$/.test(action)) {
    const e = await one('SELECT type,data FROM emojis WHERE name=?', action.slice(6));
    if (!e) fail(404, 'No such emoji.');
    return { src: 'data:' + e.type + ';base64,' + e.data };
  }
  if (/^avatar\/[\w:-]{1,80}$/.test(action)) {
    const a = await one('SELECT avatar_type,avatar_data FROM profile_style WHERE uid=?', action.slice(7));
    if (!a?.avatar_type) fail(404, 'No picture.');
    return { src: 'data:' + a.avatar_type + ';base64,' + a.avatar_data };
  }
  if (action === 'my-style') {
    const s = await one('SELECT color,emoji,banner,fav_games,recent_games,avatar_type FROM profile_style WHERE uid=?', u.id) || {};
    return { color: s.color || null, emoji: s.emoji || null, banner: s.banner || 'none', picture: !!s.avatar_type,
      favGames: s.fav_games ? JSON.parse(s.fav_games) : [], recentGames: s.recent_games ? JSON.parse(s.recent_games) : [], canPicture: !!(await can('images')) || (u.staff || 0) >= 1,
      ...await (async () => { const x = await one('SELECT pronouns,status_text,status_emoji,presence,banner_color,banner_type FROM profile_extra WHERE uid=?', u.id) || {};
        return { pronouns: x.pronouns || '', statusText: x.status_text || '', statusEmoji: x.status_emoji || '', presence: x.presence || 'online', bannerColor: x.banner_color || null, bannerPicture: !!x.banner_type }; })() };
  }
  if (action === 'dashboard') {
    if (!permissions(u.staff || 0).reports) fail(403, 'Your staff rank cannot do that.');
    const n = async (q, ...a) => Number((await one(q, ...a))?.n || 0);
    return {
      onlineNow: [...presence.values()].filter(p => Date.now() - p.at < 2 * 60000).length,
      activeToday: await n('SELECT count(DISTINCT uid) AS n FROM user_activity WHERE day=?', today()),
      messagesToday: await n('SELECT sum(msgs) AS n FROM user_activity WHERE day=?', today()),
      newThisWeek: await n('SELECT count(*) AS n FROM profiles WHERE joined>?', Date.now() - 7 * DAY),
      accounts: await n("SELECT count(*) AS n FROM users WHERE id<>'goop-bot'"),
      openReports: await n('SELECT count(*) AS n FROM reports'),
      bans: await n('SELECT count(*) AS n FROM bans WHERE until IS NULL OR until>?', Date.now()),
      slowed: await n('SELECT count(*) AS n FROM user_slowmode WHERE until>?', Date.now()),
      announcements: await all('SELECT id,text,starts,ends FROM announcements WHERE ends>? ORDER BY starts', Date.now()),
      rules: await setting('rules', ''), automod: await setting('automod', []),
      canManage: !!permissions(u.staff || 0).manage,
      ...await usageSummary(), health: await health(),
    };
  }
  return undefined;
}

export async function extrasPost(action, u, d, can, logMod) {
  const staff = permissions(u.staff || 0);
  if (action === 'typing') {
    rate('typing:' + u.id, 40);
    const room = str(d.room, 80);
    if (!typing.has(room)) typing.set(room, new Map());
    typing.get(room).set(u.id, { label: u.label, at: Date.now() });
    return {};
  }
  if (action === 'presence') {
    const p = presence.get(u.id) || {};
    const game = typeof d.playing === 'string' && d.playing.trim() ? clean(d.playing.slice(0, 80), 'message', 80) : null;
    const song = typeof d.listening === 'string' && d.listening.trim() ? clean(d.listening.slice(0, 100), 'message', 100) : null;
    const opt = v => typeof v === 'string' && v.trim() ? clean(v.slice(0, 100), 'message', 100) : null;
    const watching = opt(d.watching), reading = opt(d.reading);
    Object.assign(p, { at: Date.now(), playing: game, playingAt: game ? Date.now() : 0, listening: song, listeningAt: song ? Date.now() : 0, watching, watchingAt: watching ? Date.now() : 0, reading, readingAt: reading ? Date.now() : 0 });
    presence.set(u.id, p);
    return {};
  }
  if (action === 'friend') {
    rate('friend:' + u.id, 30, 600000);
    const other = await one('SELECT id FROM users WHERE handle=? OR id=?', str(d.handle, 80), d.handle);
    if (!other || other.id === u.id) fail(404, 'No account has that name.');
    if (await one('SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)', u.id, other.id, other.id, u.id)) fail(403, 'You cannot add this person.');
    const rel = await one('SELECT a,b,status FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)', u.id, other.id, other.id, u.id);
    if (d.op === 'remove') { await run('DELETE FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)', u.id, other.id, other.id, u.id); return { status: 'none' }; }
    if (d.op === 'accept') {
      if (!rel || rel.status !== 'pending' || rel.b !== u.id) fail(404, 'No friend request from them.');
      await run("UPDATE friends SET status='friends' WHERE a=? AND b=?", other.id, u.id); return { status: 'friends' };
    }
    if (rel) return { status: rel.status === 'friends' ? 'friends' : rel.a === u.id ? 'sent' : 'received' };
    if (Number((await one("SELECT count(*) AS n FROM friends WHERE a=? AND status='pending'", u.id)).n) >= 50) fail(429, 'You have too many friend requests waiting.');
    await run("INSERT INTO friends(a,b,status,time) VALUES(?,?, 'pending', ?)", u.id, other.id, Date.now());
    return { status: 'sent' };
  }
  if (action === 'style') {
    rate('style:' + u.id, 30, 600000);
    const set = {};
    if (d.color !== undefined) set.color = d.color === null || /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : fail(400, 'Pick a colour.');
    if (d.emoji !== undefined) set.emoji = d.emoji === null || (typeof d.emoji === 'string' && EMOJI.test(d.emoji)) ? d.emoji : fail(400, 'Pick one emoji.');
    if (d.banner !== undefined) set.banner = BANNERS.includes(d.banner) ? d.banner : fail(400, 'Pick a banner.');
    const games = (list, n) => Array.isArray(list) ? list.slice(0, n).filter(g => g && SOURCES.has(g.source) && typeof g.name === 'string' && g.name.length && g.name.length <= 160 && !/[\x00-\x1f]/.test(g.name)).map(g => ({ source: g.source, name: g.name })) : fail(400, 'Invalid games.');
    if (d.favGames !== undefined) { const g = games(d.favGames, 5); g.forEach(x => clean(x.name, 'message', 160)); set.fav_games = JSON.stringify(g); }
    let recent = null;
    if (d.recentGames !== undefined) {
      // Merge this device's recent games with the ones saved from other devices.
      const old = await one('SELECT recent_games FROM profile_style WHERE uid=?', u.id);
      const merged = [...games(d.recentGames, 8), ...(old?.recent_games ? JSON.parse(old.recent_games) : [])];
      recent = merged.filter((g, i) => merged.findIndex(x => x.source === g.source && x.name === g.name) === i).slice(0, 8);
      set.recent_games = JSON.stringify(recent);
    }
    if (d.picture !== undefined) {
      if (d.picture === null) { set.avatar_type = null; set.avatar_data = null; }
      else {
        if (!(await can('images')) && !((u.staff || 0) >= 1)) fail(403, 'Profile pictures need a role with the Send images permission. Pick an emoji instead.');
        const m = typeof d.picture === 'string' && d.picture.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]{20,})$/);
        if (!m) fail(400, 'Use a PNG, JPEG, WebP or GIF picture.');
        const bytes = Buffer.from(m[2], 'base64');
        if (bytes.length > 80000 || !isImage(m[1], bytes)) fail(400, 'Use a small picture (under 80 KB).');
        set.avatar_type = m[1]; set.avatar_data = m[2];
      }
    }
    // Discord-style extras: pronouns, custom status, presence and banner.
    const extra = {};
    if (d.pronouns !== undefined) extra.pronouns = d.pronouns === '' ? null : clean(d.pronouns, 'message', 40);
    if (d.statusText !== undefined) extra.status_text = d.statusText === '' ? null : clean(d.statusText, 'message', 80);
    if (d.statusEmoji !== undefined) extra.status_emoji = d.statusEmoji === '' || d.statusEmoji === null ? null : (typeof d.statusEmoji === 'string' && EMOJI.test(d.statusEmoji) ? d.statusEmoji : fail(400, 'Pick one emoji for your status.'));
    if (d.presence !== undefined) extra.presence = PRESENCES.includes(d.presence) ? d.presence : fail(400, 'Pick online, idle, do not disturb or invisible.');
    if (d.bannerColor !== undefined) extra.banner_color = d.bannerColor === null || d.bannerColor === '' ? null : (/^#[0-9a-f]{6}$/i.test(d.bannerColor) ? d.bannerColor : fail(400, 'Pick a banner colour.'));
    if (d.bannerPicture !== undefined) {
      if (d.bannerPicture === null) { extra.banner_type = null; extra.banner_data = null; }
      else {
        if (!(await can('images')) && !((u.staff || 0) >= 1)) fail(403, 'Banner pictures need a role with the Send images permission. Pick a colour instead.');
        const m = typeof d.bannerPicture === 'string' && d.bannerPicture.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]{20,})$/);
        if (!m) fail(400, 'Use a PNG, JPEG, WebP or GIF picture.');
        const bytes = Buffer.from(m[2], 'base64');
        if (bytes.length > 150000 || !isImage(m[1], bytes)) fail(400, 'Use a smaller banner picture (under 150 KB).');
        extra.banner_type = m[1]; extra.banner_data = m[2];
      }
    }
    const extraCols = Object.keys(extra);
    if (extraCols.length) await run(`INSERT INTO profile_extra(uid,${extraCols.join(',')}) VALUES(?,${extraCols.map(() => '?').join(',')})
      ON CONFLICT(uid) DO UPDATE SET ${extraCols.map(c => c + '=excluded.' + c).join(',')}`, u.id, ...extraCols.map(c => extra[c]));
    const cols = Object.keys(set);
    if (cols.length) await run(`INSERT INTO profile_style(uid,${cols.join(',')}) VALUES(?,${cols.map(() => '?').join(',')})
      ON CONFLICT(uid) DO UPDATE SET ${cols.map(c => c + '=excluded.' + c).join(',')}`, u.id, ...cols.map(c => set[c]));
    return recent ? { recentGames: recent } : {};
  }
  if (action === 'emoji-add' || action === 'emoji-remove') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const name = typeof d.name === 'string' && /^[a-z0-9_]{2,24}$/.test(d.name) ? d.name : fail(400, 'Use 2–24 lowercase letters, numbers or underscores.');
    if (action === 'emoji-remove') { await run('DELETE FROM emojis WHERE name=?', name); await logMod(u, 'emoji-remove', null, name); return {}; }
    const m = typeof d.image === 'string' && d.image.match(/^data:(image\/(?:png|webp|gif));base64,([A-Za-z0-9+/=]{20,})$/);
    if (!m) fail(400, 'Use a PNG, WebP or GIF picture.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 50000 || !isImage(m[1], bytes)) fail(400, 'Emoji pictures must be under 50 KB.');
    if (Number((await one('SELECT count(*) AS n FROM emojis WHERE name NOT IN (SELECT name FROM club_emojis) AND name NOT IN (SELECT name FROM stickers)')).n) >= 200) fail(409, 'The server already has 200 custom emoji.');
    if (await one('SELECT 1 FROM club_emojis WHERE name=?', name)) fail(409, 'A club uses that emoji name.');
    if (name.startsWith('st_')) fail(400, 'Names starting with st_ are kept for sticker packs.');
    await run('INSERT INTO emojis(name,type,data,by_user,time) VALUES(?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET type=excluded.type,data=excluded.data', name, m[1], m[2], u.id, Date.now());
    await logMod(u, 'emoji-add', null, name);
    return {};
  }
  if (action === 'announce') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    if (d.remove) { await run('DELETE FROM announcements WHERE id=?', str(d.remove, 40)); return {}; }
    const text = clean(d.text, 'message', 280);
    const starts = d.starts ? Number(d.starts) : Date.now();
    const hours = Number(d.hours || 24);
    if (!Number.isFinite(starts) || starts < Date.now() - 60000 || starts > Date.now() + 60 * DAY) fail(400, 'Pick a start time within the next 60 days.');
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) fail(400, 'Show it for 1 hour to 30 days.');
    const id = Math.random().toString(36).slice(2, 12);
    await run('INSERT INTO announcements(id,text,starts,ends,by_user,time) VALUES(?,?,?,?,?,?)', id, text, starts, starts + hours * 3600000, u.id, Date.now());
    await logMod(u, 'announce', null, text);
    return { id };
  }
  if (action === 'rules') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const text = d.text === '' ? '' : clean(d.text, 'message', 1500);
    await run("INSERT INTO site_settings(key,value) VALUES('rules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(text));
    await logMod(u, 'rules', null, text.slice(0, 200));
    return {};
  }
  if (action === 'automod') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const words = Array.isArray(d.words) ? [...new Set(d.words.map(w => String(w).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, '').trim()).filter(w => w.length >= 2 && w.length <= 40))].slice(0, 200) : fail(400, 'Send a list of words.');
    await run("INSERT INTO site_settings(key,value) VALUES('automod',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(words));
    await logMod(u, 'automod', null, words.length + ' blocked words');
    return { words };
  }
  if (action === 'channel-look') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const room = str(d.room, 80);
    if (!await one("SELECT 1 FROM rooms WHERE id=? AND kind='text'", room)) fail(404, 'Pick a text channel.');
    const color = d.color === null || d.color === '' ? null : /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : fail(400, 'Pick a colour.');
    const topic = d.topic ? clean(d.topic, 'message', 160) : '';
    await run("INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", 'look:' + room, JSON.stringify({ color, topic }));
    await logMod(u, 'channel-look', null, room + ' ' + (topic || ''));
    return {};
  }
  if (action === 'domain-block') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    const host = typeof d.host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(d.host) ? d.host.toLowerCase() : fail(400, 'Invalid domain.');
    const list = new Set(await setting('blocked-domains', []));
    if (d.blocked === false) list.delete(host); else list.add(host);
    await run("INSERT INTO site_settings(key,value) VALUES('blocked-domains',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify([...list].slice(0, 500)));
    forgetBlockedCache();
    await logMod(u, d.blocked === false ? 'domain-unblock' : 'domain-block', null, host);
    return { blocked: d.blocked !== false };
  }
  if (action === 'restart-gateway') {
    if (!staff.manage) fail(403, 'Your staff rank cannot do that.');
    await logMod(u, 'restart-gateway', null, '');
    // Docker starts the gateway again by itself (restart: unless-stopped). Chat is back in a few seconds.
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 500);
    return { restarting: true };
  }
  if (action === 'user-slowmode') {
    if (!staff.timeout) fail(403, 'Your staff rank cannot do that.');
    const target = await one('SELECT id FROM users WHERE id=? OR handle=?', str(d.target, 80), d.target);
    if (!target) fail(404, 'No account has that name.');
    const seconds = Number(d.seconds), hours = Number(d.hours || 24);
    if (seconds === 0) { await run('DELETE FROM user_slowmode WHERE uid=?', target.id); await logMod(u, 'user-slowmode-off', target.id); return {}; }
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) fail(400, 'Use 5 seconds to 1 hour between messages.');
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) fail(400, 'Use 1 hour to 30 days.');
    await run('INSERT INTO user_slowmode(uid,seconds,until,by_user) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET seconds=excluded.seconds,until=excluded.until,by_user=excluded.by_user',
      target.id, seconds, Date.now() + hours * 3600000, u.id);
    await logMod(u, 'user-slowmode', target.id, seconds + 's for ' + hours + 'h');
    return {};
  }
  return undefined;
}

// ---------- Public profiles (profile links work without signing in) ----------
export async function publicProfile(key) {
  const who = await one('SELECT u.id,u.handle,u.label,p.bio,p.joined FROM users u LEFT JOIN profiles p ON p.uid=u.id WHERE u.handle=? OR u.id=?', key, key);
  if (!who) fail(404, 'No account has that name.');
  const roles = (await all('SELECT r.name FROM member_roles m JOIN roles r ON r.id=m.role WHERE m.uid=? ORDER BY r.name', who.id)).map(r => r.name);
  const extra = await profileExtras(who, null);
  delete extra.friend;
  return { id: who.id, handle: who.handle, label: who.label, bio: who.bio || '', joined: who.joined || null, roles, ...extra };
}
export async function publicImage(kind, uid) {
  const r = kind === 'banner' ? await one('SELECT banner_type AS t, banner_data AS d FROM profile_extra WHERE uid=?', uid)
    : await one('SELECT avatar_type AS t, avatar_data AS d FROM profile_style WHERE uid=?', uid);
  if (!r?.t) fail(404, 'No picture.');
  return { src: 'data:' + r.t + ';base64,' + r.d };
}

// ---------- Public: the home page's announcement bar and the chat rules ----------
export async function publicInfo() {
  const now = Date.now();
  const a = await one('SELECT id,text FROM announcements WHERE starts<=? AND ends>? ORDER BY starts DESC LIMIT 1', now, now);
  return { announcement: a ? { id: a.id, text: a.text } : null, rules: await setting('rules', ''), onlineNow: [...presence.values()].filter(p => Date.now() - p.at < 2 * 60000).length };
}
