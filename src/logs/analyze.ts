import { isVisibilityCritical, type BotRole } from '../bots.js';
import { createFetcher, type Fetcher } from '../fetch.js';
import { auditSite, templateKey, type SiteReport } from '../site.js';
import type { Finding, Status } from '../types.js';
import { aiReferralSource, loadIpRanges, matchBot, verify, type IpRanges, type Verification } from './classify.js';
import { expandLogPaths, readLogRecords, type LogRecord } from './parse.js';

export interface BotStats {
  token: string;
  operator: string;
  role: BotRole;
  hits: number;
  /** Requests for pages, as opposed to images, scripts, stylesheets and fonts. */
  pageHits: number;
  verification: Record<Verification, number>;
  status: { ok: number; redirect: number; notFound: number; blocked: number; serverError: number };
  topPages: [string, number][];
  byDay: Record<string, number>;
}

export interface CrawledPage {
  path: string;
  aiHits: number;
  userFetches: number;
  /** Set when a site audit ran: the template this path belongs to and how it scored. */
  template?: { pattern: string; structuredData?: Status; commerce?: Status };
}

export interface LogReport {
  files: string[];
  requests: number;
  from?: string;
  to?: string;
  bots: BotStats[];
  roles: Record<BotRole, number>;
  aiReferrals: { visits: number; bySource: Record<string, number>; topLandingPages: [string, number][] };
  /** Pages most fetched by AI crawlers (any AI role), most-fetched first. */
  topAiPages: CrawledPage[];
  rangeErrors: string[];
  insights: Finding[];
}

export interface LogOptions {
  fetcher?: Fetcher;
  /** Check crawler IPs against published ranges. Default true. */
  verify?: boolean;
  /** Join the most-crawled pages with a site audit of this URL. */
  site?: string;
  /** Injected ranges (tests); otherwise downloaded from each operator. */
  ranges?: IpRanges;
}

const ASSET = /\.(css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot|mp4|webm|pdf|zip)$/i;
const MAX_TRACKED_PATHS = 20_000;

export async function analyzeLogs(paths: string[], opts: LogOptions = {}): Promise<LogReport> {
  const files = await expandLogPaths(paths);
  if (!files.length) throw new Error('No log files found (expected .log, .txt, .json, .jsonl or .gz).');
  const fetcher = opts.fetcher ?? createFetcher();
  const wantVerify = opts.verify ?? true;
  let ranges = opts.ranges;
  let rangeErrors: string[] = [];
  if (wantVerify && !ranges) ({ ranges, errors: rangeErrors } = await loadIpRanges(fetcher));

  const acc = new Accumulator(wantVerify ? ranges : undefined);
  for (const file of files) for await (const record of readLogRecords(file)) acc.add(record);

  const report = acc.finish(files, rangeErrors);
  if (opts.site) await joinTemplates(report, await auditSite(opts.site, { fetcher }));
  report.insights = insights(report);
  return report;
}

class Accumulator {
  requests = 0;
  from?: Date;
  to?: Date;
  bots = new Map<string, BotStats & { pages: Map<string, number> }>();
  aiPages = new Map<string, { aiHits: number; userFetches: number }>();
  referrals = { visits: 0, bySource: {} as Record<string, number>, landing: new Map<string, number>() };

  constructor(private ranges?: IpRanges) {}

  add(r: LogRecord): void {
    this.requests++;
    if (r.time) {
      if (!this.from || r.time < this.from) this.from = r.time;
      if (!this.to || r.time > this.to) this.to = r.time;
    }
    const isPage = !ASSET.test(r.path);

    const source = aiReferralSource(r.referer, r.query);
    if (source && isPage) {
      this.referrals.visits++;
      this.referrals.bySource[source] = (this.referrals.bySource[source] ?? 0) + 1;
      bump(this.referrals.landing, r.path);
    }

    const bot = matchBot(r.userAgent);
    if (!bot) return;
    let s = this.bots.get(bot.token);
    if (!s) {
      s = {
        token: bot.token, operator: bot.operator, role: bot.role, hits: 0, pageHits: 0,
        verification: { verified: 0, spoofed: 0, 'behind-cdn': 0, unverifiable: 0 },
        status: { ok: 0, redirect: 0, notFound: 0, blocked: 0, serverError: 0 },
        topPages: [], byDay: {}, pages: new Map(),
      };
      this.bots.set(bot.token, s);
    }
    s.hits++;
    s.verification[this.ranges ? verify(r.ip, bot.token, this.ranges) : 'unverifiable']++;
    const st = r.status ?? 0;
    if (st >= 200 && st < 300) s.status.ok++;
    else if (st >= 300 && st < 400) s.status.redirect++;
    else if (st === 404 || st === 410) s.status.notFound++;
    else if (st === 401 || st === 403 || st === 429) s.status.blocked++;
    else if (st >= 500) s.status.serverError++;
    if (r.time) {
      const day = r.time.toISOString().slice(0, 10);
      s.byDay[day] = (s.byDay[day] ?? 0) + 1;
    }
    if (!isPage) return;
    s.pageHits++;
    bump(s.pages, r.path);
    if (bot.role !== 'search-index') {
      const p = this.aiPages.get(r.path) ?? (this.aiPages.size < MAX_TRACKED_PATHS ? { aiHits: 0, userFetches: 0 } : undefined);
      if (!p) return;
      p.aiHits++;
      if (bot.role === 'ai-user-fetch') p.userFetches++;
      this.aiPages.set(r.path, p);
    }
  }

  finish(files: string[], rangeErrors: string[]): LogReport {
    const bots = [...this.bots.values()]
      .map(({ pages, ...s }) => ({ ...s, topPages: top(pages, 10) }))
      .sort((a, b) => b.hits - a.hits);
    const roles = { 'search-index': 0, 'ai-search': 0, 'ai-user-fetch': 0, 'ai-training': 0 } as Record<BotRole, number>;
    for (const b of bots) roles[b.role] += b.hits;
    return {
      files,
      requests: this.requests,
      from: this.from?.toISOString(),
      to: this.to?.toISOString(),
      bots,
      roles,
      aiReferrals: { visits: this.referrals.visits, bySource: this.referrals.bySource, topLandingPages: top(this.referrals.landing, 10) },
      topAiPages: [...this.aiPages.entries()]
        .map(([path, v]) => ({ path, ...v }))
        .sort((a, b) => b.aiHits - a.aiHits)
        .slice(0, 15),
      rangeErrors,
      insights: [],
    };
  }
}

async function joinTemplates(report: LogReport, site: SiteReport): Promise<void> {
  const byPattern = new Map(site.templates.filter((t) => t.report).map((t) => [t.pattern, t.report!]));
  byPattern.set('/', site.home);
  for (const page of report.topAiPages) {
    const { pattern } = templateKey(page.path);
    const audit = byPattern.get(pattern);
    const status = (id: string) => audit?.checks.find((c) => c.id === id)?.status;
    page.template = { pattern, structuredData: status('structured-data'), commerce: status('commerce') };
  }
}

/** Turns the numbers into findings a marketing or dev team can act on. */
export function insights(r: LogReport): Finding[] {
  const out: Finding[] = [];
  const aiBots = r.bots.filter((b) => b.role !== 'search-index');
  const sum = (role: BotRole) => r.roles[role];

  if (!r.bots.length) {
    out.push({ status: 'warn', message: 'No known search or AI crawler appears in these logs.', fix: 'Check the logs cover public traffic (not a staging slot) and span at least a few days.' });
    return out;
  }
  if (!aiBots.length) {
    out.push({
      status: 'fail',
      message: 'Search engines crawl the site, but no AI crawler appears in the period.',
      fix: 'Check the CDN for an "AI bots" block (Cloudflare blocks them by default on some plans) and robots.txt for AI user-agents.',
    });
  }

  const userFetch = r.bots.filter((b) => b.role === 'ai-user-fetch');
  if (sum('ai-user-fetch')) {
    const pages = r.topAiPages.filter((p) => p.userFetches).slice(0, 3).map((p) => p.path);
    out.push({
      status: 'pass',
      message:
        `AI assistants fetched pages ${sum('ai-user-fetch')} times on behalf of a person (${userFetch.map((b) => `${b.token} ${b.hits}`).join(', ')}): ` +
        `the site is being used in live AI answers. Most requested: ${pages.join(', ')}.`,
    });
  } else if (aiBots.length) {
    out.push({ status: 'info', message: 'No user-triggered AI fetches (ChatGPT-User, Claude-User, Perplexity-User) in the period: AI assistants are not yet pulling these pages into live answers.' });
  }

  if (r.aiReferrals.visits) {
    const by = Object.entries(r.aiReferrals.bySource).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ');
    out.push({ status: 'pass', message: `${r.aiReferrals.visits} visits came from links in AI answers (${by}).` });
  } else {
    out.push({ status: 'info', message: 'No visits from AI answers (chatgpt.com, perplexity.ai, claude.ai, gemini, copilot referrers) in the period.' });
  }

  for (const b of r.bots) {
    if (b.hits < 5) continue;
    const rate = (n: number) => Math.round((n / b.hits) * 100);
    const critical = isVisibilityCritical({ token: b.token, operator: b.operator, role: b.role });
    if (critical && rate(b.status.blocked) >= 10) {
      out.push({
        status: 'fail',
        message: `${b.token} was refused (401/403/429) on ${rate(b.status.blocked)}% of its ${b.hits} requests.`,
        fix: `Allow ${b.token} in the WAF/CDN bot rules; it decides whether the site appears in ${b.operator} answers.`,
      });
    }
    if (rate(b.status.serverError) >= 5) {
      out.push({ status: 'warn', message: `${b.token} got server errors on ${rate(b.status.serverError)}% of requests.`, fix: 'Check the error logs for the paths it requested.' });
    }
    if (b.role !== 'search-index' && rate(b.status.notFound) >= 20) {
      out.push({
        status: 'warn',
        message: `${rate(b.status.notFound)}% of ${b.token}'s requests hit missing pages (404/410).`,
        fix: 'Redirect the old URLs AI crawlers still request; they learned them from old content and links.',
      });
    }
    if (b.verification.spoofed > 0) {
      out.push({
        status: 'info',
        message: `${b.verification.spoofed} requests claimed to be ${b.token} from outside ${b.operator}'s published IP ranges: impersonators, safe to block.`,
      });
    }
  }

  const behindCdn = r.bots.reduce((n, b) => n + b.verification['behind-cdn'], 0);
  const total = r.bots.reduce((n, b) => n + b.hits, 0);
  if (behindCdn / total > 0.5) {
    out.push({
      status: 'info',
      message: 'Most crawler requests are logged with the CDN\'s IP, so they cannot be verified against published ranges here.',
      fix: 'Verify from the CDN\'s own logs (e.g. Cloudflare Logpush ClientIP), or log the CF-Connecting-IP header at the origin.',
    });
  }

  const unmarked = r.topAiPages.filter((p) => p.template?.structuredData === 'fail');
  if (unmarked.length) {
    const patterns = [...new Set(unmarked.map((p) => p.template!.pattern))];
    out.push({
      status: 'fail',
      message: `${unmarked.length} of the ${r.topAiPages.length} pages AI crawlers fetch most have no structured data (templates ${patterns.map((p) => `\`${p}\``).join(', ')}).`,
      fix: 'Add structured data to these templates first: they are the pages AI already reads, so the fix pays off soonest.',
    });
  }

  if (sum('ai-training') && sum('ai-training') > 4 * (sum('ai-search') + sum('ai-user-fetch'))) {
    out.push({
      status: 'info',
      message: `Training crawlers account for ${sum('ai-training')} requests against ${sum('ai-search') + sum('ai-user-fetch')} from AI search and user fetches. Blocking training crawlers would cut load without affecting AI answers, if the client prefers.`,
    });
  }
  return out;
}

function bump(map: Map<string, number>, key: string): void {
  if (map.has(key) || map.size < MAX_TRACKED_PATHS) map.set(key, (map.get(key) ?? 0) + 1);
}

const top = (map: Map<string, number>, n: number): [string, number][] => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
