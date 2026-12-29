import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

/** One HTTP request, normalised from whichever log format it came from. */
export interface LogRecord {
  time?: Date;
  ip?: string;
  host?: string;
  path: string;
  query?: string;
  status?: number;
  userAgent: string;
  referer?: string;
}

export type LogFormat = 'w3c' | 'json' | 'combined';

/**
 * Streams records from a log file (plain or .gz), detecting the format from its content:
 * - W3C extended (IIS / Azure App Service file logs, DXP `azure-web-logs`): `#Fields:` header
 * - JSON lines: Azure diagnostic `AppServiceHTTPLogs`, Cloudflare Logpush, or generic
 * - Combined / common log format (nginx, Apache)
 * Streaming matters: production logs run to gigabytes.
 */
export async function* readLogRecords(file: string): AsyncGenerator<LogRecord> {
  const input = createReadStream(file);
  const lines = createInterface({ input: file.endsWith('.gz') ? input.pipe(createGunzip()) : input, crlfDelay: Infinity });
  let fields: string[] | undefined;
  for await (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#Fields:')) fields = line.slice(8).trim().split(/\s+/);
      continue;
    }
    if (fields) {
      const r = parseW3c(line, fields);
      if (r) yield r;
    } else if (line.startsWith('{')) {
      yield* parseJsonLine(line);
    } else {
      const r = parseCombined(line);
      if (r) yield r;
    }
  }
}

/** Expands directories (recursively) to their log files. */
export async function expandLogPaths(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    if ((await stat(p)).isDirectory()) {
      const entries = await readdir(p, { withFileTypes: true });
      out.push(...(await expandLogPaths(entries.map((e) => join(p, e.name)))));
    } else if (/\.(log|txt|json|jsonl|gz)$/i.test(p)) {
      out.push(p);
    }
  }
  return out.sort();
}

function parseW3c(line: string, fields: string[]): LogRecord | undefined {
  const values = line.split(' ');
  if (values.length < fields.length) return undefined;
  const get = (name: string) => {
    const v = values[fields.indexOf(name)];
    return v === undefined || v === '-' ? undefined : v;
  };
  const stem = get('cs-uri-stem');
  if (!stem) return undefined;
  const date = get('date');
  const time = get('time');
  return {
    time: date && time ? new Date(`${date}T${time}Z`) : undefined,
    ip: get('c-ip'),
    host: get('cs-host'),
    path: stem,
    query: get('cs-uri-query'),
    status: toStatus(get('sc-status')),
    // W3C encodes spaces in the user-agent as '+'.
    userAgent: (get('cs(User-Agent)') ?? '').replace(/\+/g, ' '),
    referer: get('cs(Referer)'),
  };
}

const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:\S+) (\S+)[^"]*" (\d{3}) \S+(?: "([^"]*)" "([^"]*)")?/;

function parseCombined(line: string): LogRecord | undefined {
  const m = COMBINED.exec(line);
  if (!m) return undefined;
  const [path, query] = splitUri(m[3]!);
  return {
    time: parseClfDate(m[2]!),
    ip: m[1],
    path,
    query,
    status: toStatus(m[4]),
    userAgent: m[6] ?? '',
    referer: m[5] && m[5] !== '-' ? m[5] : undefined,
  };
}

function* parseJsonLine(line: string): Generator<LogRecord> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  // Older Azure diagnostic blobs wrap many records in one object.
  const records = (parsed as { records?: unknown[] }).records ?? [parsed];
  for (const rec of records) {
    const r = fromJson(rec as Record<string, unknown>);
    if (r) yield r;
  }
}

// Field names per source: Azure AppServiceHTTPLogs (CIp, CsUriStem, UserAgent, ScStatus, nested under
// "properties"), Cloudflare Logpush (ClientIP, ClientRequestURI, ClientRequestUserAgent, EdgeResponseStatus),
// and generic lowercase variants.
const KEYS = {
  ip: ['cip', 'clientip', 'client_ip', 'ip', 'remote_addr', 'clientrequestip'],
  host: ['cshost', 'clientrequesthost', 'host'],
  uri: ['csuristem', 'clientrequesturi', 'clientrequestpath', 'path', 'uri', 'url', 'request_uri'],
  query: ['csuriquery', 'query'],
  status: ['scstatus', 'edgeresponsestatus', 'originresponsestatus', 'status', 'status_code'],
  userAgent: ['useragent', 'csuseragent', 'clientrequestuseragent', 'user_agent', 'ua', 'http_user_agent'],
  referer: ['referer', 'csreferer', 'clientrequestreferer', 'referrer', 'http_referer'],
  time: ['time', 'timegenerated', 'edgestarttimestamp', 'timestamp', '@timestamp'],
};

function fromJson(obj: Record<string, unknown>): LogRecord | undefined {
  const flat = new Map<string, unknown>();
  const props = obj['properties'];
  for (const source of [obj, typeof props === 'object' && props ? (props as Record<string, unknown>) : {}]) {
    for (const [k, v] of Object.entries(source)) flat.set(k.toLowerCase(), v);
  }
  const pick = (keys: string[]) => keys.map((k) => flat.get(k)).find((v) => v !== undefined && v !== null && v !== '' && v !== '-');
  const uri = pick(KEYS.uri);
  if (typeof uri !== 'string') return undefined;
  const [path, queryFromUri] = splitUri(uri.replace(/^https?:\/\/[^/]+/i, ''));
  const query = pick(KEYS.query);
  return {
    time: toDate(pick(KEYS.time)),
    ip: str(pick(KEYS.ip)),
    host: str(pick(KEYS.host)),
    path,
    query: typeof query === 'string' ? query : queryFromUri,
    status: toStatus(pick(KEYS.status)),
    userAgent: str(pick(KEYS.userAgent)) ?? '',
    referer: str(pick(KEYS.referer)),
  };
}

function splitUri(uri: string): [string, string | undefined] {
  const i = uri.indexOf('?');
  return i < 0 ? [uri || '/', undefined] : [uri.slice(0, i) || '/', uri.slice(i + 1)];
}

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

function toStatus(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n >= 100 && n < 600 ? n : undefined;
}

function toDate(v: unknown): Date | undefined {
  if (v === undefined) return undefined;
  // Cloudflare emits Unix nanoseconds unless configured otherwise.
  const d = typeof v === 'number' ? new Date(v > 1e15 ? v / 1e6 : v > 1e12 ? v : v * 1000) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

function parseClfDate(s: string): Date | undefined {
  // 29/Dec/2026:10:15:32 +0000
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(s);
  if (!m || !MONTHS[m[2]!]) return undefined;
  return toDate(`${m[3]}-${MONTHS[m[2]!]}-${m[1]}T${m[4]}${m[5]}:${m[6]}`);
}
