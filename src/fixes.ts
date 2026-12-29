import { commerce } from './checks/commerce.js';
import { structuredData } from './checks/structuredData.js';
import { createFetcher, type Fetcher } from './fetch.js';
import { extractFacts, type PageFacts } from './html.js';
import { analyzeLogs } from './logs/analyze.js';
import { auditSite, templateKey, type SiteReport } from './site.js';
import type { AuditContext, AuditReport, Status } from './types.js';

export type PageType = 'home' | 'product' | 'article' | 'webpage';

export interface FieldMapping {
  field: string;
  /** Value read from the sample page; absent when the page does not show it. */
  sample?: string;
  /** Where on the sample page the value was found. */
  foundIn: string;
  /** What the template should read it from: a developer maps this to the real content-type property. */
  cmsSource: string;
}

export interface FixProposal {
  slug: string;
  pattern: string;
  urls: number;
  sample: string;
  pageType: PageType;
  /** The findings this fix answers. */
  reasons: string[];
  /** AI-crawler fetches of this template's pages in the supplied logs. */
  aiDemand?: number;
  jsonLd: Record<string, unknown>[];
  mapping: FieldMapping[];
  /** Our own checks re-run against the generated markup: what the fix achieves as proposed. */
  selfCheck: { structuredData: Status; commerce: Status; remaining: string[] };
  effort: 'S' | 'M';
  razor: string;
  ticket: string;
}

export interface FixOptions {
  fetcher?: Fetcher;
  maxTemplates?: number;
  /** Server logs: orders fixes by what AI crawlers actually read. */
  logs?: string[];
}

/**
 * Turns a site audit into implementable fixes, one per template that fails structured data or product
 * data. Values come from each template's sample page; property names in the CMS cannot be known from
 * outside, so every field carries a mapping row for the developer instead of a guess.
 */
export async function generateFixes(url: string, opts: FixOptions = {}): Promise<{ site: SiteReport; fixes: FixProposal[] }> {
  const fetcher = opts.fetcher ?? createFetcher();
  const site = await auditSite(url, { fetcher, maxTemplates: opts.maxTemplates });

  const demand = new Map<string, number>();
  if (opts.logs?.length) {
    const logs = await analyzeLogs(opts.logs, { fetcher, verify: false });
    for (const p of logs.topAiPages) {
      const { pattern } = templateKey(p.path);
      demand.set(pattern, (demand.get(pattern) ?? 0) + p.aiHits);
    }
  }

  const candidates: { pattern: string; urls: number; report: AuditReport }[] = [
    { pattern: '/', urls: 1, report: site.home },
    ...site.templates.filter((t) => t.report).map((t) => ({ pattern: t.pattern, urls: t.urls, report: t.report! })),
  ];

  const fixes: FixProposal[] = [];
  for (const c of candidates) {
    const failing = c.report.checks.filter((k) => (k.id === 'structured-data' || k.id === 'commerce') && (k.status === 'fail' || k.status === 'warn'));
    if (!failing.length) continue;
    const page = await fetcher(c.report.finalUrl);
    if (page.status !== 200) continue;
    const facts = extractFacts(page.body);
    fixes.push(buildFix(c.pattern, c.urls, c.report.finalUrl, facts, failing.flatMap((k) => k.findings.filter((f) => f.status !== 'pass' && f.status !== 'info').map((f) => f.message)), demand.get(c.pattern)));
  }

  fixes.sort((a, b) => (b.aiDemand ?? 0) - (a.aiDemand ?? 0) || Number(b.pageType === 'product') - Number(a.pageType === 'product') || b.urls - a.urls);
  return { site, fixes };
}

export function inferPageType(url: string, facts: PageFacts): PageType {
  const path = new URL(url).pathname;
  if (path.replace(/\/+$/, '') === '') return 'home';
  if (facts.productSignals.length || facts.prices.length) return 'product';
  if (facts.og['og:type']?.toLowerCase() === 'article' || /\/(blog|news|articles?|insights|press|stories)\//i.test(path)) return 'article';
  return 'webpage';
}

export function buildFix(pattern: string, urls: number, sample: string, facts: PageFacts, reasons: string[], aiDemand?: number): FixProposal {
  const pageType = inferPageType(sample, facts);
  const origin = new URL(sample).origin;
  const titleParts = facts.title ? decodeEntities(facts.title).split(/\s[|–]\s/) : [];
  const siteName = facts.og['og:site_name'] ?? (titleParts.length > 1 ? titleParts.at(-1)!.trim() : undefined);
  const h1Text = facts.headings.find((h) => h.level === 1)?.text;
  // The heading, or the title minus its " | Site" suffix: and say which, so the mapping is truthful.
  const heading = h1Text ? { value: decodeEntities(h1Text), from: '<h1>' } : titleParts[0] ? { value: titleParts[0].trim(), from: '<title> (no <h1> on the page)' } : undefined;
  const description = facts.metaDescription ? decodeEntities(facts.metaDescription) : undefined;
  const image = facts.og['og:image'];
  const mapping: FieldMapping[] = [];
  const map = (field: string, sample: string | undefined, foundIn: string, cmsSource: string) => {
    mapping.push({ field, sample, foundIn: sample ? foundIn : 'not shown on the page', cmsSource });
    return sample;
  };

  const jsonLd: Record<string, unknown>[] = [];
  if (pageType === 'home') {
    jsonLd.push(
      clean({
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: map('name', siteName, 'og:site_name / <title>', 'Site settings: company name'),
        url: origin,
        logo: map('logo', image, 'og:image', 'Site settings: logo asset (a square logo, not a hero image)'),
        sameAs: facts.socialLinks.length ? facts.socialLinks : undefined,
      }),
      clean({ '@context': 'https://schema.org', '@type': 'WebSite', name: siteName, url: origin }),
    );
    map('sameAs', facts.socialLinks.join(', ') || undefined, 'social links in the page', 'Site settings: social profile URLs');
  } else {
    if (pageType === 'product') {
      const sku = facts.productAttrs['sku'];
      const attrName = facts.productAttrs['name'] ? decodeEntities(facts.productAttrs['name']) : undefined;
      const price = facts.prices[0];
      const { amount, currency } = splitPrice(price);
      jsonLd.push(
        clean({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: map('name', attrName ?? heading?.value, attrName ? 'data-*-product-name attribute' : (heading?.from ?? ''), 'Product: display name'),
          description: map('description', description, 'meta description', 'Product: short description'),
          image: map('image', image, 'og:image', 'Product: primary image (absolute URL)'),
          sku: map('sku', sku, 'data-*-product-sku attribute (analytics)', 'Product/variant: code or SKU'),
          brand: siteName ? { '@type': 'Brand', name: map('brand', siteName, 'og:site_name / <title>', 'Product: brand, or the company name') } : undefined,
          offers: amount
            ? clean({
                '@type': 'Offer',
                price: map('offers.price', amount, 'price text on the page', 'Price service: the list price shown on the page'),
                priceCurrency: map('offers.priceCurrency', currency, 'currency symbol', 'Market / price currency'),
                availability: map('offers.availability', undefined, '', 'Inventory: InStock / OutOfStock / PreOrder'),
                url: sample,
              })
            : undefined,
        }),
      );
      map('gtin', undefined, '', 'Product: GTIN/UPC if the catalogue has one');
    } else if (pageType === 'article') {
      jsonLd.push(
        clean({
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: map('headline', heading?.value, heading?.from ?? '', 'Page: heading'),
          description: map('description', description, 'meta description', 'Page: teaser / meta description'),
          image: map('image', image, 'og:image', 'Page: listing image'),
          datePublished: map('datePublished', undefined, '', 'Page: StartPublish date (ISO 8601)'),
          author: siteName ? { '@type': 'Organization', name: siteName } : undefined,
        }),
      );
    } else {
      jsonLd.push(
        clean({
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: map('name', heading?.value, heading?.from ?? '', 'Page: heading'),
          description: map('description', description, 'meta description', 'Page: meta description'),
          url: sample,
        }),
      );
    }
    jsonLd.push(breadcrumbs(sample));
    map('breadcrumb', jsonLd.at(-1) && 'from the URL path', 'URL path segments', 'Content tree: ancestor pages\' names and URLs (the URL slugs are a stand-in)');
  }

  const selfCheck = check(sample, facts, jsonLd);
  const effort = pageType === 'product' ? 'M' : 'S';
  // Depth is part of the identity: /Products/*/* and /Products/*/*/* are different templates.
  const depth = (pattern.match(/\*/g) ?? []).length;
  const slug = pattern === '/' ? 'home' : `${pattern.split('/')[1]!.replace(/[^\w]+/g, '-')}-${depth}`;
  const fix: FixProposal = { slug, pattern, urls, sample, pageType, reasons, aiDemand, jsonLd, mapping, selfCheck, effort, razor: '', ticket: '' };
  fix.razor = toRazor(fix);
  fix.ticket = toTicket(fix);
  return fix;
}

/** Re-runs the structured-data and commerce checks as if the page carried the generated markup. */
function check(url: string, facts: PageFacts, jsonLd: Record<string, unknown>[]): FixProposal['selfCheck'] {
  const withFix: PageFacts = { ...facts, jsonLd: jsonLd.map((j) => JSON.stringify(j)), microdataTypes: [] };
  const ctx = { facts: withFix, page: { finalUrl: url } } as unknown as AuditContext;
  const sd = structuredData(ctx) as Awaited<ReturnType<typeof structuredData>>;
  const com = commerce(ctx) as Awaited<ReturnType<typeof commerce>>;
  const remaining = [...sd.findings, ...com.findings].filter((f) => f.status === 'warn' || f.status === 'fail').map((f) => f.message);
  return { structuredData: sd.status, commerce: com.status, remaining };
}

function breadcrumbs(url: string): Record<string, unknown> {
  const u = new URL(url);
  const segs = u.pathname.split('/').filter(Boolean);
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: segs.map((s, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      item: `${u.origin}/${segs.slice(0, i + 1).join('/')}/`,
    })),
  };
}

function splitPrice(price: string | undefined): { amount?: string; currency?: string } {
  if (!price) return {};
  const currency = price.includes('€') || /EUR/.test(price) ? 'EUR' : price.includes('£') || /GBP/.test(price) ? 'GBP' : 'USD';
  const digits = price.replace(/[^\d.,]/g, '');
  // "1.234,56" (EU) vs "1,234.56" (US): the last separator is the decimal one.
  const amount = /,\d{2}$/.test(digits) ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  return { amount, currency };
}

/**
 * Undoes entity encoding that survived HTML parsing, i.e. text that was encoded twice at the source
 * (Cambro's meta description renders "industry&#39;s"). Loops because some sources encode three times.
 */
export function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
  let prev: string;
  let out = s;
  do {
    prev = out;
    out = out.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (named[e.toLowerCase()] ?? m),
    );
  } while (out !== prev);
  return out;
}

/** Drops undefined members so the example is valid, minimal JSON-LD. */
function clean(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

const RAZOR_TYPE: Record<PageType, string> = {
  home: 'StartPage',
  product: 'ProductPage /* or the Commerce variant/product content type */',
  article: 'ArticlePage',
  webpage: 'StandardPage',
};

/** An Optimizely CMS (ASP.NET Core) partial. Property names are placeholders for the developer to map. */
function toRazor(fix: FixProposal): string {
  const json = JSON.stringify(fix.jsonLd[0], null, 2);
  return [
    `@* ${fix.slug}: structured data for the ${fix.pattern} template (${fix.urls} URLs).`,
    `   Generated by GEO-Auditor from ${fix.sample}.`,
    `   Replace each TODO with the content-type property named in the ticket's field mapping. *@`,
    `@model TODO_${RAZOR_TYPE[fix.pageType].split(' ')[0]}  @* ${RAZOR_TYPE[fix.pageType]} *@`,
    `@{`,
    `    // Target shape, filled with the sample page's values:`,
    ...json.split('\n').map((l) => `    // ${l}`),
    `    var data = new Dictionary<string, object?>`,
    `    {`,
    `        ["@context"] = "https://schema.org",`,
    `        ["@type"] = "${String(fix.jsonLd[0]!['@type'])}",`,
    ...fix.mapping
      .filter((m) => !m.field.includes('.') && m.field !== 'breadcrumb' && m.field !== 'gtin')
      .map((m) => `        ["${m.field}"] = null, // TODO: ${m.cmsSource}${m.sample ? `  (sample: ${JSON.stringify(m.sample).slice(0, 60)})` : ''}`),
    `    };`,
    `    // Omit empty fields: schema.org treats "" as a value, crawlers treat it as wrong.`,
    `    var json = System.Text.Json.JsonSerializer.Serialize(data.Where(kv => kv.Value is not null).ToDictionary(kv => kv.Key, kv => kv.Value));`,
    `}`,
    `@* Html.Raw is safe here ONLY because System.Text.Json's default encoder escapes < > & as \\u003C etc.,`,
    `   so a value containing "</script>" cannot close the tag. Do not swap in an unsafe encoder. *@`,
    `<script type="application/ld+json">@Html.Raw(json)</script>`,
  ].join('\n');
}

const ICON: Record<Status, string> = { pass: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️' };

function toTicket(fix: FixProposal): string {
  const typeName = fix.jsonLd.map((j) => j['@type']).join(' + ');
  return [
    `# Add ${typeName} structured data to the \`${fix.pattern}\` template`,
    '',
    `**Reach:** ${fix.urls} URL(s) render this template${fix.aiDemand ? ` · **${fix.aiDemand} AI-crawler fetches** in the supplied logs` : ''} · **Effort:** ${fix.effort} · Sample: ${fix.sample}`,
    '',
    '## Why',
    '',
    ...fix.reasons.map((r) => `- ${r}`),
    '',
    'AI assistants and search engines read structured data to know what a page is: its name, price, brand and place in the site. Without it they infer from layout text, or cite a competitor whose page states it.',
    '',
    '## Target markup (filled from the sample page)',
    '',
    '```json',
    JSON.stringify(fix.jsonLd.length === 1 ? fix.jsonLd[0] : fix.jsonLd, null, 2),
    '```',
    '',
    '## Field mapping',
    '',
    '| Field | Sample value | Found on the page in | Map from (CMS) |',
    '|---|---|---|---|',
    ...fix.mapping.map((m) => `| \`${m.field}\` | ${m.sample ? `\`${m.sample.slice(0, 60)}\`` : '—'} | ${m.foundIn} | ${m.cmsSource} |`),
    '',
    `## After this fix (re-checked by GEO-Auditor)`,
    '',
    `Structured data ${ICON[fix.selfCheck.structuredData]} · Product data ${ICON[fix.selfCheck.commerce]}`,
    ...(fix.selfCheck.remaining.length ? ['', 'Still open after this fix:', ...fix.selfCheck.remaining.map((r) => `- ${r}`)] : []),
    '',
    '## Acceptance criteria',
    '',
    `1. ${fix.sample} carries the markup above, with values from the content, not hard-coded.`,
    '2. https://validator.schema.org reports no errors for the sample URL.',
    `3. \`geo-audit page ${fix.sample}\` shows Structured data ✅${fix.pageType === 'product' ? ' and Product data ✅ (⚠️ acceptable only for fields the catalogue does not hold)' : ''}.`,
    '4. Two other URLs of the same template carry their own values (spot-check name and URL).',
    '5. A value containing `</script>` or quotes renders safely (encoded), and the page still validates.',
    '',
    '## Implementation sketch (Optimizely CMS, Razor)',
    '',
    '```cshtml',
    fix.razor,
    '```',
  ].join('\n');
}
