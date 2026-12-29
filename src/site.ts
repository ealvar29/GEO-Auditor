import { auditUrl } from './audit.js';
import { createFetcher, SITEMAP_LIMITS, type FetchResult, type Fetcher } from './fetch.js';
import { parseRobots } from './robots.js';
import type { AuditReport, Pillar, Status } from './types.js';

export interface TemplateResult {
  /** URL shape standing in for a CMS template: first path segment plus one "*" per deeper segment. */
  pattern: string;
  /** Sitemap URLs that share this shape. */
  urls: number;
  sample: string;
  report?: AuditReport;
  error?: string;
}

export interface SiteIssue {
  checkId: string;
  title: string;
  status: Exclude<Status, 'pass' | 'info'>;
  /** Sitemap URLs this issue reaches: the template's URL count, 1 for a page-level setting, or all for a site-wide one. */
  urlsAffected: number;
  patterns: string[];
}

export interface SiteReport {
  site: string;
  auditedAt: string;
  /** URL-weighted mean of the template scores. */
  score: number;
  pillars: Record<Pillar, number | null>;
  /**
   * Share of sampled URLs (0-100) whose template does not FAIL each check: a warning (e.g. Product
   * declared but incomplete) still counts as present. Null when no template applies.
   */
  coverage: Record<string, number | null>;
  totalUrls: number;
  /** URLs per locale prefix ("default" = no prefix). Only the default locale is sampled. */
  locales: Record<string, number>;
  home: AuditReport;
  templates: TemplateResult[];
  issues: SiteIssue[];
}

export interface SiteOptions {
  fetcher?: Fetcher;
  /** Templates to sample besides the home page. Default 8. */
  maxTemplates?: number;
  allowPrivateHosts?: boolean;
}

const LOCALE = /^[a-z]{2}(?:-[a-z]{2,4})?$/i;
const MAX_SITEMAP_URLS = 50_000;

/**
 * Audits a site by template rather than by page: one sample per URL shape in the sitemap, so a fix
 * found once is reported against every URL that template renders.
 */
export async function auditSite(input: string, opts: SiteOptions = {}): Promise<SiteReport> {
  const fetcher = memoize(opts.fetcher ?? createFetcher());
  const allowPrivateHosts = opts.allowPrivateHosts ?? false;
  const home = await auditUrl(input, { fetcher, allowPrivateHosts });
  const origin = new URL(home.finalUrl).origin;

  const urls = await sitemapUrls(origin, fetcher);
  const host = new URL(origin).hostname;
  const groups = new Map<string, string[]>();
  const locales: Record<string, number> = {};
  for (const u of urls) {
    const parsed = safeUrl(u);
    if (!parsed || parsed.hostname !== host) continue;
    const { locale, pattern } = templateKey(parsed.pathname);
    locales[locale] = (locales[locale] ?? 0) + 1;
    if (locale !== 'default' || pattern === '/') continue;
    groups.set(pattern, [...(groups.get(pattern) ?? []), parsed.href]);
  }

  const picked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, opts.maxTemplates ?? 8);
  const templates = await mapLimit(picked, 3, async ([pattern, members]): Promise<TemplateResult> => {
    // The middle member avoids the odd landing page that often sorts first.
    const sample = members[Math.floor(members.length / 2)]!;
    try {
      return { pattern, urls: members.length, sample, report: await auditUrl(sample, { fetcher, probeBots: false, allowPrivateHosts }) };
    } catch (e) {
      return { pattern, urls: members.length, sample, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // With no sampled templates (tiny or sitemap-less site) the home page stands in for the site.
  const audited = templates.filter((t) => t.report);
  const weighted = audited.length ? audited.map((t) => ({ report: t.report!, urls: t.urls })) : [{ report: home, urls: 1 }];
  const mean = (value: (r: AuditReport) => number | null) => {
    const scored = weighted.filter((w) => value(w.report) !== null);
    const total = scored.reduce((n, w) => n + w.urls, 0);
    return total ? Math.round(scored.reduce((n, w) => n + value(w.report)! * w.urls, 0) / total) : null;
  };
  const checkIds = [...new Set(weighted.flatMap((w) => w.report.checks.map((c) => c.id)))];
  const coverage = Object.fromEntries(
    checkIds.map((id) => [
      id,
      mean((r) => {
        const c = r.checks.find((x) => x.id === id);
        return !c || c.weight === 0 || c.status === 'info' ? null : c.status === 'fail' ? 0 : 100;
      }),
    ]),
  );

  return {
    site: origin,
    auditedAt: new Date().toISOString(),
    score: mean((r) => r.score) ?? home.score,
    pillars: {
      discoverability: mean((r) => r.pillars.discoverability),
      retrievability: mean((r) => r.pillars.retrievability),
      understandability: mean((r) => r.pillars.understandability),
    },
    coverage,
    totalUrls: urls.length,
    locales,
    home,
    templates,
    issues: aggregateIssues(home, audited, urls.length),
  };
}

/** Audits several sites one after another (polite to each host) for a side-by-side comparison. */
export async function compareSites(inputs: string[], opts: SiteOptions = {}): Promise<(SiteReport | { site: string; error: string })[]> {
  const out: (SiteReport | { site: string; error: string })[] = [];
  for (const input of inputs) {
    try {
      out.push(await auditSite(input, opts));
    } catch (e) {
      out.push({ site: input, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

export function templateKey(pathname: string): { locale: string; pattern: string } {
  const segs = pathname.split('/').filter(Boolean);
  const locale = segs.length > 1 && LOCALE.test(segs[0]!) ? segs.shift()!.toLowerCase() : 'default';
  const pattern = segs.length ? `/${segs[0]}${'/*'.repeat(segs.length - 1)}` : '/';
  return { locale, pattern };
}

/**
 * What a sample can be extrapolated to. Markup comes from the template, so one sample speaks for every
 * URL of that shape. Indexability is usually a per-page editor setting (noindex, canonical override),
 * so it counts only the sampled page. Site-wide checks (robots.txt, sitemap) are judged once, on the home page.
 */
const SCOPE: Record<string, 'site' | 'page'> = {
  'robots-rules': 'site',
  'bot-access': 'site',
  sitemap: 'site',
  'llms-txt': 'site',
  indexability: 'page',
};

function aggregateIssues(home: AuditReport, templates: TemplateResult[], totalUrls: number): SiteIssue[] {
  const issues = new Map<string, SiteIssue>();
  const add = (report: AuditReport, urls: number, pattern: string, isHome: boolean) => {
    for (const c of report.checks) {
      if (c.status !== 'fail' && c.status !== 'warn') continue;
      const scope = SCOPE[c.id] ?? 'template';
      if (scope === 'site' && !isHome) continue;
      const issue = issues.get(c.id) ?? { checkId: c.id, title: c.title, status: c.status, urlsAffected: 0, patterns: [] };
      if (c.status === 'fail') issue.status = 'fail';
      issue.urlsAffected += scope === 'site' ? totalUrls : scope === 'page' ? 1 : urls;
      issue.patterns.push(scope === 'site' ? 'site-wide' : scope === 'page' ? `${pattern} (sampled page only)` : pattern);
      issues.set(c.id, issue);
    }
  };
  add(home, 1, '/', true);
  for (const t of templates) add(t.report!, t.urls, t.pattern, false);
  return [...issues.values()].sort((a, b) => Number(b.status === 'fail') - Number(a.status === 'fail') || b.urlsAffected - a.urlsAffected);
}

async function sitemapUrls(origin: string, fetcher: Fetcher): Promise<string[]> {
  const robots = await fetcher(`${origin}/robots.txt`);
  const declared = parseRobots(`${origin}/robots.txt`, robots.status === 200 ? robots.body : '').getSitemaps();
  const queue = declared.length ? declared : [`${origin}/sitemap.xml`];
  const urls: string[] = [];
  // Bounded walk: sitemap indexes can nest and run to thousands of files.
  for (let fetched = 0; queue.length && fetched < 20 && urls.length < MAX_SITEMAP_URLS; fetched++) {
    const res = await fetcher(queue.shift()!, SITEMAP_LIMITS);
    if (res.status !== 200) continue;
    const locs = [...res.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'));
    if (/<sitemapindex[\s>]/i.test(res.body)) queue.push(...locs);
    else urls.push(...locs);
  }
  return urls.slice(0, MAX_SITEMAP_URLS);
}

/** Each template audit re-reads robots.txt, the sitemap and llms.txt; fetch each once. */
function memoize(fetcher: Fetcher): Fetcher {
  const cache = new Map<string, Promise<FetchResult>>();
  return (url, opts) => {
    const key = `${opts?.userAgent ?? ''}|${url}`;
    if (!cache.has(key)) cache.set(key, fetcher(url, opts));
    return cache.get(key)!;
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function safeUrl(u: string): URL | undefined {
  try {
    return new URL(u);
  } catch {
    return undefined;
  }
}
