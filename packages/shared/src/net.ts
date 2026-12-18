import ipaddr from "ipaddr.js";

/**
 * CIDR ranges the browser must never reach. Used both by the iptables rules
 * inside the browser container (see docker/browser-node/entrypoint.sh, which
 * receives this list via env) and by the Playwright-level request guard.
 */
export const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8", // "this" network
  "10.0.0.0/8", // RFC1918
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local, includes cloud metadata 169.254.169.254
  "172.16.0.0/12", // RFC1918 (includes Docker bridge networks)
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // TEST-NET-1
  "192.88.99.0/24", // 6to4 relay
  "192.168.0.0/16", // RFC1918
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // TEST-NET-2
  "203.0.113.0/24", // TEST-NET-3
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved + broadcast
] as const;

export const BLOCKED_IPV6_CIDRS = [
  "::/128", // unspecified
  "::1/128", // loopback
  "::ffff:0:0/96", // IPv4-mapped (checked again after unmapping)
  "64:ff9b::/96", // NAT64 (could reach private v4)
  "100::/64", // discard
  "2001:db8::/32", // documentation
  "fc00::/7", // unique local
  "fe80::/10", // link-local
  "ff00::/8", // multicast
  "fd00:ec2::254/128", // AWS IMDS over IPv6 (inside fc00::/7, listed for clarity)
] as const;

/** Hostnames that resolve to internal services regardless of DNS. */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".internal", ".local", ".localdomain", ".home.arpa"];

const parsedV4 = BLOCKED_IPV4_CIDRS.map((c) => ipaddr.parseCIDR(c));
const parsedV6 = BLOCKED_IPV6_CIDRS.map((c) => ipaddr.parseCIDR(c));

/** True when `ip` is a literal address inside any blocked range. Non-IP input returns false. */
export function isBlockedIp(ip: string): boolean {
  const raw = ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
  if (!ipaddr.isValid(raw)) return false;
  let addr = ipaddr.parse(raw);
  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) addr = v6.toIPv4Address();
  }
  if (addr.kind() === "ipv4") {
    return parsedV4.some(([range, bits]) => (addr as ipaddr.IPv4).match(range as ipaddr.IPv4, bits));
  }
  return parsedV6.some(([range, bits]) => range.kind() === "ipv6" && (addr as ipaddr.IPv6).match(range as ipaddr.IPv6, bits));
}

/**
 * Parses IPv4 literals the way browsers do (WHATWG URL host parser), so that
 * tricks such as `http://2130706433/`, `http://0x7f.1/` or `http://017700000001/`
 * are recognised as 127.0.0.1. Returns null when `host` is not an IPv4 literal.
 */
export function parseWhatwgIpv4(host: string): string | null {
  const parts = host.split(".");
  if (parts[parts.length - 1] === "") parts.pop();
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (part === "") return null;
    let n: number;
    if (/^0[xX][0-9a-fA-F]*$/.test(part)) n = part.length === 2 ? 0 : parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) n = parseInt(part.slice(1), 8);
    else if (/^(0|[1-9][0-9]*)$/.test(part)) n = parseInt(part, 10);
    else return null;
    nums.push(n);
  }
  const last = nums.pop()!;
  if (nums.some((n) => n > 255)) return null;
  if (last >= 256 ** (4 - nums.length)) return null;
  let value = last;
  nums.forEach((n, i) => (value += n * 256 ** (3 - i)));
  return [24, 16, 8, 0].map((s) => (value >>> s) & 255).join(".");
}

/**
 * Cheap, DNS-free check of a URL host. It catches literal private IPs and
 * well-known internal names; DNS-based bypasses (rebinding, a public name
 * pointing at 10.x) are stopped by the container firewall, not here.
 */
export function isBlockedHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "") return true;
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s))) return true;
  if (isBlockedIp(h)) return true;
  const v4 = parseWhatwgIpv4(h);
  if (v4 !== null) return isBlockedIp(v4);
  return false;
}

/** Schemes the agent may navigate to. Everything else (file:, chrome:, view-source:, ...) is refused. */
const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:", "data:", "blob:"]);

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** True when `host` is an IP literal inside one of `cidrs` (development allowlist). */
export function inCidrs(host: string, cidrs: readonly string[]): boolean {
  if (!cidrs.length) return false;
  const raw = host.startsWith("[") ? host.slice(1, -1) : host;
  const v4 = parseWhatwgIpv4(raw);
  const ip = v4 ?? raw;
  if (!ipaddr.isValid(ip)) return false;
  const addr = ipaddr.parse(ip);
  return cidrs.some((c) => {
    try {
      const [range, bits] = ipaddr.parseCIDR(c);
      return range.kind() === addr.kind() && addr.match([range, bits] as never);
    } catch {
      return false;
    }
  });
}

/**
 * Checks a URL the agent wants to open. `allowCidrs` is the development-only
 * exception list (RUNTIME_ALLOW_CIDRS); it is empty in production.
 */
export function checkNavigableUrl(input: string, allowCidrs: readonly string[] = []): UrlCheck {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) return { ok: false, reason: `scheme_not_allowed:${url.protocol}` };
  if ((url.protocol === "http:" || url.protocol === "https:") && isBlockedHost(url.hostname) && !inCidrs(url.hostname, allowCidrs)) {
    return { ok: false, reason: "private_network_blocked" };
  }
  return { ok: true, url };
}
