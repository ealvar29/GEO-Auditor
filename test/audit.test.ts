import { describe, expect, it } from 'vitest';
import { auditUrl, normalizeUrl } from '../src/audit.js';
import type { FetchResult, Fetcher } from '../src/fetch.js';
import { extractFacts } from '../src/html.js';
import type { AuditReport } from '../src/types.js';

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}`).join(' ');

const GOOD_PAGE = `<!doctype html><html lang="en"><head>
  <title>Calcium chloride for dust control</title>
  <meta name="description" content="How calcium chloride controls dust on unpaved roads.">
  <meta property="og:title" content="t"><meta property="og:description" content="d">
  <link rel="canonical" href="https://example.com/">
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Ex"},{"@type":"WebSite"}]}</script>
</head><body><h1>Dust control</h1><h2>Why</h2><p>${words(300)}</p><script>var hidden = "${words(500)}";</script></body></html>`;

type Routes = Record<string, Partial<FetchResult> | ((ua?: string) => Partial<FetchResult>)>;

/** A fetcher that serves canned responses; anything unrouted is a 404. */
function fakeFetcher(routes: Routes): Fetcher {
  return async (url, opts) => {
    const route = routes[url];
    const r = typeof route === 'function' ? route(opts?.userAgent) : route;
    return { url, finalUrl: url, status: 404, headers: {}, body: '', truncated: false, ...r };
  };
}

const SITEMAP = '<?xml version="1.0"?><urlset><url><loc>https://example.com/</loc></url><url><loc>https://example.com/a</loc></url></urlset>';
const goodSite = (overrides: Routes = {}): Routes => ({
  'https://example.com/': { status: 200, body: GOOD_PAGE },
  'https://example.com/robots.txt': { status: 200, body: 'User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap.xml' },
  'https://example.com/sitemap.xml': { status: 200, body: SITEMAP },
  ...overrides,
});

const check = (r: AuditReport, id: string) => r.checks.find((c) => c.id === id)!;

describe('extractFacts', () => {
  it('counts only words a crawler sees without JavaScript', () => {
    const f = extractFacts(GOOD_PAGE);
    expect(f.wordCount).toBeGreaterThanOrEqual(300);
    expect(f.wordCount).toBeLessThan(320); // the 500 words inside <script> are excluded
    expect(f.title).toBe('Calcium chloride for dust control');
    expect(f.headings.map((h) => h.level)).toEqual([1, 2]);
    expect(f.jsonLd).toHaveLength(1);
  });

  it('flags an empty single-page-app mount point', () => {
    expect(extractFacts('<html><body><div id="root"></div></body></html>').emptyAppRoot).toBe(true);
    expect(extractFacts('<html><body><div id="root"><p>x</p></div></body></html>').emptyAppRoot).toBe(false);
  });
});

describe('auditUrl', () => {
  it('scores a well-formed site 100', async () => {
    const report = await auditUrl('example.com', { fetcher: fakeFetcher(goodSite()) });
    expect(report.pillars).toEqual({ discoverability: 100, retrievability: 100, understandability: 100 });
    expect(report.score).toBe(100);
  });

  it('fails robots when an AI-search crawler is blocked, but only notes a training block', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(
        goodSite({
          'https://example.com/robots.txt': {
            status: 200,
            body: 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: *\nAllow: /',
          },
        }),
      ),
    });
    const robots = check(report, 'robots-rules');
    expect(robots.status).toBe('fail');
    expect(robots.findings.find((f) => f.status === 'fail')!.message).toContain('OAI-SearchBot');
    expect(robots.findings.find((f) => f.status === 'info')!.message).toContain('GPTBot');
  });

  it('treats only a training-crawler block as a pass', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(goodSite({ 'https://example.com/robots.txt': { status: 200, body: 'User-agent: GPTBot\nDisallow: /' } })),
    });
    expect(check(report, 'robots-rules').status).toBe('pass');
  });

  it('fails robots when robots.txt is a 5xx', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(goodSite({ 'https://example.com/robots.txt': { status: 503 } })),
    });
    expect(check(report, 'robots-rules').status).toBe('fail');
  });

  it('detects a WAF that blocks a crawler user-agent', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(
        goodSite({
          'https://example.com/': (ua) => (ua?.includes('PerplexityBot') ? { status: 403, body: 'denied' } : { status: 200, body: GOOD_PAGE }),
        }),
      ),
    });
    const access = check(report, 'bot-access');
    expect(access.status).toBe('fail');
    expect(access.findings[0]!.message).toContain('PerplexityBot got 403');
  });

  it('refuses to audit when the auditor itself is challenged, instead of blaming the crawlers', async () => {
    const challenge = { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: '<title>Just a moment...</title>' };
    await expect(auditUrl('https://example.com/', { fetcher: fakeFetcher(goodSite({ 'https://example.com/': challenge })) })).rejects.toThrow(
      /bot-protection challenge/,
    );
  });

  it('reports a crawler that is challenged even when the status matches', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(
        goodSite({
          'https://example.com/': (ua) =>
            ua?.includes('GPTBot') ? { status: 200, headers: { 'cf-mitigated': 'challenge' }, body: '' } : { status: 200, body: GOOD_PAGE },
        }),
      ),
    });
    expect(check(report, 'bot-access').findings[0]!.message).toContain('GPTBot got a bot-protection challenge');
  });

  it('fails the sitemap when it points at another host (DB-restore leftover)', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(
        goodSite({ 'https://example.com/sitemap.xml': { status: 200, body: SITEMAP.replaceAll('example.com', 'int.example.com') } }),
      ),
    });
    const s = check(report, 'sitemap');
    expect(s.status).toBe('fail');
    expect(s.findings.at(-1)!.message).toContain('int.example.com');
  });

  it('fails a client-rendered page and a page without JSON-LD', async () => {
    const spa = '<html lang="en"><head><title>App shell page</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
    const report = await auditUrl('https://example.com/', { fetcher: fakeFetcher(goodSite({ 'https://example.com/': { status: 200, body: spa } })) });
    expect(check(report, 'rendering').status).toBe('fail');
    expect(check(report, 'rendering').findings[0]!.message).toContain('client-side rendering');
    expect(check(report, 'structured-data').status).toBe('fail');
  });

  it('fails noindex sent as an X-Robots-Tag header', async () => {
    const report = await auditUrl('https://example.com/', {
      fetcher: fakeFetcher(goodSite({ 'https://example.com/': { status: 200, body: GOOD_PAGE, headers: { 'x-robots-tag': 'noindex' } } })),
    });
    expect(check(report, 'indexability').status).toBe('fail');
  });

  it('never scores llms.txt', async () => {
    const report = await auditUrl('https://example.com/', { fetcher: fakeFetcher(goodSite()) });
    expect(check(report, 'llms-txt').weight).toBe(0);
    expect(report.score).toBe(100); // absent llms.txt costs nothing
  });
});

describe('normalizeUrl', () => {
  it('adds https:// to a bare host', () => expect(normalizeUrl('example.com')).toBe('https://example.com/'));
  it.each(['http://localhost:5000', 'http://127.0.0.1', 'http://10.1.2.3/x', 'http://192.168.0.1', 'http://[::1]/', 'http://169.254.169.254/latest'])(
    'refuses private target %s',
    (u) => expect(() => normalizeUrl(u)).toThrow(/private host/),
  );
  it('refuses non-HTTP schemes', () => expect(() => normalizeUrl('file:///etc/passwd')).toThrow(/http/));
  it('allows private targets when asked', () => expect(normalizeUrl('http://localhost:5000', true)).toBe('http://localhost:5000/'));
});
