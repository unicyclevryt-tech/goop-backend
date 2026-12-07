// Sports: live scores, schedules, standings and news for major leagues.
// Data comes from ESPN's public JSON (no key needed). The gateway trims it down and caches it,
// so every visitor shares one upstream request per league instead of each downloading ~1 MB.
//
//   GET /api/sports/leagues
//   GET /api/sports/<league>/scoreboard[?dates=YYYYMMDD]
//   GET /api/sports/<league>/news
//   GET /api/sports/<league>/standings
//
// GOOP_SPORTS_UPSTREAM can point somewhere else (the tests use a local fake).

export const LEAGUES = {
  nfl: ['NFL', 'football', 'nfl', '🏈'],
  nba: ['NBA', 'basketball', 'nba', '🏀'],
  wnba: ['WNBA', 'basketball', 'wnba', '🏀'],
  mlb: ['MLB', 'baseball', 'mlb', '⚾'],
  nhl: ['NHL', 'hockey', 'nhl', '🏒'],
  ncaaf: ['College football', 'football', 'college-football', '🏈'],
  ncaab: ['College basketball', 'basketball', 'mens-college-basketball', '🏀'],
  mls: ['MLS', 'soccer', 'usa.1', '⚽'],
  epl: ['Premier League', 'soccer', 'eng.1', '⚽'],
  laliga: ['La Liga', 'soccer', 'esp.1', '⚽'],
  ucl: ['Champions League', 'soccer', 'uefa.champions', '⚽'],
  f1: ['Formula 1', 'racing', 'f1', '🏎️'],
};
const TTL = { scoreboard: Number(process.env.GOOP_SPORTS_SCOREBOARD_TTL) || 30e3, news: 10 * 60e3, standings: 30 * 60e3 };
const cache = new Map();

export const upstream = () => (process.env.GOOP_SPORTS_UPSTREAM || 'https://site.api.espn.com').replace(/\/$/, '');
const str = (v, n = 200) => (v == null ? '' : String(v)).slice(0, n);
const httpsUrl = v => (/^https:\/\//.test(String(v || '')) ? str(v, 500) : '');

function send(res, status, data, maxAge = 0) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
  });
  res.end(JSON.stringify(data));
}

export async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10e3);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw Object.assign(Error('Sports data is unavailable right now (' + r.status + ').'), { status: 502 });
    return await r.json();
  } catch (e) {
    if (e.status) throw e;
    throw Object.assign(Error('Sports data is unavailable right now.'), { status: 502 });
  } finally { clearTimeout(timer); }
}

function side(c) {
  const t = c?.team || c?.athlete || {};
  return {
    name: str(t.displayName || t.shortDisplayName || t.fullName),
    abbr: str(t.abbreviation || t.shortName || '', 12),
    nick: str(t.name || t.shortDisplayName || '', 40),
    logo: httpsUrl(t.logo || t.logos?.[0]?.href || t.flag?.href),
    color: /^[0-9a-f]{6}$/i.test(t.color || '') ? t.color : '',
    score: c?.score == null ? '' : str(typeof c.score === 'object' ? c.score.displayValue : c.score, 12),
    record: str(c?.records?.[0]?.summary, 20),
    winner: !!c?.winner,
  };
}

export function trimScoreboard(data) {
  const games = [];
  for (const e of data?.events || []) {
    const comp = e.competitions?.[0] || {};
    const cs = comp.competitors || [];
    const st = e.status?.type || comp.status?.type || {};
    const g = {
      id: str(e.id, 30), date: str(e.date, 40), name: str(e.name || e.shortName),
      state: ['pre', 'in', 'post'].includes(st.state) ? st.state : 'pre',
      detail: str(st.shortDetail || st.detail || st.description, 80),
      venue: str(comp.venue?.fullName, 120),
      tv: str((comp.broadcasts || []).flatMap(b => b.names || []).join(', '), 80),
      link: httpsUrl((e.links || []).find(l => (l.rel || []).includes('summary'))?.href || e.links?.[0]?.href),
    };
    if (cs.length === 2 && cs.some(c => c.homeAway)) {
      g.home = side(cs.find(c => c.homeAway === 'home') || cs[0]);
      g.away = side(cs.find(c => c.homeAway === 'away') || cs[1]);
    } else {
      // Races and tournaments: list the leaders instead of home/away.
      g.field = cs.slice().sort((a, b) => (a.order || 99) - (b.order || 99)).slice(0, 10).map(side);
    }
    games.push(g);
  }
  games.sort((a, b) => ({ in: 0, pre: 1, post: 2 }[a.state] - { in: 0, pre: 1, post: 2 }[b.state]) || a.date.localeCompare(b.date));
  return { day: str(data?.day?.date, 20), games };
}

export function trimNews(data) {
  return {
    articles: (data?.articles || []).slice(0, 20).map(a => ({
      headline: str(a.headline, 200), description: str(a.description, 400), published: str(a.published, 40),
      link: httpsUrl(a.links?.web?.href), image: httpsUrl(a.images?.[0]?.url),
    })).filter(a => a.headline),
  };
}

const COLS = {
  soccer: ['gamesPlayed', 'wins', 'ties', 'losses', 'points', 'pointDifferential'],
  hockey: ['gamesPlayed', 'wins', 'losses', 'OTLosses', 'points', 'pointDifferential', 'streak'],
  football: ['wins', 'losses', 'ties', 'winPercent', 'pointDifferential', 'streak'],
  basketball: ['wins', 'losses', 'winPercent', 'gamesBehind', 'streak'],
  baseball: ['wins', 'losses', 'winPercent', 'gamesBehind', 'streak'],
  racing: ['championshipPts'],
};
const LABEL = { gamesPlayed: 'GP', wins: 'W', losses: 'L', ties: 'T', OTLosses: 'OTL', winPercent: 'PCT', gamesBehind: 'GB', points: 'PTS', pointDifferential: 'DIFF', streak: 'STRK', championshipPts: 'PTS' };
// Sports where the table is ordered by points rather than win %.
const BY_POINTS = new Set(['soccer', 'hockey', 'racing']);

export function trimStandings(data, sport = 'basketball') {
  const groups = [];
  const walk = (node, prefix) => {
    const name = str(node?.name || node?.abbreviation, 80);
    const entries = node?.standings?.entries;
    if (Array.isArray(entries) && entries.length) {
      const has = new Set(entries.flatMap(e => (e.stats || []).map(s => s.name)));
      const cols = (COLS[sport] || COLS.basketball).filter(c => has.has(c));
      const rows = entries.map(e => {
        const stat = Object.fromEntries((e.stats || []).map(s => [s.name, s]));
        return {
          team: str(e.team?.displayName || e.athlete?.displayName),
          logo: httpsUrl(e.team?.logos?.[0]?.href || e.athlete?.flag?.href),
          seed: Number(stat.playoffSeed?.value ?? stat.rank?.value) || 0,
          pts: BY_POINTS.has(sport) ? Number(stat.points?.value ?? stat.championshipPts?.value) || 0 : 0, pct: Number(stat.winPercent?.value) || 0,
          values: cols.map(c => str(stat[c]?.displayValue ?? '', 12)),
        };
      });
      // ESPN returns entries unsorted: use the seed/rank when given, otherwise points or win %.
      rows.sort((a, b) => (a.seed && b.seed ? a.seed - b.seed : 0) || b.pts - a.pts || b.pct - a.pct);
      groups.push({ name: prefix && name && !name.includes(prefix) ? prefix + ' · ' + name : name || prefix, cols: cols.map(c => LABEL[c]),
        rows: rows.slice(0, 40).map(({ team, logo, values }) => ({ team, logo, values })) });
    }
    for (const c of node?.children || []) walk(c, node === data ? '' : name);
  };
  walk(data, '');
  return { groups: groups.slice(0, 12) };
}


// ---- Watch: official live streams and highlights on YouTube ----
// Only channels run by the leagues, their broadcast partners and the teams themselves count, so fan
// "watch-along" and simulation streams (and anything pirated) never show up.
export const OFFICIAL = new Map(Object.entries({
  'UCDVYQ4Zhbm3S2dlz7P1GBDg': 'NFL', 'UC_1H9v258pXiyLDaW0R5exw': 'NFL Network', 'UCiio0ydw439X13KyZgMIcHw': 'NFL on ESPN',
  'UCWJ2lWNubArHWmf3FIHbfcQ': 'NBA', 'UCVSSpcmZD2PwPBqb8yKQKBA': 'NBA on ESPN', 'UCO9a_ryN_l7DIDS-VIt-zmw': 'WNBA',
  'UCoLrcjPV5PbUrUyXq5mjc_A': 'MLB', 'UCnfdlSStduhKXE9Qp9-edsA': 'MLB Network', 'UCqFMzb-4AUf6WAIbl132QKA': 'NHL',
  'UCSZbXT5TLLW_i-5W8FZpFsg': 'Major League Soccer', 'UCG5qGWdu8nIRZqJ_GgDwQ-w': 'Premier League', 'UCNAf1k0yIjyGu3k9BwAg3lg': 'Sky Sports Premier League',
  'UCqZQlzSHbVJrwrn5XvzrzcA': 'NBC Sports', 'UCTv-XvfzLX3i4IGWAm4sbmA': 'LALIGA', 'UC6c1z7bA__85CIWZ_jpCK-Q': 'ESPN FC',
  'UCyGa1YEx9ST66rYrJTGIKOw': 'UEFA', 'UCET00YnetHT7tOpu12v8jxg': 'CBS Sports Golazo', 'UC4i_9WvfPRTuRWEaWyfKuFw': 'TNT Sports Football',
  'UCB_qr75-ydFVKSF9Dmo6izg': 'FORMULA 1', 'UCiWLfSweyRNmLpgEHekhoAg': 'ESPN', 'UCwNqHDsnBCKT-olwJwIFyfg': 'FOX Sports',
  'UCja8sZ2T4ylIqjggA1Zuukg': 'CBS Sports', 'UCU7iRrk3xfpUk0R6VdyC1Ow': 'TNT Sports US', 'UCzRWWsFjqHk1an4OnVPsl9g': 'ESPN College Football',
  'UCYbbpwosQ0a2d3ygPpruJ1w': 'NCAA Championships', 'UC4LeRw7pIZ_kseS4Krn_DQA': 'Big Ten Network', 'UC0hy7TcR1gGD8nQBqrF2FaA': 'ACC Digital Network',
  'UCLnfOCTbfqMy_3ah8OmTHEQ': 'Big 12 Conference', 'UC1VU-FHvhbom5tPSCEB-e4g': 'Prime Video Sport', 'UC0YatYmg5JRYzXJPxIdRd8g': 'beIN SPORTS USA',
}));
const ytUrl = () => (process.env.GOOP_YOUTUBE_UPSTREAM || 'https://www.youtube.com').replace(/\/$/, '');
const ytCache = new Map();
function videosIn(o, out = []) {
  if (Array.isArray(o)) for (const v of o) videosIn(v, out);
  else if (o && typeof o === 'object') { if (o.videoRenderer) out.push(o.videoRenderer); else for (const v of Object.values(o)) videosIn(v, out); }
  return out;
}
const text = t => t?.simpleText ?? (t?.runs || []).map(r => r.text).join('') ?? '';
// "2 hours ago", "Streamed 1 day ago" -> hours (Infinity when unknown)
export function ageHours(s) {
  const m = /(\d+)\s+(second|minute|hour|day|week|month|year)/.exec(String(s || ''));
  if (!m) return Infinity;
  return +m[1] * { second: 1 / 3600, minute: 1 / 60, hour: 1, day: 24, week: 168, month: 720, year: 8760 }[m[2]];
}
async function ytSearch(query, live) {
  const key = (live ? 'L:' : 'V:') + query;
  const hit = ytCache.get(key);
  if (hit && Date.now() - hit.at < (live ? 3 * 60e3 : 20 * 60e3)) return hit.list;
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 8e3);
  let list = [];
  try {
    const r = await fetch(ytUrl() + '/youtubei/v1/search', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en', gl: 'US' } }, query, ...(live ? { params: 'EgJAAQ%3D%3D' } : {}) }) });
    if (r.ok) list = videosIn(await r.json()).slice(0, 20).map(v => {
      const own = v.ownerText?.runs?.[0] || v.longBylineText?.runs?.[0] || {};
      return { id: str(v.videoId, 11), title: str(text(v.title), 200), channel: str(own.text, 80),
        channelId: str(own.navigationEndpoint?.browseEndpoint?.browseId, 40),
        verified: (v.ownerBadges || []).some(b => /VERIFIED/.test(b.metadataBadgeRenderer?.style || '')),
        live: (v.badges || []).some(b => /LIVE_NOW/.test(b.metadataBadgeRenderer?.style || '')) || !!v.viewCountText?.runs?.some(x => /watching/.test(x.text)),
        age: ageHours(text(v.publishedTimeText)) };
    }).filter(v => /^[\w-]{11}$/.test(v.id));
  } catch {} finally { clearTimeout(timer); }
  ytCache.set(key, { at: Date.now(), list });
  if (ytCache.size > 2000) ytCache.delete(ytCache.keys().next().value);
  return list;
}
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (title, word) => !!word && (' ' + norm(title) + ' ').includes(' ' + norm(word) + ' ');
const SPECIAL = { 'manchester united': ['man united', 'man utd'], 'manchester city': ['man city'], 'tottenham hotspur': ['tottenham', 'spurs'],
  'wolverhampton wanderers': ['wolves'], 'brighton hove albion': ['brighton'], 'nottingham forest': ['nott m forest', 'forest'],
  'paris saint germain': ['psg'], 'inter miami cf': ['inter miami'], 'la galaxy': ['galaxy'] };
// Every way a title might name this team: "Newcastle United" is usually just "Newcastle".
export function teamKeys(side) {
  const full = norm(side?.name), keys = new Set([full, norm(side?.nick)]);
  for (const k of SPECIAL[full] || []) keys.add(k);
  const core = full.replace(/^(afc|fc|cf|ac|ss|sc) /, '').replace(/ (united|hotspur|wanderers|albion|afc|fc|cf|sc)$/, '').trim();
  if (core && core !== 'manchester') keys.add(core);
  for (const w of ['', 'united', 'city', 'albion', 'hotspur', 'wanderers', 'fc', 'real', 'athletic', 'sporting']) keys.delete(w);
  return [...keys];
}
const mentions = (title, side) => teamKeys(side).some(k => has(title, k));
// A club's own channel: "Everton Football Club", "Sunderland AFC", "Detroit Lions".
const teamChannel = (v, side) => v.verified && teamKeys(side).some(k => [k, k + ' fc', k + ' afc', k + ' football club', k + ' cf'].includes(norm(v.channel)));
export function pickVideo(list, game, live) {
  const sides = game.home ? [game.home, game.away] : [];
  const race = (/(\S+ Grand Prix)\b/i.exec(game.name || '') || [])[1];
  return list.find(v => (OFFICIAL.has(v.channelId) || sides.some(s => teamChannel(v, s)))
    && (sides.length ? sides.every(s => mentions(v.title, s)) : race && has(v.title, race))
    && (live ? v.live : !v.live && /highlight|recap|extended|resumen/i.test(v.title) && v.age <= 96))
    || null;
}
const QUERY_SUFFIX = { mls: ' mls', epl: ' premier league', laliga: ' laliga', ucl: ' champions league', ncaaf: ' college football', ncaab: ' college basketball', wnba: ' wnba' };
async function findVideos(league, games) {
  const out = {};
  const todo = games.filter(g => g.state === 'in' || (g.state === 'post' && Date.now() - Date.parse(g.date) < 4 * 86400e3)).slice(0, 24);
  let i = 0;
  const work = async () => {
    while (i < todo.length) {
      const g = todo[i++];
      const title = g.home ? (g.away.nick || g.away.name) + ' vs ' + (g.home.nick || g.home.name) : g.name;
      const live = g.state === 'in';
      const v = pickVideo(await ytSearch(title + (live ? ' live' : ' highlights') + (QUERY_SUFFIX[league] || ''), live), g, live);
      if (v) out[g.id] = { [live ? 'live' : 'highlights']: { id: v.id, title: v.title, channel: v.channel } };
    }
  };
  await Promise.all([work(), work(), work()]);
  return out;
}

export async function load(league, kind, dates) {
  const [, sport, slug] = LEAGUES[league];
  const key = league + '/' + kind + '/' + (dates || '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL[kind]) return hit.data;
  if (hit?.pending) return hit.pending;
  const base = upstream();
  const url = kind === 'standings'
    ? `${base}/apis/v2/sports/${sport}/${slug}/standings`
    : `${base}/apis/site/v2/sports/${sport}/${slug}/${kind}` + (dates ? '?dates=' + dates : '');
  const pending = getJson(url).then(raw => {
    const data = kind === 'scoreboard' ? trimScoreboard(raw) : kind === 'news' ? trimNews(raw) : trimStandings(raw, sport);
    data.league = league; data.updated = new Date().toISOString();
    cache.set(key, { at: Date.now(), data });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return data;
  }).catch(e => {
    // Serve the last good copy if ESPN hiccups.
    if (hit?.data) { cache.set(key, { at: Date.now() - TTL[kind] + 15e3, data: hit.data }); return hit.data; }
    cache.delete(key); throw e;
  });
  cache.set(key, { ...hit, pending });
  return pending;
}

export async function sports(req, res, pathname) {
  try {
    if (req.method !== 'GET') return send(res, 405, { error: 'Use GET.' });
    const parts = pathname.replace(/^\/api\/sports\/?/, '').split('/').filter(Boolean);
    if (!parts.length || parts[0] === 'leagues')
      return send(res, 200, { leagues: Object.entries(LEAGUES).map(([id, [name, sport, , icon]]) => ({ id, name, sport, icon })) }, 3600);
    const [league, kind] = parts;
    if (!LEAGUES[league]) return send(res, 404, { error: 'Unknown league.' });
    if (kind === 'watch' && parts.length === 2) {
      const d = new URL(req.url, 'http://x').searchParams.get('dates') || '';
      if (d && !/^\d{8}$/.test(d)) return send(res, 400, { error: 'dates must be YYYYMMDD.' });
      const board = await load(league, 'scoreboard', d);
      const anyLive = board.games.some(g => g.state === 'in');
      return send(res, 200, { league, videos: await findVideos(league, board.games), updated: new Date().toISOString() }, anyLive ? 60 : 300);
    }
    if (!TTL[kind] || parts.length > 2) return send(res, 404, { error: 'Use scoreboard, news, standings or watch.' });
    let dates = new URL(req.url, 'http://x').searchParams.get('dates') || '';
    if (dates && !/^\d{8}$/.test(dates)) return send(res, 400, { error: 'dates must be YYYYMMDD.' });
    if (kind !== 'scoreboard') dates = '';
    const data = await load(league, kind, dates);
    return send(res, 200, data, Math.round(TTL[kind] / 2000));
  } catch (e) {
    return send(res, e.status || 500, { error: e.status ? e.message : 'Could not load sports data.' });
  }
}
