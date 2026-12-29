import { describe, expect, it } from 'vitest';
import { auditUrl } from '../src/audit.js';
import type { FetchResult, Fetcher } from '../src/fetch.js';
import { extractFacts } from '../src/html.js';
import { auditSite, templateKey } from '../src/site.js';
import type { AuditReport } from '../src/types.js';

const filler = Array.from({ length: 200 }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}`).join(' ');
const page = (head: string, body: string) =>
  `<html lang="en"><head><title>Square food storage container</title><meta name="description" content="d">` +
  `<link rel="canonical" href="https://shop.test/p/x/">${head}</head><body><h1>Container</h1><p>${filler}</p>${body}</body></html>`;

const ld = (obj: unknown) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const FULL_PRODUCT = {
  '@context': 'https://schema.org',
  '@type': 'Product',
  name: 'Container',
  image: 'https://shop.test/x.jpg',
  description: 'A container.',
  brand: { '@type': 'Brand', name: 'Shop' },
  sku: 'ABC123',
  offers: { '@type': 'Offer', price: '25.10', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
};

function fetcherFor(routes: Record<string, string>): Fetcher {
  return async (url) => {
    const body = routes[url];
    const r: FetchResult = { url, finalUrl: url, status: body === undefined ? 404 : 200, headers: {}, body: body ?? '', truncated: false };
    return r;
  };
}

const auditPage = (html: string) => auditUrl('https://shop.test/p/x/', { fetcher: fetcherFor({ 'https://shop.test/p/x/': html }), probeBots: false });
const commerce = (r: AuditReport) => r.checks.find((c) => c.id === 'commerce')!;

describe('extractFacts commerce signals', () => {
  it('finds visible prices, analytics product attributes and microdata types', () => {
    const f = extractFacts(
      page('', '<div data-ga-product-sku="8SFSCW135"><span>$25.10</span></div><div itemscope itemtype="https://schema.org/Offer"></div>'),
    );
    expect(f.prices).toEqual(['$25.10']);
    expect(f.productSignals).toContain('data-ga-product-sku');
    expect(f.microdataTypes).toEqual(['Offer']);
  });

  it('ignores prices inside scripts', () => {
    expect(extractFacts(page('', '<script>var p = "$99.00";</script>')).prices).toEqual([]);
  });
});

describe('commerce check', () => {
  it('is skipped (unscored) on a page with no product signals', async () => {
    const c = commerce(await auditPage(page('', '')));
    expect(c.status).toBe('info');
    expect(c.weight).toBe(0);
  });

  it('fails a page that shows a price but declares no Product (the Cambro case)', async () => {
    const c = commerce(await auditPage(page('', '<div data-ga-product-sku="8SFSCW135">$25.10</div>')));
    expect(c.status).toBe('fail');
    expect(c.findings[0]!.message).toContain('A price is shown on the page ($25.10)');
  });

  it('passes a complete Product', async () => {
    expect(commerce(await auditPage(page(ld(FULL_PRODUCT), '$25.10'))).status).toBe('pass');
  });

  it('fails a Product without price, and warns on missing identifiers', async () => {
    const { offers, sku, ...rest } = FULL_PRODUCT;
    const c = commerce(await auditPage(page(ld({ ...rest, offers: { '@type': 'Offer', availability: offers.availability } }), '')));
    expect(c.status).toBe('fail');
    expect(c.findings.map((f) => f.message).join(' ')).toMatch(/price or priceCurrency[\s\S]*no identifier/);
  });

  it('only warns on an offer-less Product when no price is shown (distributor-sold manufacturer)', async () => {
    const { offers, ...rest } = FULL_PRODUCT;
    expect(commerce(await auditPage(page(ld(rest), ''))).status).toBe('warn');
    expect(commerce(await auditPage(page(ld(rest), '<span>$12.00</span>'))).status).toBe('fail');
  });

  it('does not treat a bare product id (listing, cart widget) as a product page', async () => {
    expect(commerce(await auditPage(page('', '<div data-product-id="42"></div>'))).status).toBe('info');
  });

  it('reads offers from a ProductGroup variant', async () => {
    const { offers, ...rest } = FULL_PRODUCT;
    const group = { ...rest, '@type': 'ProductGroup', hasVariant: [{ '@type': 'Product', offers }] };
    expect(commerce(await auditPage(page(ld(group), ''))).status).toBe('pass');
  });

  it('finds a Product nested inside @graph', async () => {
    expect(commerce(await auditPage(page(ld({ '@context': 'https://schema.org', '@graph': [FULL_PRODUCT] }), ''))).status).toBe('pass');
  });
});

describe('content structure', () => {
  it('flags a double-encoded meta description (Cambro: "industry&#39;s")', async () => {
    const html = page('', '').replace('<meta name="description" content="d">', '<meta name="description" content="the industry&amp;#39;s largest">');
    const cs = (await auditPage(html)).checks.find((c) => c.id === 'content-structure')!;
    expect(cs.findings.map((f) => f.message).join(' ')).toContain('double-encoded: crawlers and AI answers see a literal "&#39;"');
  });
});

describe('structured data', () => {
  it('accepts microdata as structured data (not only JSON-LD)', async () => {
    const r = await auditPage(page('', '<div itemscope itemtype="https://schema.org/Article"></div>'));
    const sd = r.checks.find((c) => c.id === 'structured-data')!;
    expect(sd.status).toBe('pass');
    expect(sd.findings[0]!.message).toContain('microdata');
  });
});

describe('templateKey', () => {
  it.each([
    ['/', 'default', '/'],
    ['/Products/a/b/c/', 'default', '/Products/*/*/*'],
    ['/uk/Products/a/b/c/', 'uk', '/Products/*/*/*'],
    ['/fr-ca/about/', 'fr-ca', '/about'],
    ['/en/', 'default', '/en'], // a lone segment is a page, not a locale prefix
  ])('%s → %s %s', (path, locale, pattern) => expect(templateKey(path)).toEqual({ locale, pattern }));
});

describe('auditSite', () => {
  it('weights template findings by the URLs each template renders', async () => {
    const product = page('', '<div data-ga-product-sku="1">$10.00</div>');
    const article = page(ld({ '@context': 'https://schema.org', '@type': 'Article', headline: 'x' }), '');
    const productUrls = Array.from({ length: 30 }, (_, i) => `https://shop.test/products/c/p${i}/`);
    const routes: Record<string, string> = {
      'https://shop.test/': page(ld({ '@type': 'Organization', name: 'Shop' }), ''),
      'https://shop.test/robots.txt': 'User-agent: *\nAllow: /\nSitemap: https://shop.test/sitemap.xml',
      'https://shop.test/sitemap.xml': `<sitemapindex><sitemap><loc>https://shop.test/s1.xml</loc></sitemap></sitemapindex>`,
      'https://shop.test/s1.xml': `<urlset>${[...productUrls, 'https://shop.test/blog/a/', 'https://shop.test/blog/b/', 'https://shop.test/uk/products/c/p1/']
        .map((u) => `<url><loc>${u}</loc></url>`)
        .join('')}</urlset>`,
      'https://shop.test/blog/b/': article,
    };
    for (const u of productUrls) routes[u] = product;

    const site = await auditSite('https://shop.test/', { fetcher: fetcherFor(routes) });
    expect(site.totalUrls).toBe(33);
    expect(site.locales).toEqual({ default: 32, uk: 1 });
    expect(site.templates.map((t) => [t.pattern, t.urls])).toEqual([
      ['/products/*/*', 30],
      ['/blog/*', 2],
    ]);
    const commerceIssue = site.issues.find((i) => i.checkId === 'commerce')!;
    expect(commerceIssue).toMatchObject({ status: 'fail', urlsAffected: 30, patterns: ['/products/*/*'] });
    expect(site.coverage['commerce']).toBe(0);
    expect(site.coverage['structured-data']).toBe(Math.round((2 / 32) * 100));
  });

  it('counts a per-page noindex once, not once per URL of its template', async () => {
    const urls = Array.from({ length: 10 }, (_, i) => `https://shop.test/products/c/p${i}/`);
    const routes: Record<string, string> = {
      'https://shop.test/': page('', ''),
      'https://shop.test/sitemap.xml': `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`,
    };
    for (const u of urls) routes[u] = page('<meta name="robots" content="noindex">', '');
    const site = await auditSite('https://shop.test/', { fetcher: fetcherFor(routes) });
    expect(site.issues.find((i) => i.checkId === 'indexability')).toMatchObject({
      urlsAffected: 1,
      patterns: ['/products/*/* (sampled page only)'],
    });
  });
});
