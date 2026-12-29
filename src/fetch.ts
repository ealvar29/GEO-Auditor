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
}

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

export function createFetcher({ timeoutMs = 20_000, maxBytes = 5_000_000 } = {}): Fetcher {
  return async (url, opts = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          'user-agent': opts.userAgent ?? AUDITOR_UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        },
        redirect: 'follow',
        signal: ctrl.signal,
      });
      const { text, truncated } = await readCapped(res, maxBytes);
      return {
        url,
        finalUrl: res.url || url,
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: text,
        truncated,
      };
    } catch (e) {
      const error = ctrl.signal.aborted ? `timed out after ${timeoutMs} ms` : e instanceof Error ? e.message : String(e);
      return { url, finalUrl: url, status: 0, headers: {}, body: '', truncated: false, error };
    } finally {
      clearTimeout(timer);
    }
  };
}

// The pages we audit are untrusted input; never buffer an unbounded body.
async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated: true };
    }
    chunks.push(value);
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated: false };
}
