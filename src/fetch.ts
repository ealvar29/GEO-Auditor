export interface FetchResult {
  url: string;
  finalUrl: string;
  /** 0 when the request never completed (DNS, TLS, timeout). */
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  error?: string;
}

export interface FetchOptions {
  userAgent?: string;
  /** Per-request overrides; sitemaps legitimately run to tens of MB and are slow to serve. */
  timeoutMs?: number;
  maxBytes?: number;
}

/** Limits for sitemap documents: the protocol allows 50 MB, a URL sample needs far less. */
export const SITEMAP_LIMITS = { timeoutMs: 60_000, maxBytes: 20_000_000 } as const;

/** Injected everywhere so tests can run without the network. */
export type Fetcher = (url: string, opts?: FetchOptions) => Promise<FetchResult>;

/**
 * The auditor's own, honest identity, and the baseline every crawler response is compared against.
 * Do NOT spoof a browser here: bot managers fingerprint the TLS/HTTP behaviour, and a client that
 * claims to be Chrome without behaving like Chrome gets challenged (Cloudflare `cf-mitigated: challenge`).
 */
export const AUDITOR_UA = 'Mozilla/5.0 (compatible; JaxonGEOAuditor/0.1; +https://www.jaxondigital.com)';

/** True when a CDN / bot manager answered with a challenge page instead of the site. */
export function isChallenge(res: FetchResult): boolean {
  if (res.headers['cf-mitigated'] === 'challenge') return true;
  if (res.status !== 403 && res.status !== 429 && res.status !== 503) return false;
  return /<title>\s*Just a moment|challenge-platform|_Incapsula_Resource|captcha-delivery\.com|px-captcha/i.test(res.body.slice(0, 20_000));
}

const TRANSIENT = new Set([0, 429, 502, 503, 504]);

export function createFetcher({ timeoutMs = 20_000, maxBytes = 5_000_000, retryDelayMs = 1_500 } = {}): Fetcher {
  const once = (url: string, opts: FetchOptions) =>
    fetchOnce(url, opts.userAgent ?? AUDITOR_UA, opts.timeoutMs ?? timeoutMs, opts.maxBytes ?? maxBytes);
  return async (url, opts = {}) => {
    const first = await once(url, opts);
    // A 429 after a burst of crawler probes, or one slow response, is not the site's verdict: retry once.
    if (!TRANSIENT.has(first.status) || isChallenge(first)) return first;
    await new Promise((r) => setTimeout(r, retryDelayMs));
    const second = await once(url, opts);
    return second.status === 0 && first.status !== 0 ? first : second;
  };
}

async function fetchOnce(url: string, userAgent: string, timeoutMs: number, maxBytes: number): Promise<FetchResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const timedOut = () => `timed out after ${timeoutMs} ms`;
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const { text, truncated, aborted } = await readCapped(res, maxBytes);
    return {
      url,
      finalUrl: res.url || url,
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: text,
      truncated,
      error: aborted ? `${timedOut()}; kept the first ${text.length} characters` : undefined,
    };
  } catch (e) {
    const error = ctrl.signal.aborted ? timedOut() : e instanceof Error ? e.message : String(e);
    return { url, finalUrl: url, status: 0, headers: {}, body: '', truncated: false, error };
  } finally {
    clearTimeout(timer);
  }
}

// The pages we audit are untrusted input; never buffer an unbounded body. A body cut off by the
// size cap or the timeout is kept, flagged as truncated: half a sitemap is still a usable URL sample.
async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean; aborted: boolean }> {
  if (!res.body) return { text: '', truncated: false, aborted: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const decode = () => new TextDecoder().decode(Buffer.concat(chunks));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: decode(), truncated: false, aborted: false };
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { text: decode(), truncated: true, aborted: false };
      }
      chunks.push(value);
    }
  } catch {
    return { text: decode(), truncated: true, aborted: true };
  }
}
