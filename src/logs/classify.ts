import { BlockList, isIP } from 'node:net';
import { AI_REFERRERS, BOTS, IP_RANGE_SOURCES, type Bot } from '../bots.js';
import type { Fetcher } from '../fetch.js';

// Longest token first, so "ChatGPT-User" is never mistaken for a shorter token it contains.
const BY_TOKEN = [...BOTS].sort((a, b) => b.token.length - a.token.length);

export function matchBot(userAgent: string): Bot | undefined {
  const ua = userAgent.toLowerCase();
  return BY_TOKEN.find((b) => ua.includes(b.token.toLowerCase()));
}

/** The AI product a visitor came from, by referrer host or ChatGPT's utm_source tag. */
export function aiReferralSource(referer: string | undefined, query: string | undefined): string | undefined {
  const utm = /(?:^|&)utm_source=([^&]+)/i.exec(query ?? '')?.[1]?.toLowerCase();
  for (const candidate of [hostOf(referer), utm]) {
    if (!candidate) continue;
    const match = Object.keys(AI_REFERRERS).find((h) => candidate === h || candidate.endsWith(`.${h}`));
    if (match) return AI_REFERRERS[match];
  }
  return undefined;
}

export type Verification = 'verified' | 'spoofed' | 'behind-cdn' | 'unverifiable';

export interface IpRanges {
  byToken: Map<string, BlockList>;
  /** CDN edge addresses: when the logged IP is the CDN's, the crawler's real IP is not in the log. */
  cdn: BlockList;
}

/**
 * Checks a logged IP against the crawler operator's published ranges. A request from a CDN edge is
 * `behind-cdn`, never `spoofed`: the log simply does not hold the crawler's address.
 */
export function verify(ip: string | undefined, token: string, ranges: IpRanges): Verification {
  const family = ip ? isIP(ip) : 0;
  if (!ip || !family) return 'unverifiable';
  const type = family === 6 ? 'ipv6' : 'ipv4';
  if (ranges.cdn.check(ip, type)) return 'behind-cdn';
  const list = ranges.byToken.get(token);
  if (!list) return 'unverifiable';
  return list.check(ip, type) ? 'verified' : 'spoofed';
}

const CLOUDFLARE = ['https://www.cloudflare.com/ips-v4', 'https://www.cloudflare.com/ips-v6'];

export async function loadIpRanges(fetcher: Fetcher): Promise<{ ranges: IpRanges; errors: string[] }> {
  const errors: string[] = [];
  const byToken = new Map<string, BlockList>();
  await Promise.all(
    Object.entries(IP_RANGE_SOURCES).map(async ([token, url]) => {
      const res = await fetcher(url);
      try {
        if (res.status !== 200) throw new Error(`HTTP ${res.status || res.error}`);
        const list = new BlockList();
        for (const p of (JSON.parse(res.body) as { prefixes?: Record<string, string>[] }).prefixes ?? []) {
          const cidr = p['ipv4Prefix'] ?? p['ipv6Prefix'];
          if (cidr) addCidr(list, cidr);
        }
        byToken.set(token, list);
      } catch (e) {
        errors.push(`${token} ranges (${url}): ${e instanceof Error ? e.message : e}`);
      }
    }),
  );
  const cdn = new BlockList();
  for (const url of CLOUDFLARE) {
    const res = await fetcher(url);
    if (res.status === 200) res.body.split(/\s+/).filter(Boolean).forEach((cidr) => addCidr(cdn, cidr));
    else errors.push(`Cloudflare ranges (${url}): HTTP ${res.status || res.error}`);
  }
  return { ranges: { byToken, cdn }, errors };
}

export function addCidr(list: BlockList, cidr: string): void {
  const [net, bits] = cidr.trim().split('/');
  const family = isIP(net ?? '');
  if (!family || bits === undefined) return;
  list.addSubnet(net!, Number(bits), family === 6 ? 'ipv6' : 'ipv4');
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
