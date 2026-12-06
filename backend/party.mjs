// Watch parties: one person hosts a movie or episode, others follow along.
//
//   POST /api/party            body {"media":{...}}           -> {"id","hostKey"}
//   POST /api/party/<id>       body {"hostKey","t","playing"} -> 204   (the host, every few seconds)
//   GET  /api/party                                         -> {"parties":[...]}  parties the host chose to list
//   GET  /api/party/<id>?after=N                              -> {"media","t","playing","at","messages","reactions","seq"}
//   POST /api/party/<id>/say   body {"name","text"}           -> 204   party chat, through the chat word filter
//   POST /api/party/<id>/react body {"emoji"}                  -> 204   floating reactions
//
// Parties live only in memory: a gateway restart ends them, and they expire after 4 idle hours.
import { randomBytes } from 'node:crypto';
import { clean, rate } from './chat-policy.mjs';

const REACTIONS = ['😂','😮','😍','👏','🔥','😢','💀','👍'];

const parties = new Map();
const IDLE = 4 * 3600000, MAX = 500;
const id = () => randomBytes(6).toString('base64url');

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data === undefined ? '' : JSON.stringify(data));
}
async function body(req) {
  let size = 0; const parts = [];
  for await (const part of req) { size += part.length; if (size > 2048) throw Object.assign(Error('Request too large.'), { status: 413 }); parts.push(part); }
  try { const d = JSON.parse(Buffer.concat(parts).toString()); if (d && typeof d === 'object' && !Array.isArray(d)) return d; } catch {}
  throw Object.assign(Error('Use JSON.'), { status: 400 });
}
// Only what a follower needs to open the same title: no free text beyond a short title.
function cleanMedia(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.type === 'music') {
    // A listening party: everyone plays the same YouTube video in Goop Music.
    if (typeof m.id !== 'string' || !/^[\w-]{11}$/.test(m.id)) return null;
    const text = v => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : '';
    return { type: 'music', id: m.id, title: text(m.title), artist: text(m.artist) };
  }
  const type = m.type === 'tv' ? 'tv' : m.type === 'movie' ? 'movie' : null;
  const tmdb = Number(m.id), season = Number(m.season || 0), episode = Number(m.episode || 0);
  if (!type || !Number.isSafeInteger(tmdb) || tmdb < 1) return null;
  if (type === 'tv' && !(Number.isInteger(season) && season >= 0 && Number.isInteger(episode) && episode >= 1)) return null;
  const title = typeof m.title === 'string' ? m.title.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) : '';
  return { type, id: tmdb, ...(type === 'tv' ? { season, episode } : {}), title };
}
setInterval(() => { const now = Date.now(); for (const [k, p] of parties) if (now - p.touched > IDLE) parties.delete(k); }, 600000).unref();

export async function party(req, res, pathname) {
  try {
    if (pathname === '/api/party' && req.method === 'GET') {
      const now = Date.now();
      const list = [...parties].filter(([, p]) => p.listed && now - p.at < 2 * 60000).slice(-30)
        .map(([key, p]) => ({ id: key, title: p.media.title, type: p.media.type, season: p.media.season, episode: p.media.episode, host: p.host, playing: p.playing }));
      return send(res, 200, { parties: list });
    }
    if (pathname === '/api/party' && req.method === 'POST') {
      const created = await body(req);
      const media = cleanMedia(created.media);
      if (!media) return send(res, 400, { error: 'Pick a movie or episode first.' });
      if (parties.size >= MAX) return send(res, 503, { error: 'Too many watch parties right now. Try again later.' });
      let host = 'Someone';
      if (created.listed && created.host) { try { host = clean(String(created.host), 'name', 20); } catch { host = 'Someone'; } }
      const party = { media, t: 0, playing: false, at: Date.now(), touched: Date.now(), hostKey: randomBytes(16).toString('hex'), messages: [], reactions: [], seq: 0,
        listed: created.listed === true, host };
      const key = id(); parties.set(key, party);
      return send(res, 200, { id: key, hostKey: party.hostKey });
    }
    const m = pathname.match(/^\/api\/party\/([A-Za-z0-9_-]{8})(\/say|\/react)?$/);
    const p = m && parties.get(m[1]);
    if (!p) return send(res, 404, { error: 'This watch party has ended.' });
    const who = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
    if (m[2] && req.method === 'POST') {
      const d = await body(req);
      if (m[2] === '/say') {
        rate('party-say:' + who, 15);
        const name = clean(d.name, 'name', 20), text = clean(d.text, 'message', 200);
        p.messages.push({ seq: ++p.seq, name, text, time: Date.now() });
        if (p.messages.length > 60) p.messages.shift();
      } else {
        rate('party-react:' + who, 40);
        if (!REACTIONS.includes(d.emoji)) return send(res, 400, { error: 'Pick one of the reaction emoji.' });
        p.reactions.push({ seq: ++p.seq, emoji: d.emoji, time: Date.now() });
        if (p.reactions.length > 40) p.reactions.shift();
      }
      p.touched = Date.now();
      return send(res, 204);
    }
    if (req.method === 'GET') {
      p.touched = Date.now();
      const after = Number(new URL(req.url, 'http://x').searchParams.get('after')) || 0, recent = Date.now() - 10000;
      return send(res, 200, { media: p.media, t: p.t, playing: p.playing, at: p.at, seq: p.seq,
        messages: p.messages.filter(x => x.seq > after), reactions: p.reactions.filter(x => x.seq > after && x.time > recent) });
    }
    if (m[2]) return send(res, 405, { error: 'Method not allowed.' });
    if (req.method === 'POST') {
      const d = await body(req);
      if (d.hostKey !== p.hostKey) return send(res, 403, { error: 'Only the host controls the party.' });
      if (typeof d.t !== 'number' || !Number.isFinite(d.t) || d.t < 0 || d.t > 86400) return send(res, 400, { error: 'Bad time.' });
      const media = d.media ? cleanMedia(d.media) : null;
      if (media) p.media = media;
      Object.assign(p, { t: d.t, playing: d.playing === true, at: Date.now(), touched: Date.now() });
      return send(res, 204);
    }
    return send(res, 405, { error: 'Method not allowed.' });
  } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'Watch party failed.' }); }
}
