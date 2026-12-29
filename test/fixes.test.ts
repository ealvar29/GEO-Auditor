import { describe, expect, it } from 'vitest';
import { buildFix, inferPageType } from '../src/fixes.js';
import { extractFacts } from '../src/html.js';
import { kqlQueries } from '../src/kql.js';

// Shaped like the real Cambro product page: price as text, SKU only in an analytics attribute, no markup.
const CAMBRO_LIKE = `<html lang="en"><head>
  <title>CamSquares® Classic Food Storage Containers - Camwear® | Cambro</title>
  <meta name="description" content="Square, space-saving food storage containers.">
  <meta property="og:image" content="https://www.cambro.com/media/x.jpg">
  </head><body>
  <div data-ga-product-name="CamSquares® Classic Food Storage Containers - Camwear®" data-ga-product-sku="8SFSCW135">
    <h1>CamSquares® Classic Food Storage Containers - Camwear®</h1><span>$25.10</span>
  </div>
  <a href="https://www.linkedin.com/company/cambro/">LinkedIn</a></body></html>`;
const PRODUCT_URL = 'https://www.cambro.com/Products/food-storage/square/camsquares/camwear/';

describe('buildFix', () => {
  const fix = buildFix('/Products/*/*/*/*', 88, PRODUCT_URL, extractFacts(CAMBRO_LIKE), ['A price is shown on the page ($25.10) but no Product markup declares it.']);

  it('proposes Product + BreadcrumbList filled with the page\'s real values', () => {
    expect(fix.pageType).toBe('product');
    expect(fix.jsonLd.map((j) => j['@type'])).toEqual(['Product', 'BreadcrumbList']);
    expect(fix.jsonLd[0]).toMatchObject({
      name: 'CamSquares® Classic Food Storage Containers - Camwear®',
      sku: '8SFSCW135',
      brand: { '@type': 'Brand', name: 'Cambro' },
      offers: { '@type': 'Offer', price: '25.10', priceCurrency: 'USD' },
    });
  });

  it('passes the auditor\'s own checks, leaving only what the page cannot show', () => {
    expect(fix.selfCheck.structuredData).toBe('pass');
    expect(fix.selfCheck.commerce).toBe('warn'); // availability: not on the page, must come from inventory
    expect(fix.selfCheck.remaining.join(' ')).toContain('availability');
  });

  it('records where each value came from, and flags what must be mapped from the CMS', () => {
    const sku = fix.mapping.find((m) => m.field === 'sku')!;
    expect(sku).toMatchObject({ sample: '8SFSCW135', foundIn: 'data-*-product-sku attribute (analytics)' });
    expect(fix.mapping.find((m) => m.field === 'offers.availability')).toMatchObject({ sample: undefined, foundIn: 'not shown on the page' });
  });

  it('writes a ticket and a Razor partial that encodes safely', () => {
    expect(fix.ticket).toContain('# Add Product + BreadcrumbList structured data to the `/Products/*/*/*/*` template');
    expect(fix.ticket).toContain('**Reach:** 88 URL(s)');
    expect(fix.razor).toContain('System.Text.Json.JsonSerializer.Serialize');
    expect(fix.razor).toContain('<script type="application/ld+json">@Html.Raw(json)</script>');
    expect(fix.effort).toBe('M');
  });

  it('proposes Organization with sameAs on the home page', () => {
    const home = buildFix('/', 1, 'https://www.cambro.com/', extractFacts(CAMBRO_LIKE), []);
    expect(home.pageType).toBe('home');
    expect(home.jsonLd[0]).toMatchObject({ '@type': 'Organization', name: 'Cambro', sameAs: ['https://www.linkedin.com/company/cambro/'] });
    expect(home.selfCheck.structuredData).toBe('pass');
  });

  it('gives distinct slugs to templates that share a first segment', () => {
    const a = buildFix('/Products/*/*', 1, PRODUCT_URL, extractFacts(CAMBRO_LIKE), []);
    const b = buildFix('/Products/*/*/*', 1, PRODUCT_URL, extractFacts(CAMBRO_LIKE), []);
    expect([a.slug, b.slug]).toEqual(['Products-2', 'Products-3']);
  });

  it('falls back to the title without its site suffix, says so, and decodes double-encoded text', () => {
    const html = '<html><head><title>Camwear® Food Pans | Cambro</title><meta name="description" content="industry&amp;#39;s largest"></head><body></body></html>';
    const f = buildFix('/Industries/*/*', 1, 'https://www.cambro.com/Industries/a/b/', extractFacts(html), []);
    expect(f.jsonLd[0]).toMatchObject({ name: 'Camwear® Food Pans', description: "industry's largest" });
    expect(f.mapping.find((m) => m.field === 'name')!.foundIn).toBe('<title> (no <h1> on the page)');
  });

  it('reads European prices', () => {
    const eu = buildFix('/p/*', 1, 'https://shop.test/p/x/', extractFacts(CAMBRO_LIKE.replace('$25.10', '1.234,56 €')), []);
    expect(eu.jsonLd[0]).toMatchObject({ offers: { price: '1234.56', priceCurrency: 'EUR' } });
  });
});

describe('inferPageType', () => {
  const plain = extractFacts('<html><body><h1>About</h1></body></html>');
  it.each([
    ['https://a.test/', 'home'],
    ['https://a.test/blog/my-post/', 'article'],
    ['https://a.test/about/', 'webpage'],
  ])('%s → %s', (url, type) => expect(inferPageType(url, plain)).toBe(type));
});

describe('kqlQueries', () => {
  const qs = kqlQueries(14);
  it('counts with sum(itemCount) so sampled telemetry is not undercounted', () => {
    for (const q of qs) expect(q.query).toMatch(/sum\(itemCount\)/);
  });
  it('matches ChatGPT-User before any shorter token', () => {
    const q = qs[0]!.query;
    expect(q.indexOf('"ChatGPT-User"')).toBeLessThan(q.indexOf('"GPTBot"'));
    expect(q).toContain('ago(14d)');
  });
});
