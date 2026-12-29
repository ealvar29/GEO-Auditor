import { mkdtemp, writeFile } from 'node:fs/promises';
import { BlockList } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeLogs } from '../src/logs/analyze.js';
import { addCidr, aiReferralSource, matchBot, verify, type IpRanges } from '../src/logs/classify.js';
import { readLogRecords, type LogRecord } from '../src/logs/parse.js';

const UA = {
  gptbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  chatgptUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
  claudeUser: 'Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
  searchbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)',
  bing: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
};

function ranges(): IpRanges {
  const list = (...cidrs: string[]) => {
    const b = new BlockList();
    cidrs.forEach((c) => addCidr(b, c));
    return b;
  };
  return {
    byToken: new Map([
      ['GPTBot', list('20.0.0.0/24')],
      ['ChatGPT-User', list('20.0.1.0/24')],
      ['OAI-SearchBot', list('20.0.2.0/24', '2600:1f18::/32')],
    ]),
    cdn: list('104.16.0.0/13'),
  };
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'geo-logs-'));
});

async function records(name: string, content: string | Buffer): Promise<LogRecord[]> {
  const file = join(dir, name);
  await writeFile(file, content);
  const out: LogRecord[] = [];
  for await (const r of readLogRecords(file)) out.push(r);
  return out;
}

describe('readLogRecords', () => {
  it('parses W3C extended logs, decoding "+" in the user-agent', async () => {
    const [r] = await records(
      'w3c.log',
      '#Software: Microsoft Internet Information Services\n' +
        '#Fields: date time s-sitename cs-method cs-uri-stem cs-uri-query s-port cs-username c-ip cs(User-Agent) cs(Cookie) cs(Referer) cs-host sc-status sc-substatus sc-win32-status sc-bytes cs-bytes time-taken\n' +
        `2026-12-28 10:00:01 SITE GET /products/x/ - 443 - 20.0.0.5 ${UA.gptbot.replace(/ /g, '+')} - - www.cambro.com 200 0 0 100 200 15\n`,
    );
    // Lossy by design: IIS writes spaces as '+' and leaves a literal '+' alone, so "+https" decodes to " https".
    expect(r).toMatchObject({ ip: '20.0.0.5', path: '/products/x/', status: 200, host: 'www.cambro.com', userAgent: UA.gptbot.replace('+', ' ') });
    expect(r!.time?.toISOString()).toBe('2026-12-28T10:00:01.000Z');
  });

  it('parses Azure AppServiceHTTPLogs JSON, fields nested under "properties"', async () => {
    const line = JSON.stringify({
      time: '2026-12-28T10:00:02Z',
      category: 'AppServiceHTTPLogs',
      properties: { CIp: '20.0.1.9', CsHost: 'www.oxychem.com', CsUriStem: '/products/', CsUriQuery: 'a=1', ScStatus: 200, UserAgent: UA.chatgptUser, Referer: '' },
    });
    const [r] = await records('azure.json', line + '\n');
    expect(r).toMatchObject({ ip: '20.0.1.9', path: '/products/', query: 'a=1', status: 200, userAgent: UA.chatgptUser });
  });

  it('parses the older Azure {"records": [...]} wrapper', async () => {
    const body = JSON.stringify({ records: [{ time: '2026-12-28T10:00:00Z', properties: { CsUriStem: '/a', UserAgent: 'x', ScStatus: 404 } }, { properties: { CsUriStem: '/b', UserAgent: 'y' } }] });
    expect((await records('wrapped.json', body)).map((r) => [r.path, r.status])).toEqual([
      ['/a', 404],
      ['/b', undefined],
    ]);
  });

  it('parses Cloudflare Logpush JSON with nanosecond timestamps', async () => {
    const line = JSON.stringify({ ClientIP: '20.0.2.1', ClientRequestURI: '/shop/x?utm_source=chatgpt.com', ClientRequestUserAgent: UA.chrome, EdgeResponseStatus: 200, EdgeStartTimestamp: 1_798_000_000_000_000_000 });
    const [r] = await records('cf.jsonl', line);
    expect(r).toMatchObject({ path: '/shop/x', query: 'utm_source=chatgpt.com', status: 200 });
    expect(r!.time?.getUTCFullYear()).toBe(2026);
  });

  it('parses nginx/Apache combined logs, gzipped', async () => {
    const line = `20.0.0.7 - - [28/Dec/2026:10:15:32 +0000] "GET /about/?x=1 HTTP/1.1" 403 512 "-" "${UA.gptbot}"\n`;
    const [r] = await records('access.log.gz', gzipSync(line));
    expect(r).toMatchObject({ ip: '20.0.0.7', path: '/about/', query: 'x=1', status: 403, userAgent: UA.gptbot });
    expect(r!.time?.toISOString()).toBe('2026-12-28T10:15:32.000Z');
  });
});

describe('classification', () => {
  it('tells ChatGPT-User from GPTBot, and matches case-insensitively', () => {
    expect(matchBot(UA.chatgptUser)?.token).toBe('ChatGPT-User');
    expect(matchBot(UA.gptbot)?.token).toBe('GPTBot');
    expect(matchBot(UA.bing)?.token).toBe('Bingbot');
    expect(matchBot(UA.chrome)).toBeUndefined();
  });

  it('recognises AI referrals by referrer host or utm_source', () => {
    expect(aiReferralSource('https://chatgpt.com/', undefined)).toBe('ChatGPT');
    expect(aiReferralSource('https://www.perplexity.ai/search?q=x', undefined)).toBe('Perplexity');
    expect(aiReferralSource(undefined, 'a=1&utm_source=chatgpt.com')).toBe('ChatGPT');
    expect(aiReferralSource('https://www.google.com/', undefined)).toBeUndefined();
  });

  it('verifies against published ranges, and never calls a CDN address spoofed', () => {
    const r = ranges();
    expect(verify('20.0.0.5', 'GPTBot', r)).toBe('verified');
    expect(verify('9.9.9.9', 'GPTBot', r)).toBe('spoofed');
    expect(verify('104.16.5.5', 'GPTBot', r)).toBe('behind-cdn');
    expect(verify('2600:1f18::1', 'OAI-SearchBot', r)).toBe('verified');
    expect(verify('20.0.0.5', 'ClaudeBot', r)).toBe('unverifiable'); // no published list
    expect(verify(undefined, 'GPTBot', r)).toBe('unverifiable');
  });
});

describe('analyzeLogs', () => {
  it('aggregates crawlers and turns them into findings', async () => {
    const line = (ip: string, path: string, status: number, ua: string, referer = '-') =>
      `${ip} - - [28/Dec/2026:10:00:00 +0000] "GET ${path} HTTP/1.1" ${status} 100 "${referer}" "${ua}"`;
    const log = [
      ...Array.from({ length: 6 }, () => line('20.0.0.5', '/products/a/', 200, UA.gptbot)),
      line('9.9.9.9', '/products/a/', 200, UA.gptbot), // impersonator
      line('20.0.1.1', '/products/a/', 200, UA.chatgptUser),
      line('20.0.1.1', '/products/b/', 200, UA.chatgptUser),
      line('3.3.3.3', '/products/b/', 200, UA.claudeUser),
      ...Array.from({ length: 5 }, () => line('20.0.2.2', '/products/c/', 403, UA.searchbot)),
      line('20.0.0.5', '/styles/main.css', 200, UA.gptbot),
      line('1.2.3.4', '/products/a/', 200, UA.chrome, 'https://chatgpt.com/'),
      line('1.2.3.5', '/', 200, UA.chrome),
    ].join('\n');
    await writeFile(join(dir, 'site.log'), log);

    const r = await analyzeLogs([join(dir, 'site.log')], { ranges: ranges() });
    expect(r.requests).toBe(18);
    const gpt = r.bots.find((b) => b.token === 'GPTBot')!;
    expect([gpt.hits, gpt.pageHits, gpt.verification.verified, gpt.verification.spoofed]).toEqual([8, 7, 7, 1]);
    expect(r.roles['ai-user-fetch']).toBe(3);
    expect(r.aiReferrals).toMatchObject({ visits: 1, bySource: { ChatGPT: 1 } });
    expect(r.topAiPages[0]).toMatchObject({ path: '/products/a/', aiHits: 8, userFetches: 1 });

    const text = r.insights.map((f) => `${f.status}: ${f.message}`).join('\n');
    expect(text).toMatch(/pass: AI assistants fetched pages 3 times/);
    expect(text).toMatch(/pass: 1 visits came from links in AI answers \(ChatGPT 1\)/);
    expect(text).toMatch(/fail: OAI-SearchBot was refused .* on 100%/);
    expect(text).toMatch(/info: 1 requests claimed to be GPTBot/);
  });

  it('flags a site that AI crawlers never visit', async () => {
    await writeFile(join(dir, 'search-only.log'), `1.1.1.1 - - [28/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 1 "-" "${UA.bing}"`);
    const r = await analyzeLogs([join(dir, 'search-only.log')], { verify: false });
    expect(r.insights[0]).toMatchObject({ status: 'fail' });
    expect(r.insights[0]!.message).toContain('no AI crawler appears');
  });
});
