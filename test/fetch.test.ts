import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { auditUrl } from '../src/audit.js';
import { createFetcher, type Fetcher } from '../src/fetch.js';

let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe('createFetcher (real HTTP, local server)', () => {
  it('retries once after a 429 instead of reporting the throttle as the answer', async () => {
    let hits = 0;
    const base = await serve((_, res) => {
      hits++;
      res.writeHead(hits === 1 ? 429 : 200).end('ok');
    });
    const r = await createFetcher({ retryDelayMs: 10 })(`${base}/`);
    expect([r.status, r.body, hits]).toEqual([200, 'ok', 2]);
  });

  it('keeps the part of a body that arrived before the timeout', async () => {
    const base = await serve((_, res) => {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.write('<urlset><url><loc>https://a.test/1</loc></url>'); // ...then stall, like a 5.7 MB sitemap on a slow origin
    });
    const r = await createFetcher({ timeoutMs: 300 })(`${base}/sitemap.xml`);
    expect(r.status).toBe(200);
    expect(r.truncated).toBe(true);
    expect(r.body).toContain('<loc>https://a.test/1</loc>');
    expect(r.error).toMatch(/timed out/);
  });

  it('cuts a body at the size cap', async () => {
    const base = await serve((_, res) => res.end('x'.repeat(5_000)));
    const r = await createFetcher({ maxBytes: 1_000 })(`${base}/`);
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBeLessThanOrEqual(1_000);
  });
});

describe('sitemap check', () => {
  it('reports an unreachable sitemap as a warning, never as "no sitemap"', async () => {
    const html = '<html lang="en"><head><title>A normal page title</title></head><body><h1>x</h1></body></html>';
    const fetcher: Fetcher = async (url) =>
      url.endsWith('/sitemap.xml')
        ? { url, finalUrl: url, status: 0, headers: {}, body: '', truncated: false, error: 'timed out after 60000 ms' }
        : { url, finalUrl: url, status: url.endsWith('/') ? 200 : 404, headers: {}, body: html, truncated: false };
    const report = await auditUrl('https://example.com/', { fetcher, probeBots: false });
    const s = report.checks.find((c) => c.id === 'sitemap')!;
    expect(s.status).toBe('warn');
    expect(s.findings.at(-1)!.message).toContain('could not be read (timed out');
  });
});
