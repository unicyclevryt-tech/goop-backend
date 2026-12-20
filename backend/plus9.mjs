// Goop owner extras, part 9: scheduled feature switches and announcements, Discord alerts when errors spike or a
// service goes down, a public 30-day uptime history, and charts of the coin economy and member growth.
//
// Public:
//   GET /api/site/uptime                      -> {days:[{day, gateway, movies, music, manga}], overall:{...}, since}
// Owner tools (co-owner and owner), through the chat API:
//   GET  site-schedules                       -> {schedules:[{id,kind,at,repeat,feature,on,text,tone,hours,chat}]}
//   POST site-schedule {kind:'switch'|'banner'|'banner-off', at, repeat:'none'|'daily'|'weekdays'|'weekly', feature, on, text, tone, hours, chat, tz}
//   POST site-schedule-delete {id}
//   GET  owner-charts                         -> {coins:{days:[{day,earned,spent}], wallets, reasons}, members:{days:[{day,joined,total,active}], total}}
import { randomBytes } from 'node:crypto';
import { one, all, run, withStore } from './chat-store.mjs';
import { fail, rate } from './chat-policy.mjs';
import { updateConfig, siteStatus, FEATURES } from './plus6.mjs';
import { alertStaff } from './staff-alerts.mjs';
import { postAsGoop } from './hundred.mjs';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, SLOT = 5 * MIN;
const day = (t = Date.now()) => Math.floor(t / DAY);
const isOwner = u => (u.staff || 0) >= 4;
const SERVICES = ['movies', 'music', 'manga'];
const oneLine = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

// ---------- Scheduled switches and announcements ----------
// "weekdays" skips Saturday and Sunday in the owner's own time zone (tz: minutes east of UTC, from the page).
export function nextRun(at, repeat, tz = 0) {
  if (repeat === 'daily') return at + DAY;
  if (repeat === 'weekly') return at + 7 * DAY;
  if (repeat === 'weekdays') { let t = at + DAY; while ([0, 6].includes(new Date(t + tz * MIN).getUTCDay())) t += DAY; return t; }
  return 0;
}
async function applySchedule(s) {
  const d = JSON.parse(s.data || '{}');
  if (s.kind === 'switch') await updateConfig({ features: { [d.feature]: !!d.on } });
  else if (s.kind === 'banner') { await updateConfig({ banner: { text: d.text, tone: d.tone, hours: d.hours } }); if (d.chat) try { await postAsGoop(d.text); } catch {} }
  else if (s.kind === 'banner-off') await updateConfig({ banner: null });
}
export async function runSchedules(now = Date.now()) {
  const due = await all('SELECT * FROM site_schedules WHERE at<=? ORDER BY at LIMIT 20', now);
  for (const s of due) {
    try { await applySchedule(s); } catch {}
    const d = JSON.parse(s.data || '{}');
    let next = nextRun(Number(s.at), s.repeat, Number(d.tz) || 0);
    while (next && next <= now) next = nextRun(next, s.repeat, Number(d.tz) || 0);   // catch up after downtime without repeating
    if (next) await run('UPDATE site_schedules SET at=? WHERE id=?', next, s.id);
    else await run('DELETE FROM site_schedules WHERE id=?', s.id);
  }
  return due.length;
}
const scheduleView = s => { const d = JSON.parse(s.data || '{}'); return { id: s.id, kind: s.kind, at: Number(s.at), repeat: s.repeat, feature: d.feature || null, on: d.on ?? null, text: d.text || '', tone: d.tone || 'info', hours: d.hours || 0, chat: !!d.chat }; };
async function addSchedule(u, d) {
  rate('site-schedule:' + u.id, 30, HOUR);
  const kind = ['switch', 'banner', 'banner-off'].includes(d.kind) ? d.kind : fail(400, 'Choose what to schedule.');
  const at = Math.round(Number(d.at));
  if (!Number.isFinite(at) || at < Date.now() - MIN || at > Date.now() + 180 * DAY) fail(400, 'Pick a time in the next 6 months.');
  const repeat = ['none', 'daily', 'weekdays', 'weekly'].includes(d.repeat) ? d.repeat : 'none';
  const tz = Math.max(-840, Math.min(840, Math.round(Number(d.tz) || 0)));
  let data;
  if (kind === 'switch') { if (!Object.hasOwn(FEATURES, d.feature)) fail(400, 'Unknown switch.'); data = { feature: d.feature, on: d.on !== false, tz }; }
  else if (kind === 'banner') {
    const text = oneLine(d.text, 240); if (!text) fail(400, 'Write the announcement.');
    data = { text, tone: ['info', 'warn', 'down'].includes(d.tone) ? d.tone : 'info', hours: Math.max(0, Math.min(24 * 30, Number(d.hours) || 0)), chat: !!d.chat, tz };
  } else data = { tz };
  if (Number((await one('SELECT count(*) AS n FROM site_schedules')).n) >= 50) fail(409, 'There are already 50 scheduled changes.');
  const id = randomBytes(6).toString('hex');
  await run('INSERT INTO site_schedules(id,at,kind,data,repeat,by,created) VALUES(?,?,?,?,?,?,?)', id, at, kind, JSON.stringify(data), repeat, u.id, Date.now());
  return scheduleView(await one('SELECT * FROM site_schedules WHERE id=?', id));
}

// ---------- Uptime history and alerts ----------
const states = () => { const sv = siteStatus().services || {}; return Object.fromEntries(SERVICES.map(k => [k, sv[k]?.state || 'unknown'])); };
let lastStates = null, lastErrorTotal = null, spikeAlerted = 0;
export async function sample(now = Date.now()) {
  const slot = Math.floor(now / SLOT), cur = states();
  await run('INSERT INTO uptime(slot,services) VALUES(?,?) ON CONFLICT(slot) DO UPDATE SET services=excluded.services', slot, JSON.stringify(cur));
  await run('DELETE FROM uptime WHERE slot<?', slot - Math.ceil(35 * DAY / SLOT));
  // A service that was working and now fails (or comes back).
  if (lastStates) for (const k of SERVICES) {
    if (lastStates[k] === 'ok' && cur[k] === 'down') alertStaff('Goop alert: ' + k + ' looks down (requests to it are failing).');
    if (lastStates[k] === 'down' && cur[k] === 'ok') alertStaff('Goop: ' + k + ' is working again.');
  }
  lastStates = cur;
  // Error spikes: errors from visitors' browsers since the last check.
  const total = Number((await one('SELECT coalesce(sum(count),0) AS n FROM site_errors')).n);
  const limit = Number(process.env.GOOP_ERROR_SPIKE) || 50;
  if (lastErrorTotal !== null && total - lastErrorTotal >= limit && now - spikeAlerted > HOUR) {
    const top = await one('SELECT message,page FROM site_errors ORDER BY last DESC LIMIT 1');
    alertStaff('Goop alert: ' + (total - lastErrorTotal) + ' page errors in the last few minutes. Latest: ' + oneLine(top?.message, 200) + (top?.page ? ' (on ' + top.page + ')' : '') + '. Owner tools, What’s broken has more.');
    spikeAlerted = now;
  }
  lastErrorTotal = total;
}
export async function uptime(now = Date.now()) {
  const from = Math.floor((now - 30 * DAY) / SLOT);
  const rows = await all('SELECT slot,services FROM uptime WHERE slot>=? ORDER BY slot', from);
  const first = rows.length ? Number(rows[0].slot) : null, nowSlot = Math.floor(now / SLOT);
  const byDay = new Map();
  for (const r of rows) {
    const d = Math.floor(Number(r.slot) * SLOT / DAY), b = byDay.get(d) || { up: 0, svc: Object.fromEntries(SERVICES.map(k => [k, { ok: 0, down: 0 }])) };
    b.up++; let s = {}; try { s = JSON.parse(r.services); } catch {}
    for (const k of SERVICES) if (s[k] === 'ok') b.svc[k].ok++; else if (s[k] === 'down') b.svc[k].down++;
    byDay.set(d, b);
  }
  const pct = (a, b) => b ? Math.round(1000 * a / b) / 10 : null;
  const days = [];
  const tot = { up: 0, expected: 0, svc: Object.fromEntries(SERVICES.map(k => [k, { ok: 0, down: 0 }])) };
  for (let d = day(now) - 29; d <= day(now); d++) {
    const startSlot = Math.max(Math.ceil(d * DAY / SLOT), first ?? Infinity), endSlot = Math.min(Math.floor((d + 1) * DAY / SLOT) - 1, nowSlot);
    const expected = first === null || endSlot < startSlot ? 0 : endSlot - startSlot + 1;
    const b = byDay.get(d);
    const entry = { day: d, gateway: expected ? Math.min(100, pct(b?.up || 0, expected)) : null };
    for (const k of SERVICES) { const x = b?.svc[k] || { ok: 0, down: 0 }; entry[k] = pct(x.ok, x.ok + x.down); tot.svc[k].ok += x.ok; tot.svc[k].down += x.down; }
    tot.up += b?.up || 0; tot.expected += expected;
    days.push(entry);
  }
  const overall = { gateway: tot.expected ? Math.min(100, pct(tot.up, tot.expected)) : null, ...Object.fromEntries(SERVICES.map(k => [k, pct(tot.svc[k].ok, tot.svc[k].ok + tot.svc[k].down)])) };
  return { days, overall, since: first === null ? null : first * SLOT, now: states() };
}
export async function uptimeRoute(req, res) {
  try {
    let body; await withStore(false, async () => { body = await uptime(); });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=120' }); res.end(JSON.stringify(body));
  } catch { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"Something went wrong."}'); }
}

// ---------- Owner charts ----------
async function ownerCharts(now = Date.now()) {
  const d0 = day(now) - 29, t0 = d0 * DAY;
  const coinRows = await all('SELECT CAST(time/? AS INTEGER) AS d, sum(CASE WHEN delta>0 THEN delta ELSE 0 END) AS earned, sum(CASE WHEN delta<0 THEN -delta ELSE 0 END) AS spent FROM coin_log WHERE time>=? GROUP BY d', DAY, t0);
  const coinBy = new Map(coinRows.map(r => [Number(r.d), r]));
  const wallets = Number((await one('SELECT coalesce(sum(coins),0) AS n FROM wallets')).n);
  const reasons = (await all('SELECT reason, sum(delta) AS n, count(*) AS c FROM coin_log WHERE time>=? GROUP BY reason ORDER BY abs(sum(delta)) DESC LIMIT 10', t0)).map(r => ({ reason: r.reason, coins: Number(r.n), times: Number(r.c) }));
  const before = Number((await one('SELECT count(*) AS n FROM profiles WHERE joined<?', t0)).n);
  const joinRows = await all('SELECT CAST(joined/? AS INTEGER) AS d, count(*) AS n FROM profiles WHERE joined>=? GROUP BY d', DAY, t0);
  const joinBy = new Map(joinRows.map(r => [Number(r.d), Number(r.n)]));
  const activeRows = await all('SELECT day AS d, count(DISTINCT uid) AS n FROM user_activity WHERE day>=? GROUP BY day', d0);
  const activeBy = new Map(activeRows.map(r => [Number(r.d), Number(r.n)]));
  let total = before;
  const coins = [], members = [];
  for (let d = d0; d <= day(now); d++) {
    const c = coinBy.get(d); coins.push({ day: d, earned: Number(c?.earned || 0), spent: Number(c?.spent || 0) });
    total += joinBy.get(d) || 0; members.push({ day: d, joined: joinBy.get(d) || 0, total, active: activeBy.get(d) || 0 });
  }
  return { coins: { days: coins, wallets, reasons }, members: { days: members, total } };
}

const GETS = new Set(['site-schedules', 'owner-charts']);
const POSTS = new Set(['site-schedule', 'site-schedule-delete']);
export async function plus9Get(action, u) {
  if (!GETS.has(action)) return undefined;
  if (!isOwner(u)) fail(403, 'Only the owner and co-owners can see this.');
  if (action === 'owner-charts') return ownerCharts();
  return { schedules: (await all('SELECT * FROM site_schedules ORDER BY at')).map(scheduleView), features: FEATURES };
}
export async function plus9Post(action, u, d) {
  if (!POSTS.has(action)) return undefined;
  if (!isOwner(u)) fail(403, 'Only the owner and co-owners can change this.');
  if (action === 'site-schedule') return addSchedule(u, d);
  await run('DELETE FROM site_schedules WHERE id=?', String(d.id || ''));
  return { ok: true };
}

export function startPlus9() {
  const tick = Number(process.env.GOOP_SCHEDULE_TICK) || 30000;
  setInterval(() => void withStore(true, () => runSchedules()).catch(() => {}), tick).unref();
  const every = Number(process.env.GOOP_UPTIME_SAMPLE) || SLOT;
  // Say so in Discord when the gateway comes back after being off for a while.
  setTimeout(() => void withStore(true, async () => {
    const last = await one('SELECT max(slot) AS s FROM uptime');
    if (last?.s && Date.now() - Number(last.s) * SLOT > 15 * MIN) alertStaff('Goop: the gateway is back up after about ' + Math.round((Date.now() - Number(last.s) * SLOT) / MIN) + ' minutes offline.');
    await sample();
  }).catch(() => {}), 5000).unref();
  setInterval(() => void withStore(true, () => sample()).catch(() => {}), every).unref();
}
export const _test = { nextRun };
