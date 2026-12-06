// Data sent to visitors, by part of Goop and by domain, for the staff dashboard's usage meter.
// Counted in memory and saved to the chat database every few minutes.
import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { withStore, one, all, run } from './chat-store.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
const pending = new Map();   // "kind|host" -> {kind, host, bytes, requests}
let blocked = new Set(), blockedAt = 0;

const cleanHost = h => String(h || '').toLowerCase().replace(/:\d+$/, '').slice(0, 253);
export function kindOf(pathname) {
  if (pathname.startsWith('/movies/')) return 'movies';
  if (pathname.startsWith('/music/')) return 'music';
  if (pathname.startsWith('/manga/')) return 'manga';
  if (pathname.startsWith('/api/chat/')) return 'chat';
  if (pathname.startsWith('/gh/') || pathname.startsWith('/api/')) return 'games and other';
  return 'page';
}
export function record(kind, host, bytes, requests = 1) {
  if (!bytes && !requests) return;
  const h = cleanHost(host) || 'unknown', key = kind + '|' + h;
  const p = pending.get(key) || { kind, host: h, bytes: 0, requests: 0 };
  p.bytes += bytes; p.requests += requests; pending.set(key, p);
}
// Count one HTTP response: what the socket sent between now and when the response ends.
export function track(req, res, pathname) {
  const sock = req.socket, start = sock.bytesWritten;
  res.once('close', () => record(kindOf(pathname), req.headers.host, Math.max(0, sock.bytesWritten - start)));
}
// Count a long-lived connection (Goop's Wisp) when it closes.
export function trackSocket(kind, req, socket) {
  socket.once('close', () => record(kind, req.headers.host, socket.bytesWritten || 0));
}

let ready = null;
function ensure() {
  ready ||= withStore(true, async () => {
    await run('CREATE TABLE IF NOT EXISTS usage_bytes(day INTEGER NOT NULL, kind TEXT NOT NULL, host TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,kind,host))');
  }).catch(e => { ready = null; throw e; });
  return ready;
}
export async function flush() {
  if (!pending.size) return;
  const rows = [...pending.values()]; pending.clear();
  try {
    await ensure();
    await withStore(true, async () => {
      for (const r of rows) await run(`INSERT INTO usage_bytes(day,kind,host,bytes,requests) VALUES(?,?,?,?,?)
        ON CONFLICT(day,kind,host) DO UPDATE SET bytes=bytes+excluded.bytes, requests=requests+excluded.requests`, today(), r.kind, r.host, r.bytes, r.requests);
      await run('DELETE FROM usage_bytes WHERE day<?', today() - 62);
    });
  } catch (e) { for (const r of rows) record(r.kind, r.host, r.bytes, r.requests); console.error('Usage counts not saved:', e.message); }
}
setInterval(() => void flush(), 5 * 60000).unref();
// On shutdown (docker stop, or Restart gateway in the dashboard), save the counts, but never wait more than 3 seconds.
process.once('SIGTERM', () => { setTimeout(() => process.exit(0), 3000).unref(); void flush().finally(() => process.exit(0)); });

// Blocked domains: requests for them get a short refusal, and they get no HTTPS certificate.
export async function blockedDomains() {
  if (Date.now() - blockedAt > 60000) {
    blockedAt = Date.now();
    try {
      await withStore(false, async () => {
        const r = await one("SELECT value FROM site_settings WHERE key='blocked-domains'");
        blocked = new Set(r ? JSON.parse(r.value) : []);
      });
    } catch {}
  }
  return blocked;
}
export const isBlocked = async host => (await blockedDomains()).has(cleanHost(host));
export function forgetBlockedCache() { blockedAt = 0; }

// For the staff dashboard (runs inside a chat request, so the store is already open).
export async function usageSummary() {
  const day = today(), monthStart = Math.floor(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) / DAY);
  let byKind = [], byHost = [];
  try {
    byKind = await all('SELECT kind, sum(CASE WHEN day=? THEN bytes ELSE 0 END) AS today, sum(CASE WHEN day>=? THEN bytes ELSE 0 END) AS month FROM usage_bytes GROUP BY kind ORDER BY month DESC', day, monthStart);
    byHost = await all('SELECT host, sum(bytes) AS bytes, sum(requests) AS requests, max(day) AS last FROM usage_bytes WHERE day>=? GROUP BY host ORDER BY bytes DESC LIMIT 50', day - 30);
  } catch {}
  const n = v => Number(v || 0);
  // Counts not saved yet (they are saved every few minutes) are added here.
  for (const p of pending.values()) {
    let k = byKind.find(r => r.kind === p.kind); if (!k) byKind.push(k = { kind: p.kind, today: 0, month: 0 });
    k.today = n(k.today) + p.bytes; k.month = n(k.month) + p.bytes;
    let h = byHost.find(r => r.host === p.host); if (!h) byHost.push(h = { host: p.host, bytes: 0, requests: 0, last: day });
    h.bytes = n(h.bytes) + p.bytes; h.requests = n(h.requests) + p.requests; h.last = day;
  }
  byKind.sort((a, b) => n(b.month) - n(a.month)); byHost.sort((a, b) => n(b.bytes) - n(a.bytes));
  const monthBytes = byKind.reduce((s, r) => s + n(r.month), 0);
  return {
    usage: { kinds: byKind.map(r => ({ kind: r.kind, today: n(r.today), month: n(r.month) })), monthBytes,
      // Rough: Google's internet data from North America is about $0.12 per GB after the first 1 GB each month.
      estimate: Math.max(0, monthBytes / 1e9 - 1) * 0.12 },
    domains: byHost.map(r => ({ host: r.host, bytes: n(r.bytes), requests: n(r.requests), last: n(r.last) * DAY, blocked: blocked.has(r.host) })),
  };
}
export async function health() {
  let disk = null;
  try { const s = await statfs('/'); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch {}
  return { memory: { total: os.totalmem(), free: os.freemem() }, disk, load: os.loadavg()[0], cpus: os.cpus().length,
    serverUptime: os.uptime(), gatewayUptime: process.uptime(), node: process.version };
}

// Every domain that has served Goop recently, still points at this server and isn't blocked.
// Goop's GitHub workflow copies this list to gateways.json, so copies of Goop can switch to
// another address when a network blocks one.
let gatewaysCache = { at: 0, list: [] };
export async function gatewayList() {
  if (Date.now() - gatewaysCache.at < 10 * 60000) return gatewaysCache.list;
  const own = String(process.env.GOOP_PUBLIC_IP || '').trim();
  let hosts = [];
  try {
    await flush();
    await withStore(false, async () => {
      hosts = (await all('SELECT host, sum(requests) AS n FROM usage_bytes WHERE day>=? GROUP BY host ORDER BY n DESC LIMIT 60', today() - 30)).map(r => r.host);
    });
  } catch {}
  const blockedNow = await blockedDomains();
  const list = [];
  for (const host of hosts) {
    if (list.length >= 25) break;
    if (!/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(host) || blockedNow.has(host)) continue;
    if (own) { try { if (!(await lookup(host, { all: true, family: 4 })).some(a => a.address === own)) continue; } catch { continue; } }
    list.push('https://' + host);
  }
  gatewaysCache = { at: Date.now(), list };
  return list;
}
