import { lookup as dnsLookup } from 'node:dns';
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF protection for webhook URLs (BILLINGSOFT_ARCHITECTURE.md §6.3): only `https` to a public
 * address. Checked when the URL is registered and again, at connection time, on every delivery:
 * a name can resolve somewhere else later (DNS rebinding), so the address actually connected to is
 * the one judged.
 */

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata services
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64: would reach an IPv4 address through the gateway
  ['100::', 64],
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

/** Whether `address` (an IP literal) is private, loopback, link-local or otherwise not public. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  // An IPv4 address written in IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPrivateAddress(mapped[1]!);
  return blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Why `url` cannot be a webhook URL on its face, or null. Does not resolve names. */
export function urlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'La URL no es válida.';
  }
  if (parsed.protocol !== 'https:') return 'La URL debe ser https.';
  if (parsed.username || parsed.password) return 'La URL no puede incluir usuario ni contraseña.';
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    return 'La URL debe apuntar a una dirección pública.';
  }
  if (isIP(host) !== 0 && isPrivateAddress(host)) {
    return 'La URL debe apuntar a una dirección pública.';
  }
  return null;
}

/** Why the host of `url` cannot be used (it resolves to a non-public address), or null. */
export async function resolvedProblem(url: string): Promise<string | null> {
  const problem = urlProblem(url);
  if (problem) return problem;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) return null;
  try {
    const addresses = await dns.lookup(host, { all: true });
    if (addresses.length === 0) return 'No se pudo resolver el nombre de la URL.';
    return addresses.some(({ address }) => isPrivateAddress(address))
      ? 'La URL debe apuntar a una dirección pública.'
      : null;
  } catch {
    return 'No se pudo resolver el nombre de la URL.';
  }
}

/**
 * A `lookup` for `https.request` that refuses non-public addresses: the connection can only go to
 * an address this function has judged.
 */
export const publicOnlyLookup: typeof dnsLookup = ((
  hostname: string,
  options: unknown,
  callback: unknown,
) => {
  const done = (typeof options === 'function' ? options : callback) as (
    err: Error | null,
    address?: string | { address: string; family: number }[],
    family?: number,
  ) => void;
  dnsLookup(hostname, { all: true }, (err, addresses) => {
    if (err) return done(err);
    const bad = addresses.find(({ address }) => isPrivateAddress(address));
    if (bad || addresses.length === 0) {
      return done(new Error('The URL does not resolve to a public address'));
    }
    const wantsAll = typeof options === 'object' && (options as { all?: boolean }).all;
    if (wantsAll) return done(null, addresses);
    return done(null, addresses[0]!.address, addresses[0]!.family);
  });
}) as typeof dnsLookup;
