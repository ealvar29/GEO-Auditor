import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { kqlReportMarkdown, loadCreds, runKqlReport, runQuery } from '../src/appinsights.js';

const CREDS = { appId: 'app-1', apiKey: 'secret-key' };

function fakeFetch(handler: (query: string) => { status?: number; json: unknown }) {
  const calls: { url: string; headers: Record<string, string>; query: string }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    const query = JSON.parse(init.body as string).query as string;
    calls.push({ url, headers: init.headers as Record<string, string>, query });
    const { status = 200, json } = handler(query);
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  return { impl, calls };
}

const table = (columns: string[], rows: unknown[][]) => ({ tables: [{ columns: columns.map((name) => ({ name })), rows }] });

describe('runQuery', () => {
  it('sends the key as a header, strips render, and returns columns and rows', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: table(['bot', 'requests'], [['Googlebot', 12]]) }));
    const t = await runQuery(CREDS, 'requests\n| summarize count()\n| render barchart', impl);
    expect(calls[0]!.url).toBe('https://api.applicationinsights.io/v1/apps/app-1/query');
    expect(calls[0]!.headers['x-api-key']).toBe('secret-key');
    expect(calls[0]!.query).not.toContain('render');
    expect(t).toEqual({ columns: ['bot', 'requests'], rows: [['Googlebot', 12]] });
  });

  it('surfaces the API error message', async () => {
    const { impl } = fakeFetch(() => ({ status: 403, json: { error: { message: 'The provided API key is invalid' } } }));
    await expect(runQuery(CREDS, 'requests', impl)).rejects.toThrow('Application Insights API 403: The provided API key is invalid');
  });
});

describe('runKqlReport', () => {
  it('reports user-agent coverage and never prints the key', async () => {
    const { impl } = fakeFetch((q) =>
      q.includes('withUserAgent') ? { json: table(['requests', 'withUserAgent', 'withReferer'], [[1000, 990, 0]]) } : { json: table(['bot', 'requests'], [['GPTBot', 7]]) },
    );
    const md = kqlReportMarkdown(await runKqlReport(CREDS, 7, impl));
    expect(md).toContain('user-agent on **99%** · referer on **0%**');
    expect(md).toContain('| GPTBot | 7 |');
    expect(md).not.toContain('secret-key');
  });
});

describe('loadCreds', () => {
  it('reads a PowerShell-written file with a BOM', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'geo-')), 'c.json');
    await writeFile(file, '﻿{"appId":" app-1 ","apiKey":"k"}');
    expect(await loadCreds(file)).toEqual({ appId: 'app-1', apiKey: 'k' });
  });
});

describe('Entra client credentials', () => {
  it('gets a token once, then queries with a bearer header', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.startsWith('https://login.microsoftonline.com/')) return new Response(JSON.stringify({ access_token: 'tok' }));
      return new Response(JSON.stringify(table(['n'], [[1]])));
    }) as typeof fetch;
    const sp = { appId: 'app-2', tenantId: 't', clientId: 'c', clientSecret: 's' };
    await runQuery(sp, 'requests', impl);
    await runQuery(sp, 'requests', impl);
    expect(calls.filter((c) => c.url.includes('login.microsoftonline.com'))).toHaveLength(1);
    expect(String(calls[0]!.init.body)).toContain('scope=https%3A%2F%2Fapi.applicationinsights.io%2F.default');
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('reports an Entra error without the secret', async () => {
    const impl = (async () =>
      new Response(JSON.stringify({ error: 'invalid_client', error_description: 'AADSTS7000222: The provided client secret keys are expired.\r\nTrace ID: x' }), { status: 401 })) as unknown as typeof fetch;
    const err = await runQuery({ appId: 'a', tenantId: 't2', clientId: 'c2', clientSecret: 'super-secret' }, 'requests', impl).catch((e: Error) => e);
    expect(String(err)).toContain('AADSTS7000222');
    expect(String(err)).not.toContain('super-secret');
  });
});
