// Ad earnings for the staff dashboard, from Adsterra's publisher API.
// Set GOOP_ADSTERRA_TOKEN in .env (Adsterra → Profile → API → Generate token). Owners and co-owners see it.
let cache = { at: 0, data: null };
const day = d => d.toISOString().slice(0, 10);
export async function adEarnings() {
  const token = String(process.env.GOOP_ADSTERRA_TOKEN || '').trim();
  if (!token) return { configured: false };
  if (Date.now() - cache.at < 30 * 60000 && cache.data) return cache.data;
  const end = new Date(), start = new Date(Date.now() - 29 * 86400000);
  const url = 'https://api3.adsterratools.com/publisher/stats.json?start_date=' + day(start) + '&finish_date=' + day(end) + '&group_by=date';
  try {
    const r = await fetch(url, { headers: { 'X-API-Key': token, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { configured: true, error: r.status === 401 || r.status === 403 ? 'Adsterra did not accept the API token.' : 'Adsterra answered HTTP ' + r.status + '.' };
    const d = await r.json();
    const rows = (Array.isArray(d.items) ? d.items : []).map(x => ({ date: String(x.date || x.group || ''), impressions: Number(x.impression ?? x.impressions ?? 0), clicks: Number(x.clicks ?? 0), revenue: Number(x.revenue ?? 0), cpm: Number(x.cpm ?? 0) }))
      .filter(x => x.date).sort((a, b) => a.date.localeCompare(b.date));
    const sum = list => list.reduce((s, x) => s + x.revenue, 0), today = day(end);
    const data = { configured: true, days: rows.slice(-14), today: sum(rows.filter(x => x.date === today)), week: sum(rows.slice(-7)), month: sum(rows), impressions: rows.reduce((s, x) => s + x.impressions, 0) };
    cache = { at: Date.now(), data };
    return data;
  } catch (e) { return { configured: true, error: 'Could not reach Adsterra: ' + (e.message || e) }; }
}
