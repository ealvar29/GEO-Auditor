import { isIP } from 'node:net';
import { botAccess } from './checks/botAccess.js';
import { commerce } from './checks/commerce.js';
import { contentStructure } from './checks/contentStructure.js';
import { indexability } from './checks/indexability.js';
import { llmsTxt } from './checks/llmsTxt.js';
import { rendering } from './checks/rendering.js';
import { robotsRules } from './checks/robotsRules.js';
import { sitemap } from './checks/sitemap.js';
import { structuredData } from './checks/structuredData.js';
import { createFetcher, isChallenge, type Fetcher } from './fetch.js';
import { extractFacts } from './html.js';
import { parseRobots } from './robots.js';
import type { AuditContext, AuditReport, Check, CheckResult, Pillar, Status } from './types.js';

export const CHECKS: Check[] = [robotsRules, botAccess, sitemap, indexability, rendering, structuredData, commerce, contentStructure, llmsTxt];

export interface AuditOptions {
  fetcher?: Fetcher;
  /** Fetch the page once per crawler user-agent. Default true. */
  probeBots?: boolean;
  /** Permit localhost / private-network targets (local dev sites). Default false. */
  allowPrivateHosts?: boolean;
}

export async function auditUrl(input: string, opts: AuditOptions = {}): Promise<AuditReport> {
  const url = normalizeUrl(input, opts.allowPrivateHosts ?? false);
  const fetcher = opts.fetcher ?? createFetcher();
  const page = await fetcher(url);
  if (page.status === 0) throw new Error(`Could not fetch ${url}: ${page.error}`);
  // Auditing a challenge page would report the CDN's interstitial as the site's defects.
  if (isChallenge(page)) {
    throw new Error(
      `${url} answered the auditor with a bot-protection challenge (HTTP ${page.status}), so no reliable audit is possible. ` +
        'Allow-list the JaxonGEOAuditor user-agent or our egress IP in the CDN, then re-run.',
    );
  }

  const origin = new URL(page.finalUrl).origin;
  const robotsTxt = await fetcher(`${origin}/robots.txt`);
  const ctx: AuditContext = {
    url,
    page,
    facts: extractFacts(page.body),
    origin,
    robotsTxt,
    robots: parseRobots(`${origin}/robots.txt`, robotsTxt.status === 200 ? robotsTxt.body : ''),
    fetcher,
    probeBots: opts.probeBots ?? true,
  };

  const checks = await Promise.all(CHECKS.map((check) => check(ctx)));
  const pillars = scorePillars(checks);
  const scored = Object.values(pillars).filter((s): s is number => s !== null);
  return {
    url,
    finalUrl: page.finalUrl,
    auditedAt: new Date().toISOString(),
    score: scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : 0,
    pillars,
    checks,
  };
}

const POINTS: Record<Status, number | null> = { pass: 1, warn: 0.5, fail: 0, info: null };

export function scorePillars(checks: CheckResult[]): Record<Pillar, number | null> {
  const score = (pillar: Pillar) => {
    let earned = 0;
    let possible = 0;
    for (const c of checks) {
      const points = POINTS[c.status];
      if (c.pillar !== pillar || points === null || c.weight === 0) continue;
      earned += points * c.weight;
      possible += c.weight;
    }
    return possible ? Math.round((earned / possible) * 100) : null;
  };
  return { discoverability: score('discoverability'), retrievability: score('retrievability'), understandability: score('understandability') };
}

/**
 * Accepts "example.com" or a full URL. Refuses non-HTTP schemes and private-network literals so an
 * MCP client cannot point the auditor at internal services (SSRF). Hostnames that RESOLVE to private
 * addresses are not caught here; do not expose this server to untrusted callers without a resolving guard.
 */
export function normalizeUrl(input: string, allowPrivateHosts = false): string {
  const trimmed = input.trim();
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Only http(s) URLs can be audited, got ${url.protocol}`);
  if (!allowPrivateHosts && isPrivateHost(url.hostname)) throw new Error(`Refusing to audit private host ${url.hostname}`);
  return url.href;
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(host) === 6) return host === '::1' || host === '::' || /^f[cd]/.test(host) || host.startsWith('fe80') || host.startsWith('::ffff:');
  return false;
}
