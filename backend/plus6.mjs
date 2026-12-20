// Goop owner tools and free media, part 6: feature switches and a maintenance banner, error reports from
// visitors' browsers, live stats (people online, top games, ad opens), a nightly check for dead games, and
// a small read-only lookup for free media (live radio, LibriVox audiobooks, Internet Archive films, podcasts).
//
// Public (no account):
//   GET  /api/site/config                        -> {features:{name:bool}, banner:{id,text,tone}|null}
//   POST /api/site/error {message,source,line,page,stack}   error report from a visitor's browser
//   POST /api/site/ping  {visitor, game?}        "I'm here", every two minutes while Goop is open
//   POST /api/site/ad    {kind:'open'}           an ad tab opened
//   GET  /api/site/media?kind=radio|books|book|films|podcasts|feed&q=|id=|url=
// Owner and staff, through the chat API:
//   GET  site-errors / live-stats / broken / site-config
//   POST site-config {features, banner} (owner) / site-errors-clear {hash?} / dead-check-run (owner)
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, rate, permissions } from './chat-policy.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
export const FEATURES = {
  chat: 'Chat', movies: 'Movies', music: 'Music', manga: 'Manga', sports: 'Sports', ai: 'Goop AI', school: 'School tools',
  onlineGames: 'Play a friend (online games)', voice: 'Voice rooms and voice messages', community: 'Community hub', media: 'Radio, audiobooks, classic movies and podcasts',
};

// ---------- Site config: feature switches and the maintenance banner ----------
let config = null;
async function loadConfig(inScope = false) {
  if (config) return config;
  let r = null;
  if (inScope) r = await one("SELECT value FROM site_settings WHERE key='config'");
  else await withStore(false, async () => { r = await one("SELECT value FROM site_settings WHERE key='config'"); });
  let c = {}; try { c = r ? JSON.parse(r.value) : {}; } catch {}
  config = { features: Object.fromEntries(Object.keys(FEATURES).map(k => [k, c.features?.[k] !== false])), banner: c.banner && c.banner.text ? c.banner : null };
  return config;
}
async function saveConfig(c) {
  await run("INSERT INTO site_settings(key,value) VALUES('config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(c));
  config = c;
}
function publicConfig(c) {
  const b = c.banner && (!c.banner.until || c.banner.until > Date.now()) ? { id: c.banner.id, text: c.banner.text, tone: c.banner.tone } : null;
  return { features: c.features, banner: b };
}

// ---------- Error reports ----------
const oneLine = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
async function errorReport(d, ip) {
  rate('site-error:' + ip, 20, 600000);
  const message = oneLine(d.message, 300);
  if (!message) fail(400, 'Nothing to report.');
  const source = oneLine(d.source, 200), line = Math.max(0, Math.min(1e7, Number(d.line) || 0)), page = oneLine(d.page, 60), stack = oneLine(d.stack, 1200), ua = oneLine(d.ua, 160);
  const hash = createHash('sha256').update(message + '|' + source + '|' + line).digest('hex').slice(0, 16), now = Date.now();
  await withStore(true, async () => {
    await run(`INSERT INTO site_errors(hash,message,source,line,page,stack,ua,count,first,last) VALUES(?,?,?,?,?,?,?,1,?,?)
      ON CONFLICT(hash) DO UPDATE SET count=count+1,last=excluded.last,page=excluded.page,ua=excluded.ua`, hash, message, source, line, page, stack, ua, now, now);
    const n = Number((await one('SELECT count(*) AS n FROM site_errors')).n);
    if (n > 500) await run('DELETE FROM site_errors WHERE hash IN (SELECT hash FROM site_errors ORDER BY last ASC LIMIT ?)', n - 500);
  });
  return { ok: true };
}

// ---------- Live stats: people online, samples, ad opens ----------
const visitors = new Map(); // visitor -> {seen, game}
const ONLINE_WINDOW = 5 * 60000;
function onlineNow() {
  const now = Date.now(); let n = 0; const games = new Map();
  for (const [k, v] of visitors) { if (now - v.seen > ONLINE_WINDOW) { visitors.delete(k); continue; } n++; if (v.game) games.set(v.game, (games.get(v.game) || 0) + 1); }
  return { n, games: [...games.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })) };
}
function ping(d, ip) {
  rate('site-ping:' + ip, 60, 600000);
  const v = typeof d.visitor === 'string' && /^v-[a-z0-9]{6,30}$/i.test(d.visitor) ? d.visitor : null;
  if (!v) fail(400, 'Invalid visitor.');
  if (!visitors.has(v) && visitors.size >= 50000) return { ok: true };
  visitors.set(v, { seen: Date.now(), game: d.game ? oneLine(d.game, 80) : null });
  return { ok: true };
}
async function sample() {
  const { n } = onlineNow(), t = Date.now();
  await withStore(true, async () => {
    await run('INSERT OR REPLACE INTO online_samples(t,n) VALUES(?,?)', Math.floor(t / 300000) * 300000, n);
    await run('DELETE FROM online_samples WHERE t<?', t - 2 * DAY);
  }).catch(() => {});
}
async function adEvent(d, ip) {
  rate('site-ad:' + ip, 30, 600000);
  const kind = d.kind === 'blocked' ? 'blocked' : 'open';
  await withStore(true, async () => {
    await run('INSERT INTO ad_events(day,kind,n) VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE SET n=n+1', today(), kind);
    await run('DELETE FROM ad_events WHERE day<?', today() - 60);
  });
  return { ok: true };
}
async function liveStats() {
  const on = onlineNow();
  const samples = (await all('SELECT t,n FROM online_samples WHERE t>=? ORDER BY t', Date.now() - DAY)).map(r => [Number(r.t), Number(r.n)]);
  let topToday = [];
  try { topToday = (await all('SELECT source,name,sum(plays) AS n FROM game_plays WHERE day=? GROUP BY source,name ORDER BY n DESC LIMIT 10', today())).map(r => ({ source: r.source, name: r.name, plays: Number(r.n) })); } catch {}
  const ads = await all('SELECT day,kind,n FROM ad_events WHERE day>=? ORDER BY day', today() - 13);
  const adDays = Array.from({ length: 14 }, (_, i) => { const day = today() - 13 + i; return { date: new Date(day * DAY).toISOString().slice(0, 10), open: 0, blocked: 0, day }; });
  for (const r of ads) { const x = adDays[Number(r.day) - (today() - 13)]; if (x) x[r.kind] = Number(r.n); }
  return { online: on.n, playingNow: on.games, samples, topToday, ads: adDays.map(({ day, ...x }) => x) };
}

// ---------- Nightly dead-game check ----------
// Reads each catalog list from GitHub and asks for every game file. A game whose file is missing two
// nights in a row is hidden for everyone (it comes back by itself when its file does).
const CATALOGS = { ugs: ['gmshelf', 'ugs', 'ugs.json'], truffled: ['gmshelf', 'truffled', 'truffled.json'], ckv: ['gmshelf', 'ckv', 'ckv.json'], fourgames: ['electricxmaxx', 'mathassignments', 'math.json'] };
const RAW = () => String(process.env.GOOP_RAW_BASE || 'https://raw.githubusercontent.com').replace(/\/$/, '');
let checking = null;
const encPath = p => p.replace(/^\//, '').split('/').map(s => { let n = s; try { n = decodeURIComponent(s.replace(/%(?![0-9a-f]{2})/gi, '%25')); } catch {} return encodeURIComponent(n); }).join('/');
async function checkOne(url) {
  for (let i = 0; i < 2; i++) {
    try { const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) }); if (r.status === 404) return false; if (r.ok) return true; } catch {}
    await new Promise(res => setTimeout(res, 1500));
  }
  return null; // unknown: GitHub busy or offline, so leave it as it was
}
export async function deadCheck() {
  if (checking) return checking;
  checking = (async () => {
    const started = Date.now(); let checked = 0, dead = 0;
    for (const [key, [owner, repo, file]] of Object.entries(CATALOGS)) {
      let list = [];
      try { const r = await fetch(RAW() + '/' + owner + '/' + repo + '/main/' + file, { signal: AbortSignal.timeout(25000) }); if (!r.ok) continue; const d = await r.json(); list = Array.isArray(d) ? d : (d?.games || d?.items || []); } catch { continue; }
      const games = list.map(g => ({ name: String(g?.name ?? g?.title ?? '').trim(), url: typeof g?.url === 'string' ? g.url.trim() : '' })).filter(g => g.name && g.url && !/^https?:|^\/\//i.test(g.url)).slice(0, 4000);
      for (let i = 0; i < games.length; i += 6) {
        await Promise.all(games.slice(i, i + 6).map(async g => {
          const ok = await checkOne(RAW() + '/' + owner + '/' + repo + '/main/' + encPath(g.url)); checked++;
          if (ok === null) return;
          await withStore(true, async () => {
            if (ok) await run('DELETE FROM dead_games WHERE source=? AND name=?', key, g.name);
            else { dead++; await run('INSERT INTO dead_games(source,name,fails,last) VALUES(?,?,1,?) ON CONFLICT(source,name) DO UPDATE SET fails=fails+1,last=excluded.last', key, g.name, Date.now()); }
          });
        }));
      }
    }
    const summary = { time: Date.now(), took: Date.now() - started, checked, missing: dead };
    await withStore(true, () => run("INSERT INTO site_settings(key,value) VALUES('dead-check',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(summary)));
    return summary;
  })().finally(() => { checking = null; });
  return checking;
}
export async function deadGames() {
  let rows = []; await withStore(false, async () => { rows = await all('SELECT source,name FROM dead_games WHERE fails>=2 LIMIT 3000'); });
  return rows.map(r => ({ source: r.source, name: r.name }));
}

// ---------- Free media lookup ----------
const UP = {
  radio: () => process.env.GOOP_RADIO_API || 'https://de1.api.radio-browser.info',
  librivox: () => process.env.GOOP_LIBRIVOX_API || 'https://librivox.org',
  archive: () => process.env.GOOP_ARCHIVE_API || 'https://archive.org',
  itunes: () => process.env.GOOP_ITUNES_API || 'https://itunes.apple.com',
};
const mediaCache = new Map();
async function getJson(url, ms = 12000) {
  const hit = mediaCache.get(url); if (hit && Date.now() - hit.at < 15 * 60000) return hit.data;
  const r = await fetch(url, { headers: { 'User-Agent': 'Goop/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) fail(502, 'That service answered HTTP ' + r.status + '.');
  const data = await r.json();
  if (mediaCache.size > 300) mediaCache.clear();
  mediaCache.set(url, { at: Date.now(), data }); return data;
}
const https_ = u => typeof u === 'string' && /^https:\/\//i.test(u) ? u : null;
const privateAddr = a => /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a) || a === '::1' || /^f[cd]|^fe80/i.test(a);
async function safeFeed(u) {
  let url; try { url = new URL(u); } catch { fail(400, 'That is not a feed address.'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(400, 'That is not a feed address.');
  if (!process.env.GOOP_FEED_ALLOW_LOCAL) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map(a => a.address);
    if (!addrs.length || addrs.some(privateAddr)) fail(400, 'That feed address is not allowed.');
  }
  const r = await fetch(url, { redirect: 'error', headers: { 'User-Agent': 'Goop/1.0' }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) fail(502, 'The feed answered HTTP ' + r.status + '.');
  const reader = r.body.getReader(); const parts = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 4e6) { reader.cancel(); fail(413, 'That feed is too big.'); } parts.push(value); }
  return Buffer.concat(parts).toString('utf8');
}
const tag = (xml, name) => { const m = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i')); return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim() : ''; };
function parseFeed(xml) {
  const head = xml.split(/<item[\s>]/i)[0];
  const image = (head.match(/<itunes:image[^>]+href="([^"]+)"/i) || [])[1] || tag(head.replace(/[\s\S]*?<image>/i, ''), 'url');
  const items = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].slice(0, 60).map(m => {
    const it = m[0], enc = (it.match(/<enclosure[^>]+url="([^"]+)"/i) || [])[1];
    return { title: tag(it, 'title').slice(0, 200), date: Date.parse(tag(it, 'pubDate')) || null, audio: https_(enc?.replace(/&amp;/g, '&')) || null, length: tag(it, 'itunes:duration').slice(0, 12) };
  }).filter(x => x.audio);
  return { title: tag(head, 'title').slice(0, 150), image: https_(image) || null, items };
}
async function media(q) {
  const kind = q.get('kind'), term = String(q.get('q') || '').trim().slice(0, 80), enc = encodeURIComponent(term);
  if (kind === 'radio') {
    const path = term ? '/json/stations/search?name=' + enc + '&limit=40&hidebroken=true&order=clickcount&reverse=true' : '/json/stations/topclick/40';
    const list = await getJson(UP.radio() + path);
    return { stations: (Array.isArray(list) ? list : []).map(s => ({ id: s.stationuuid, name: oneLine(s.name, 80), country: oneLine(s.country, 40), tags: oneLine(s.tags, 80), stream: https_(s.url_resolved) || https_(s.url), icon: https_(s.favicon) })).filter(s => s.stream).slice(0, 30) };
  }
  if (kind === 'books') {
    const d = await getJson(UP.librivox() + '/api/feed/audiobooks?format=json&limit=30&' + (term ? 'title=' + encodeURIComponent('^' + term) : 'since=' + Math.floor(Date.now() / 1000 - 90 * 86400)));
    return { books: (d.books || []).map(b => ({ id: String(b.id), title: oneLine(b.title, 150), author: (b.authors || []).map(a => [a.first_name, a.last_name].filter(Boolean).join(' ')).join(', ').slice(0, 100), time: b.totaltime || '' })) };
  }
  if (kind === 'book') {
    const id = String(q.get('id') || ''); if (!/^\d{1,8}$/.test(id)) fail(400, 'Pick a book.');
    const d = await getJson(UP.librivox() + '/api/feed/audiobooks?format=json&extended=1&id=' + id);
    const b = (d.books || [])[0]; if (!b) fail(404, 'Book not found.');
    return { title: oneLine(b.title, 150), sections: (b.sections || []).map(s => ({ title: oneLine(s.title, 150), audio: https_(String(s.listen_url || '').replace(/^http:/, 'https:')), time: s.playtime })).filter(s => s.audio) };
  }
  if (kind === 'films') {
    const query = 'collection:(feature_films) AND mediatype:(movies)' + (term ? ' AND title:(' + term.replace(/[^\w\s'-]/g, ' ') + ')' : '');
    const d = await getJson(UP.archive() + '/advancedsearch.php?q=' + encodeURIComponent(query) + '&fl[]=identifier&fl[]=title&fl[]=year&sort[]=downloads+desc&rows=40&output=json');
    return { films: (d.response?.docs || []).map(f => ({ id: oneLine(f.identifier, 100), title: oneLine(f.title, 150), year: oneLine(f.year, 8) })).filter(f => /^[\w.-]+$/.test(f.id)) };
  }
  if (kind === 'podcasts') {
    if (!term) fail(400, 'Type a podcast name.');
    const d = await getJson(UP.itunes() + '/search?media=podcast&limit=20&term=' + enc);
    return { podcasts: (d.results || []).map(p => ({ title: oneLine(p.collectionName, 150), author: oneLine(p.artistName, 100), feed: oneLine(p.feedUrl, 500), image: https_(p.artworkUrl100) })).filter(p => p.feed) };
  }
  if (kind === 'feed') {
    const url = String(q.get('url') || '');
    const hit = mediaCache.get('feed:' + url); if (hit && Date.now() - hit.at < 30 * 60000) return hit.data;
    const data = parseFeed(await safeFeed(url)); mediaCache.set('feed:' + url, { at: Date.now(), data }); return data;
  }
  fail(400, 'Unknown kind.');
}

// ---------- Gateway routes ----------
const ipOf = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
async function readBody(req, limit = 8192) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) fail(413, 'Request too large.'); parts.push(c); }
  try { const d = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (d && typeof d === 'object') return d; } catch {}
  fail(400, 'Use JSON.');
}
const send = (res, status, body, cache) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache || 'no-store' }); res.end(JSON.stringify(body)); };
export async function site(req, res, pathname) {
  try {
    const action = pathname.slice('/api/site/'.length), ip = ipOf(req);
    if (action === 'config') return send(res, 200, publicConfig(await loadConfig()), 'public, max-age=30');
    if (action === 'media') { rate('site-media:' + ip, 60, 60000); return send(res, 200, await media(new URL(req.url, 'http://x').searchParams), 'public, max-age=300'); }
    if (req.method !== 'POST') fail(405, 'Method not allowed.');
    const d = await readBody(req);
    if (action === 'error') return send(res, 200, await errorReport(d, ip));
    if (action === 'ping') return send(res, 200, ping(d, ip));
    if (action === 'ad') return send(res, 200, await adEvent(d, ip));
    fail(404, 'Not found.');
  } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong.' }); }
}

// ---------- Owner and staff actions (chat API) ----------
let statusFn = () => ({});
export function setSiteStatus(fn) { statusFn = fn; }
export const siteStatus = () => statusFn();
const staffSees = u => !!permissions(u.staff || 0).reports || u.admin;
export async function plus6Get(action, u) {
  if (!['site-errors', 'live-stats', 'broken', 'site-config'].includes(action)) return undefined;
  if (!staffSees(u)) fail(403, 'Staff only.');
  if (action === 'site-config') return { ...(await loadConfig(true)), names: FEATURES };
  if (action === 'site-errors') return { errors: (await all('SELECT hash,message,source,line,page,stack,ua,count,first,last FROM site_errors ORDER BY last DESC LIMIT 100')).map(r => ({ ...r, line: Number(r.line), count: Number(r.count), first: Number(r.first), last: Number(r.last) })) };
  if (action === 'live-stats') return liveStats();
  // What's broken: dead games, games players report, services, recent errors and the ads setup.
  const dead = (await all('SELECT source,name,fails,last FROM dead_games WHERE fails>=2 ORDER BY last DESC LIMIT 200')).map(r => ({ source: r.source, name: r.name, nights: Number(r.fails), last: Number(r.last) }));
  let reported = []; try { reported = (await all('SELECT source,name,count(*) AS n FROM game_broken WHERE day>=? GROUP BY source,name HAVING count(*)>=2 ORDER BY n DESC LIMIT 50', today() - 30)).map(r => ({ source: r.source, name: r.name, reports: Number(r.n) })); } catch {}
  let gameReports = []; try { gameReports = (await all('SELECT title,source,count(*) AS n FROM game_reports GROUP BY title,source ORDER BY n DESC LIMIT 30')).map(r => ({ name: r.title, source: r.source, reports: Number(r.n) })); } catch {}
  const errors = (await all('SELECT message,page,count,last FROM site_errors WHERE last>=? ORDER BY count DESC LIMIT 10', Date.now() - DAY)).map(r => ({ message: r.message, page: r.page, count: Number(r.count), last: Number(r.last) }));
  const check = await one("SELECT value FROM site_settings WHERE key='dead-check'"); let lastCheck = null; try { lastCheck = check ? JSON.parse(check.value) : null; } catch {}
  const adsToday = await all('SELECT kind,n FROM ad_events WHERE day=?', today());
  const ads = { configured: !!(process.env.GOOP_AD_LINK || process.env.GOOP_AD_SOCIAL_BAR || process.env.GOOP_AD_POPUNDER || process.env.GOOP_AD_SITES), opensToday: Number(adsToday.find(r => r.kind === 'open')?.n || 0) };
  return { dead, reported, gameReports, errors, services: statusFn().services || {}, lastCheck, checking: !!checking, ads, features: (await loadConfig(true)).features };
}
export async function plus6Post(action, u, d) {
  if (!['site-config', 'site-errors-clear', 'dead-check-run'].includes(action)) return undefined;
  if (action === 'site-errors-clear') {
    if (!staffSees(u)) fail(403, 'Staff only.');
    if (typeof d.hash === 'string' && /^[a-f0-9]{16}$/.test(d.hash)) await run('DELETE FROM site_errors WHERE hash=?', d.hash); else await run('DELETE FROM site_errors');
    return { ok: true };
  }
  if (!u.admin) fail(403, 'Only the owner can change this.');
  if (action === 'dead-check-run') { if (!checking) void deadCheck().catch(() => {}); return { started: true }; }
  return updateConfig(d);
}
// Changes feature switches and/or the banner (also used by scheduled changes). Call inside a store.
export async function updateConfig(d) {
  const cur = await loadConfig(true);
  const features = { ...cur.features };
  if (d.features && typeof d.features === 'object') for (const k of Object.keys(FEATURES)) if (typeof d.features[k] === 'boolean') features[k] = d.features[k];
  let banner = cur.banner;
  if ('banner' in d) {
    if (!d.banner || !String(d.banner.text || '').trim()) banner = null;
    else {
      const text = oneLine(d.banner.text, 240), hours = Math.max(0, Math.min(24 * 30, Number(d.banner.hours) || 0));
      banner = { id: createHash('sha256').update(text + Date.now()).digest('hex').slice(0, 10), text, tone: ['info', 'warn', 'down'].includes(d.banner.tone) ? d.banner.tone : 'info', until: hours ? Date.now() + hours * 3600000 : 0 };
    }
  }
  await saveConfig({ features, banner });
  return publicConfig(config);
}

// Samples every 5 minutes; the dead-game check once a night (when GOOP_DEAD_CHECK is not "off").
export function startSite() {
  setInterval(() => void sample(), 5 * 60000).unref();
  if (String(process.env.GOOP_DEAD_CHECK || '').toLowerCase() === 'off') return;
  setInterval(async () => {
    try {
      let last = null; await withStore(false, async () => { const r = await one("SELECT value FROM site_settings WHERE key='dead-check'"); last = r ? JSON.parse(r.value) : null; });
      const h = new Date().getUTCHours();
      if ((!last || Date.now() - last.time > 20 * 3600000) && h >= 8 && h <= 11) await deadCheck();
    } catch {}
  }, 30 * 60000).unref();
}
export const _test = { parseFeed, onlineNow, visitors };
