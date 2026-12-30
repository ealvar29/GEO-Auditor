import { readFile } from 'node:fs/promises';
import { kqlQueries } from './kql.js';

/** Either an API key, or an Entra app registration (client credentials) with Reader on the component. */
export type AppInsightsCreds =
  | { appId: string; apiKey: string }
  | { appId: string; tenantId: string; clientId: string; clientSecret: string };

export interface QueryTable {
  columns: string[];
  rows: unknown[][];
}

const API = 'https://api.applicationinsights.io/v1/apps';

/**
 * Credentials from a JSON file ({ appId, apiKey } or { appId, tenantId, clientId, clientSecret }) or the
 * APPINSIGHTS_APP_ID / APPINSIGHTS_API_KEY environment variables. Secrets are never echoed: callers print only the app id.
 */
export async function loadCreds(file?: string): Promise<AppInsightsCreds> {
  if (file) {
    // PowerShell 5.1's Set-Content -Encoding utf8 writes a BOM, which JSON.parse rejects.
    const raw = (await readFile(file, 'utf8')).replace(/^﻿/, '');
    const c = JSON.parse(raw) as Record<string, string | undefined>;
    const appId = c.appId?.trim();
    if (appId && c.apiKey) return { appId, apiKey: c.apiKey.trim() };
    if (appId && c.tenantId && c.clientId && c.clientSecret) {
      return { appId, tenantId: c.tenantId.trim(), clientId: c.clientId.trim(), clientSecret: c.clientSecret.trim() };
    }
    throw new Error(`${file} needs "appId" plus either "apiKey" or "tenantId", "clientId" and "clientSecret".`);
  }
  const appId = process.env.APPINSIGHTS_APP_ID;
  const apiKey = process.env.APPINSIGHTS_API_KEY;
  if (!appId || !apiKey) throw new Error('Pass --creds <file> or set APPINSIGHTS_APP_ID and APPINSIGHTS_API_KEY.');
  return { appId, apiKey };
}

const tokens = new Map<string, Promise<string>>();

/** Client-credentials token for the Application Insights API, cached per client for the run. */
function bearer(c: Extract<AppInsightsCreds, { clientId: string }>, fetchImpl: typeof fetch): Promise<string> {
  const cacheKey = `${c.tenantId}/${c.clientId}`;
  let token = tokens.get(cacheKey);
  if (!token) {
    token = (async () => {
      const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: c.clientId,
          client_secret: c.clientSecret,
          scope: 'https://api.applicationinsights.io/.default',
        }).toString(),
      });
      const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
      // Entra's description starts with the AADSTS code (e.g. AADSTS7000222: secret expired); keep only its first line.
      if (!json.access_token) throw new Error(`Entra token request ${res.status}: ${json.error ?? ""} ${json.error_description?.split(/\r?\n/)[0] ?? ""}`.trim());
      return json.access_token;
    })();
    tokens.set(cacheKey, token);
    token.catch(() => tokens.delete(cacheKey));
  }
  return token;
}

/** Runs one KQL query through the Application Insights REST API (read-only). */
export async function runQuery(creds: AppInsightsCreds, query: string, fetchImpl: typeof fetch = fetch): Promise<QueryTable> {
  const auth: Record<string, string> =
    'apiKey' in creds ? { 'x-api-key': creds.apiKey } : { authorization: `Bearer ${await bearer(creds, fetchImpl)}` };
  // `render` only drives the portal's chart; the API has nothing to draw on.
  const body = JSON.stringify({ query: query.replace(/\n\| render .*$/m, '') });
  const res = await fetchImpl(`${API}/${encodeURIComponent(creds.appId)}/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth },
    body,
    signal: AbortSignal.timeout(120_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    tables?: { columns: { name: string }[]; rows: unknown[][] }[];
    error?: { message?: string; innererror?: { message?: string } };
  };
  if (!res.ok || !json.tables) {
    const detail = json.error?.innererror?.message ?? json.error?.message ?? res.statusText;
    throw new Error(`Application Insights API ${res.status}: ${detail}`);
  }
  const t = json.tables[0]!;
  return { columns: t.columns.map((c) => c.name), rows: t.rows };
}

/** How much of the traffic carries a user-agent: the queries see nothing without it. */
export const PREFLIGHT = (days: number) =>
  `requests | where timestamp > ago(${days}d) | summarize requests = sum(itemCount), withUserAgent = sumif(itemCount, isnotempty(tostring(customDimensions.UserAgent))), withReferer = sumif(itemCount, isnotempty(tostring(customDimensions.RefererHost)) or isnotempty(tostring(customDimensions.Referer)))`;

export async function runKqlReport(creds: AppInsightsCreds, days: number, fetchImpl: typeof fetch = fetch) {
  const preflight = await runQuery(creds, PREFLIGHT(days), fetchImpl);
  const results = [];
  for (const q of kqlQueries(days)) {
    try {
      results.push({ title: q.title, table: await runQuery(creds, q.query, fetchImpl) });
    } catch (e) {
      results.push({ title: q.title, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { appId: creds.appId, days, preflight, results };
}

export function kqlReportMarkdown(r: Awaited<ReturnType<typeof runKqlReport>>, maxRows = 40): string {
  const [total, ua, ref] = (r.preflight.rows[0] ?? [0, 0, 0]) as number[];
  const pct = (n = 0) => (total ? `${Math.round((n / total) * 100)}%` : 'n/a');
  const out = [
    `# Application Insights: search and AI crawlers (last ${r.days} days)`,
    '',
    `App \`${r.appId}\` · **${total ?? 0}** requests · user-agent on **${pct(ua)}** · referer on **${pct(ref)}**`,
    '',
  ];
  if (!ua) out.push('> No request carries `customDimensions.UserAgent`: add a user-agent telemetry initializer first.', '');
  for (const res of r.results) {
    out.push(`## ${res.title}`, '');
    if ('error' in res) {
      out.push(`❌ ${res.error}`, '');
      continue;
    }
    const { columns, rows } = res.table;
    if (!rows.length) {
      out.push('_No rows._', '');
      continue;
    }
    out.push(`| ${columns.join(' | ')} |`, `|${columns.map(() => '---').join('|')}|`);
    for (const row of rows.slice(0, maxRows)) out.push(`| ${row.map((v) => String(v ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
    if (rows.length > maxRows) out.push('', `_${rows.length - maxRows} more row(s); use --json for all._`);
    out.push('');
  }
  return out.join('\n');
}
