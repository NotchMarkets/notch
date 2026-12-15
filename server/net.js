// Who is calling, and how often.
import { num } from './config.js';

const v4 = (s) => { const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(s); return m && m.slice(1).every((x) => +x < 256) ? ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0 : null; };
const inRange = (ip, [net, bits]) => (ip >>> (32 - bits)) === (net >>> (32 - bits));
const ranges = (list) => list.split(' ').map((c) => { const [a, b] = c.split('/'); return [v4(a), +b]; });
// addresses a hosting platform uses inside its own network, and Cloudflare's published ranges
const PRIVATE = ranges('10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 100.64.0.0/10 169.254.0.0/16');
const CF4 = ranges('173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22');
const isPrivate = (s) => { const n = v4(s); return n !== null ? PRIVATE.some((r) => inRange(n, r)) : /^(::1|f[cd]|fe[89ab])/i.test(s); };
const isCloudflare = (s) => { const n = v4(s); return n !== null ? CF4.some((r) => inRange(n, r)) : /^(2400:cb00|2606:4700|2803:f800|2405:b500|2405:8100|2a06:98c|2c0f:f248):/i.test(s); };
const isIp = (s) => v4(s) !== null || /^[0-9a-f:]{2,45}$/i.test(s);

/**
 * The address a request really came from. Anyone can send an X-Forwarded-For header, and a proxy only appends to it, so
 * the list is read from the right: past the platform's own private hops, to the first public address. Cloudflare's
 * header is believed only when that address is Cloudflare.
 */
export function clientIp(req) {
  const hops = [...String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(isIp), String(req.socket?.remoteAddress || '').replace(/^::ffff:/i, '')];
  let at = hops.length - 1; while (at > 0 && isPrivate(hops[at])) at--;
  const ip = hops[at] || 'unknown', cf = String(req.headers['cf-connecting-ip'] || '').trim();
  return block(isCloudflare(ip) && isIp(cf) ? cf : ip);
}
/** An IPv6 customer gets a whole /64, so limits count that and not the single address. */
function block(ip) {
  if (!ip.includes(':') || v4(ip) !== null) return ip;
  const [a, b = ''] = ip.toLowerCase().split('::'), left = a ? a.split(':') : [], right = b ? b.split(':') : [];
  const all = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

const hits = new Map();
/** At most `max` calls per `ms` for a key. Zero means no limit. */
export function allow(key, max, ms) {
  if (!max) return true;
  const now = Date.now(), e = hits.get(key), a = e ? e.filter((t) => now - t < ms) : [];
  if (a.length >= max) { hits.set(key, a); return false; }
  a.push(now); hits.set(key, a);
  if (hits.size > 50_000) for (const k of [...hits.keys()].slice(0, 20_000)) hits.delete(k);
  return true;
}
export const RATE = num('RATE_PER_MIN', 300); // reads per caller and minute
