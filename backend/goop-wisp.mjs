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

const perClient = Number(process.env.GOOP_WISP_PER_CLIENT) || 16;
const total = Number(process.env.GOOP_WISP_MAX_CONNECTIONS) || 300;
const open = new Map();
let openTotal = 0;

function refuse(req, socket, status, why) {
  console.warn("Goop's Wisp refused a connection (" + why + ', origin ' + (req.headers.origin || 'none') + ').');
  socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

// Any page may connect: Goop's browser pages identify themselves in different ways, and a
// site check would not stop other programs anyway. The limits above are what keep it safe.
export function handleGoopWisp(req, socket, head) {
  if (req.url.split('?')[0] !== wispPath) return refuse(req, socket, '404 Not Found', 'wrong path');
  // The library switches to its raw socket mode for any other path, so pass the exact one.
  req.url = wispPath;
  const client = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  if (openTotal >= total) return refuse(req, socket, '503 Service Unavailable', 'server full');
  if ((open.get(client) || 0) >= perClient) return refuse(req, socket, '429 Too Many Requests', 'too many from one visitor');
  openTotal++;
  open.set(client, (open.get(client) || 0) + 1);
  socket.once('close', () => {
    openTotal--;
    const left = (open.get(client) || 1) - 1;
    if (left) open.set(client, left); else open.delete(client);
  });
  wisp.routeRequest(req, socket, head);
}
