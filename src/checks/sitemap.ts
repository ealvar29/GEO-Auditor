import { SITEMAP_LIMITS } from '../fetch.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

const LOC = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;

export const sitemap: Check = async (ctx) => {
  const title = 'XML sitemap';
  const findings: Finding[] = [];
  const declared = ctx.robots.getSitemaps();
  if (!declared.length) {
    findings.push({
      status: 'warn',
      message: 'robots.txt does not declare a sitemap.',
      fix: `Add "Sitemap: ${ctx.origin}/sitemap.xml" to robots.txt.`,
    });
  }

  const sitemapUrl = declared[0] ?? `${ctx.origin}/sitemap.xml`;
  const res = await ctx.fetcher(sitemapUrl, SITEMAP_LIMITS);
  // No answer is not the same as no sitemap: never report a timeout as a missing file.
  if (res.status === 0) {
    findings.push({
      status: 'warn',
      message: `${sitemapUrl} could not be read (${res.error}). Crawlers with tighter time budgets may give up on it too.`,
      fix: 'Split a large sitemap into a sitemap index of smaller files, and check the server responds quickly.',
    });
    return result('sitemap', title, 'discoverability', 2, findings);
  }
  if (res.status !== 200) {
    findings.push({
      status: 'fail',
      message: `${sitemapUrl} returned ${res.status}.`,
      fix: 'Publish an XML sitemap and reference it from robots.txt.',
    });
    return result('sitemap', title, 'discoverability', 2, findings);
  }
  if (res.truncated) {
    findings.push({ status: 'info', message: `${sitemapUrl} is large; read the first ${Math.round(res.body.length / 1e6)} MB as a sample.` });
  }

  let locs = extractLocs(res.body);
  let urlsetSource = sitemapUrl;
  if (/<sitemapindex[\s>]/i.test(res.body)) {
    findings.push({ status: 'info', message: `${sitemapUrl} is a sitemap index of ${locs.length} sitemap(s); sampled the first.` });
    if (locs[0]) {
      const child = await ctx.fetcher(locs[0], SITEMAP_LIMITS);
      urlsetSource = locs[0];
      locs = child.status === 200 ? extractLocs(child.body) : [];
    }
  } else if (!/<urlset[\s>]/i.test(res.body)) {
    findings.push({
      status: 'fail',
      message: `${sitemapUrl} is not an XML sitemap (no <urlset> or <sitemapindex>).`,
      fix: 'Serve a valid sitemaps.org XML document at this URL.',
    });
    return result('sitemap', title, 'discoverability', 2, findings);
  }

  // A sitemap pointing at another environment's host is a classic DB-restore leftover.
  const host = new URL(ctx.page.finalUrl).hostname;
  const foreign = locs.filter((l) => hostOf(l) !== host);
  if (foreign.length) {
    const hosts = [...new Set(foreign.map(hostOf))].slice(0, 3).join(', ');
    findings.push({
      status: 'fail',
      message: `${foreign.length} of ${locs.length} URLs in ${urlsetSource} point at another host (${hosts}).`,
      fix: `Regenerate the sitemap so every <loc> uses ${host}.`,
    });
  } else if (locs.length) {
    findings.push({ status: 'pass', message: `${urlsetSource} lists ${locs.length} URL(s), all on ${host}.` });
  } else {
    findings.push({ status: 'warn', message: `${urlsetSource} lists no URLs.`, fix: 'Check the sitemap generator configuration.' });
  }
  return result('sitemap', title, 'discoverability', 2, findings);
};

const extractLocs = (xml: string) => [...xml.matchAll(LOC)].map((m) => m[1]!.replace(/&amp;/g, '&'));

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '(invalid URL)';
  }
}
