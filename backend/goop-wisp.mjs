// Goop's Wisp: the Wisp server Goop's web browser connects through.
// It lives in the gateway at wss://<gateway>/goop-wisp/ so it needs no Render service of its own.
import { server as wisp, logging } from '@mercuryworkshop/wisp-js/server';

export const wispPath = '/goop-wisp/';

// Web pages only: no UDP, only the standard web ports, and never private, loopback
// or internal network addresses (these are refused even when a hostname resolves to them).
Object.assign(wisp.options, {
  allow_udp_streams: false,
  allow_tcp_streams: true,
  port_whitelist: [80, 443],
  allow_private_ips: false,
  allow_loopback_ips: false,
  stream_limit_total: 64,
  wisp_motd: "Goop's Wisp",
});
logging.set_level(logging.ERROR);
export const wispOptions = wisp.options;

const perClient = Number(process.env.GOOP_WISP_PER_CLIENT) || 8;
const total = Number(process.env.GOOP_WISP_MAX_CONNECTIONS) || 300;
const open = new Map();
let openTotal = 0;

// Goop's own pages: the jsDelivr link, the Amazon S3 copies, and anything in CORS_ORIGINS.
function allowedOrigin(origin, origins) {
  if (!origin) return false;
  if (origins.includes('*') || origins.includes(origin)) return true;
  return /^https:\/\/(cdn\.jsdelivr\.net|mathscholar\.s3(\.dualstack)?(\.[a-z0-9-]+)?\.amazonaws\.com)$/.test(origin);
}

function refuse(socket, status) {
  socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

export function handleGoopWisp(req, socket, head, origins) {
  // Only the exact path: anything else would switch the library to its raw socket mode.
  if (req.url !== wispPath) return refuse(socket, '404 Not Found');
  if (!allowedOrigin(req.headers.origin, origins)) return refuse(socket, '403 Forbidden');
  const client = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  if (openTotal >= total || (open.get(client) || 0) >= perClient) return refuse(socket, '429 Too Many Requests');
  openTotal++;
  open.set(client, (open.get(client) || 0) + 1);
  socket.once('close', () => {
    openTotal--;
    const left = (open.get(client) || 1) - 1;
    if (left) open.set(client, left); else open.delete(client);
  });
  wisp.routeRequest(req, socket, head);
}
