// Sends a short note to a staff-only Discord channel, if DISCORD_STAFF_WEBHOOK is set
// (Discord: staff channel > Edit Channel > Integrations > Webhooks > New Webhook > Copy Webhook URL).
const hook = String(process.env.DISCORD_STAFF_WEBHOOK || '').trim();
let last = 0;
export function alertStaff(text) {
  if (!/^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(hook)) return;
  if (Date.now() - last < 3000) return;   // at most one every few seconds
  last = Date.now();
  fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: String(text).slice(0, 1900), allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(10000) })
    .catch(() => {});
}
