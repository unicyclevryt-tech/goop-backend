// Goop chat upgrades: voice messages, group DMs (up to 10 people), channel categories, link previews,
// GIF search, and "pings" (unread DMs, group chats and @mentions) for desktop notifications.
//
//   POST messages/<room> {voice:'data:audio/...;base64,...', secs} -> a voice message (handled in chat.mjs)
//   GET  audio/<messageId>                       -> {src, secs}
//   GET  groups                                   -> {groups:[{id,name,owner,members:[{handle,label}]}]}
//   POST group-create {name, members:[handle]}    -> {id, name}
//   POST group-add {id, handle}                   -> {ok}
//   POST group-leave {id}                         -> {ok}
//   POST group-rename {id, name}                  -> {ok}
//   POST channel-category {room, category, pos}   -> {ok}          (staff who can manage channels)
//   GET  pings                                    -> {rooms:[{id,kind,unread,mentions,last}]}
//   POST link-preview {url}                       -> {url,title,description,image,site} | {none:true}
//   GET  gif-status                               -> {enabled, provider}
//   POST gif-search {q}                           -> {gifs:[{id,preview,url,width,height}]}
import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { one, all, run } from './chat-store.mjs';
import { fail, rate, clean, permissions } from './chat-policy.mjs';

const DAY = 86400000;
const str = (v, n) => typeof v === 'string' && v.trim().length && v.length <= n ? v.trim() : fail(400, 'Invalid input.');
const preview = t => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > 120 ? t.slice(0, 119) + '…' : t; };

// ---------- Voice messages ----------
export const MAX_VOICE_BYTES = 420 * 1024;
export function parseVoice(value, secs) {
  const m = typeof value === 'string' && /^data:(audio\/(?:webm|ogg|mp4|mpeg|aac|x-m4a))(?:;codecs=[\w.,"-]{1,40})?;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) fail(400, 'Send a WebM, Ogg or MP4 audio clip.');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length < 200) fail(400, 'That recording is empty.');
  if (bytes.length > MAX_VOICE_BYTES) fail(413, 'Voice messages can be up to 30 seconds.');
  const ok = { 'audio/webm': b => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3, 'audio/ogg': b => b.subarray(0, 4).toString('latin1') === 'OggS',
    'audio/mp4': b => b.subarray(4, 8).toString('latin1') === 'ftyp', 'audio/x-m4a': b => b.subarray(4, 8).toString('latin1') === 'ftyp',
    'audio/mpeg': b => (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || b.subarray(0, 3).toString('latin1') === 'ID3', 'audio/aac': b => b[0] === 0xff && (b[1] & 0xf0) === 0xf0 }[m[1]];
  if (!ok(bytes)) fail(400, 'That file is not a valid audio clip.');
  const s = Math.round(Number(secs));
  return { type: m[1], data: m[2], secs: Number.isFinite(s) ? Math.max(1, Math.min(30, s)) : 0 };
}
export async function saveVoice(messageId, v) { await run('INSERT INTO msg_audio(message_id,type,data,secs) VALUES(?,?,?,?)', messageId, v.type, v.data, v.secs); }
export async function voiceFor(ids) {
  if (!ids.length) return {};
  const rows = await all('SELECT message_id,secs FROM msg_audio WHERE message_id IN (' + ids.map(() => '?').join(',') + ')', ...ids);
  return Object.fromEntries(rows.map(r => [r.message_id, Number(r.secs) || 0]));
}

// ---------- Group DMs ----------
export const GROUP_MAX = 10;
export async function inGroup(room, uid) { return !!(await one('SELECT 1 FROM group_members WHERE grp=? AND uid=?', room, uid)); }
async function blockedEither(a, b) { return !!(await one('SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)', a, b, b, a)); }
export async function groupsFor(uid) {
  const groups = await all('SELECT g.id,g.name,g.owner FROM group_dms g JOIN group_members m ON m.grp=g.id WHERE m.uid=? ORDER BY g.time DESC', uid);
  for (const g of groups) g.members = await all('SELECT u.handle,u.label FROM group_members m JOIN users u ON u.id=m.uid WHERE m.grp=? ORDER BY u.handle', g.id);
  return groups;
}
async function botNote(room, text) {
  await run('INSERT INTO msgs VALUES(?,?,?,?,?,?,?)', randomUUID(), room, 'goop-bot', 'Goop', text, Date.now(), 'note-' + randomUUID());
}
async function memberByHandle(handle) {
  const h = str(String(handle || '').replace(/^@/, ''), 40);
  const user = await one('SELECT id,handle,label FROM users WHERE handle=?', h);
  if (!user) fail(404, 'No member called @' + h + '.');
  return user;
}
async function groupCreate(u, d) {
  rate('group-create:' + u.id, 10, 3600000);
  const name = clean(d.name || 'Group chat', 'message', 40);
  const list = Array.isArray(d.members) ? [...new Set(d.members.map(x => String(x || '').replace(/^@/, '').toLowerCase()).filter(Boolean))] : [];
  if (list.length < 1) fail(400, 'Add at least one other person.');
  if (list.length > GROUP_MAX - 1) fail(400, 'A group can have up to ' + GROUP_MAX + ' people, including you.');
  const people = [];
  for (const h of list) {
    const p = await memberByHandle(h);
    if (p.id === u.id) continue;
    if (await blockedEither(u.id, p.id)) fail(403, 'You cannot add @' + p.handle + '.');
    people.push(p);
  }
  if (!people.length) fail(400, 'Add at least one other person.');
  const id = 'grp-' + randomUUID();
  await run('INSERT INTO group_dms(id,name,owner,time) VALUES(?,?,?,?)', id, name, u.id, Date.now());
  for (const p of [{ id: u.id }, ...people]) await run('INSERT OR IGNORE INTO group_members(grp,uid,time) VALUES(?,?,?)', id, p.id, Date.now());
  await botNote(id, '@' + u.handle + ' started the group with ' + people.map(p => '@' + p.handle).join(', ') + '.');
  return { id, name };
}
async function needGroup(u, d) {
  const id = str(d.id, 60);
  const g = await one('SELECT id,name,owner FROM group_dms WHERE id=?', id);
  if (!g || !await inGroup(id, u.id)) fail(404, 'Group not found.');
  return g;
}
async function groupAdd(u, d) {
  rate('group-add:' + u.id, 30, 3600000);
  const g = await needGroup(u, d), p = await memberByHandle(d.handle);
  if (await inGroup(g.id, p.id)) return { ok: true, already: true };
  const count = Number((await one('SELECT count(*) AS n FROM group_members WHERE grp=?', g.id)).n);
  if (count >= GROUP_MAX) fail(400, 'This group is full (' + GROUP_MAX + ' people).');
  const members = await all('SELECT uid FROM group_members WHERE grp=?', g.id);
  for (const m of members) if (await blockedEither(m.uid, p.id)) fail(403, 'You cannot add @' + p.handle + ' to this group.');
  await run('INSERT INTO group_members(grp,uid,time) VALUES(?,?,?)', g.id, p.id, Date.now());
  await botNote(g.id, '@' + u.handle + ' added @' + p.handle + '.');
  return { ok: true };
}
async function groupLeave(u, d) {
  const g = await needGroup(u, d);
  await run('DELETE FROM group_members WHERE grp=? AND uid=?', g.id, u.id);
  const left = Number((await one('SELECT count(*) AS n FROM group_members WHERE grp=?', g.id)).n);
  if (!left) { await run('DELETE FROM msgs WHERE room=?', g.id); await run('DELETE FROM group_dms WHERE id=?', g.id); }
  else {
    if (g.owner === u.id) await run('UPDATE group_dms SET owner=(SELECT uid FROM group_members WHERE grp=? ORDER BY time LIMIT 1) WHERE id=?', g.id, g.id);
    await botNote(g.id, '@' + u.handle + ' left the group.');
  }
  return { ok: true };
}
async function groupRename(u, d) {
  rate('group-rename:' + u.id, 20, 3600000);
  const g = await needGroup(u, d), name = clean(d.name, 'message', 40);
  await run('UPDATE group_dms SET name=? WHERE id=?', name, g.id);
  await botNote(g.id, '@' + u.handle + ' renamed the group to "' + name + '".');
  return { ok: true };
}

// ---------- Channel categories ----------
export async function categories() {
  return Object.fromEntries((await all('SELECT room,category,pos FROM channel_categories')).map(r => [r.room, { name: r.category, pos: Number(r.pos) || 0 }]));
}
async function setCategory(u, d) {
  if (!permissions(u.staff || 0).modChannels) fail(403, 'Your staff rank cannot organize channels.');
  const room = str(d.room, 80);
  if (!await one("SELECT 1 FROM rooms WHERE id=? AND kind='text'", room)) fail(404, 'Channel not found.');
  const name = typeof d.category === 'string' ? d.category.trim() : '';
  if (!name) { await run('DELETE FROM channel_categories WHERE room=?', room); return { ok: true }; }
  const category = clean(name, 'message', 30), pos = Math.max(0, Math.min(99, Math.round(Number(d.pos) || 0)));
  await run('INSERT INTO channel_categories(room,category,pos) VALUES(?,?,?) ON CONFLICT(room) DO UPDATE SET category=excluded.category,pos=excluded.pos', room, category, pos);
  return { ok: true };
}

// ---------- Pings: unread DMs, group chats and @mentions ----------
async function pings(u) {
  const since = Date.now() - DAY;
  const rows = await all(`SELECT m.room,count(*) AS n,max(m.time) AS t,
      sum(CASE WHEN m.uid<>'goop-bot' AND instr(lower(m.text),lower(?))>0 THEN 1 ELSE 0 END) AS mentions
    FROM msgs m LEFT JOIN room_reads r ON r.uid=? AND r.room=m.room
    LEFT JOIN dms d ON d.id=m.room
    LEFT JOIN group_members g ON g.grp=m.room AND g.uid=?
    LEFT JOIN rooms c ON c.id=m.room AND c.kind='text'
    WHERE m.uid<>? AND m.time>COALESCE(r.seen,?) AND (d.a=? OR d.b=? OR g.uid IS NOT NULL OR c.id IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM blocks b WHERE b.owner=? AND b.target=m.uid)
      AND (c.id IS NULL OR ? OR NOT EXISTS(SELECT 1 FROM staff_rooms s WHERE s.room=m.room))
    GROUP BY m.room`, '@' + u.handle, u.id, u.id, u.id, since, u.id, u.id, u.id, permissions(u.staff || 0).modChannels ? 1 : 0);
  const out = [];
  for (const r of rows) {
    const dm = await one('SELECT 1 FROM dms WHERE id=?', r.room), group = !dm && await inGroup(r.room, u.id);
    const kind = dm ? 'dm' : group ? 'group' : 'text';
    const mentions = Number(r.mentions) || 0;
    if (kind === 'text' && !mentions) { out.push({ id: r.room, kind, unread: Number(r.n), mentions: 0 }); continue; }
    const last = await one(`SELECT id,label,text,time FROM msgs WHERE room=? AND uid<>? AND uid<>'goop-bot' ${kind === 'text' ? 'AND instr(lower(text),lower(?))>0' : 'AND ?=?'} ORDER BY time DESC LIMIT 1`,
      r.room, u.id, ...(kind === 'text' ? ['@' + u.handle] : [1, 1]));
    out.push({ id: r.room, kind, unread: Number(r.n), mentions, last: last && { id: last.id, label: last.label, text: preview(last.text) || 'Sent an attachment', time: last.time } });
  }
  return { rooms: out };
}

// ---------- Link previews (only public web pages; never the server's own network) ----------
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = ip.toLowerCase();
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateIp(mapped[1]);
  return x === '::' || x === '::1' || /^(fc|fd|fe[89ab]|ff)/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8');
}
function safeLookup(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some(a => privateIp(a.address))) return cb(Object.assign(Error('That address is not allowed.'), { code: 'EBLOCKED' }));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}
function checkUrl(value) {
  let u;
  try { u = new URL(value); } catch { fail(400, 'Invalid link.'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) fail(400, 'Only web links can have previews.');
  if (u.port && !['80', '443'].includes(u.port)) fail(400, 'Only web links can have previews.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) ? privateIp(host) : /(^|\.)(localhost|local|internal|lan|home|arpa)$/i.test(host)) fail(400, 'That address is not allowed.');
  return u;
}
function getPage(u, hops = 0) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', lookup: safeLookup, timeout: 6000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GoopLinkPreview/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops >= 3) return reject(Error('Too many redirects.'));
        try { return resolve(getPage(checkUrl(new URL(res.headers.location, u).href), hops + 1)); } catch (e) { return reject(e); }
      }
      if (res.statusCode !== 200) { res.resume(); return reject(Error('HTTP ' + res.statusCode)); }
      if (!/html/i.test(String(res.headers['content-type'] || ''))) { res.resume(); return resolve({ url: u, html: '' }); }
      let size = 0; const chunks = [];
      res.on('data', c => { size += c.length; chunks.push(c); if (size > 400000) { res.destroy(); } });
      res.on('close', () => resolve({ url: u, html: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Error('Timed out.')));
    req.on('error', reject);
    req.end();
  });
}
const decode = s => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#39|nbsp);/gi, (m, e) => {
  e = e.toLowerCase();
  if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' }[e] || m;
}).replace(/\s+/g, ' ').trim();
function meta(html, names) {
  for (const name of names) {
    const re = new RegExp('<meta[^>]+(?:property|name)=["\']' + name.replace(/[:.]/g, '\\$&') + '["\'][^>]*>', 'i');
    const tag = html.match(re)?.[0];
    const content = tag && (tag.match(/content=["']([^"']*)["']/i) || tag.match(/content=([^\s>]+)/i))?.[1];
    if (content) return decode(content);
  }
  return '';
}
const previewCache = new Map();
async function linkPreview(u, d) {
  rate('preview:' + u.id, 40, 60000);
  const url = checkUrl(str(d.url, 2000));
  const key = url.href;
  const hit = previewCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.value;
  let value;
  try {
    const page = await getPage(url);
    const html = page.html.slice(0, 400000);
    const title = meta(html, ['og:title', 'twitter:title']) || decode(html.match(/<title[^>]*>([^<]{1,300})<\/title>/i)?.[1]);
    const description = meta(html, ['og:description', 'twitter:description', 'description']);
    let image = meta(html, ['og:image', 'og:image:url', 'twitter:image']);
    try { image = image ? new URL(image, page.url).href : ''; if (!/^https?:/i.test(image)) image = ''; } catch { image = ''; }
    const site = meta(html, ['og:site_name']) || page.url.hostname.replace(/^www\./, '');
    value = title ? { url: page.url.href, title: title.slice(0, 160), description: description.slice(0, 300), image: image.slice(0, 1000), site: site.slice(0, 60) } : { none: true };
  } catch (e) {
    if (e.status) throw e;
    value = { none: true };
  }
  previewCache.set(key, { at: Date.now(), value });
  if (previewCache.size > 800) previewCache.delete(previewCache.keys().next().value);
  return value;
}

// ---------- GIF search (off until the owner sets TENOR_KEY or GIPHY_KEY on the server) ----------
const gifProvider = () => process.env.TENOR_KEY ? 'tenor' : process.env.GIPHY_KEY ? 'giphy' : '';
async function gifSearch(u, d) {
  rate('gif:' + u.id, 30, 60000);
  const q = str(d.q, 80), provider = gifProvider();
  if (!provider) fail(503, 'GIF search is not set up on this server yet.');
  const ctrl = AbortSignal.timeout(8000);
  if (provider === 'tenor') {
    const r = await fetch('https://tenor.googleapis.com/v2/search?' + new URLSearchParams({ q, key: process.env.TENOR_KEY, client_key: 'goop', limit: '24', media_filter: 'gif,tinygif', contentfilter: 'medium' }), { signal: ctrl });
    if (!r.ok) fail(502, 'GIF search failed (HTTP ' + r.status + ').');
    const j = await r.json();
    return { gifs: (j.results || []).map(g => ({ id: g.id, preview: g.media_formats?.tinygif?.url, url: g.media_formats?.gif?.url, width: g.media_formats?.tinygif?.dims?.[0], height: g.media_formats?.tinygif?.dims?.[1] })).filter(g => g.url && g.preview) };
  }
  const r = await fetch('https://api.giphy.com/v1/gifs/search?' + new URLSearchParams({ q, api_key: process.env.GIPHY_KEY, limit: '24', rating: 'pg-13' }), { signal: ctrl });
  if (!r.ok) fail(502, 'GIF search failed (HTTP ' + r.status + ').');
  const j = await r.json();
  return { gifs: (j.data || []).map(g => ({ id: g.id, preview: g.images?.fixed_width_small?.url, url: g.images?.downsized?.url || g.images?.original?.url, width: Number(g.images?.fixed_width_small?.width), height: Number(g.images?.fixed_width_small?.height) })).filter(g => g.url && g.preview) };
}

export async function plus4Get(action, u, thread) {
  if (/^audio\/[\w:-]{1,80}$/.test(action)) {
    const id = action.slice(6), msg = await one('SELECT room FROM msgs WHERE id=?', id);
    if (!msg) fail(404, 'Voice message unavailable.');
    await thread(msg.room, u);
    const a = await one('SELECT type,data,secs FROM msg_audio WHERE message_id=?', id);
    if (!a) fail(404, 'Voice message unavailable.');
    return { src: 'data:' + a.type + ';base64,' + a.data, secs: Number(a.secs) || 0 };
  }
  if (action === 'groups') return { groups: await groupsFor(u.id) };
  if (action === 'pings') return pings(u);
  if (action === 'gif-status') return { enabled: !!gifProvider(), provider: gifProvider() || null };
  if (action === 'channel-categories') return { categories: await categories() };
  return undefined;
}
export async function plus4Post(action, u, d) {
  if (action === 'group-create') return groupCreate(u, d);
  if (action === 'group-add') return groupAdd(u, d);
  if (action === 'group-leave') return groupLeave(u, d);
  if (action === 'group-rename') return groupRename(u, d);
  if (action === 'channel-category') return setCategory(u, d);
  if (action === 'link-preview') return linkPreview(u, d);
  if (action === 'gif-search') return gifSearch(u, d);
  return undefined;
}
