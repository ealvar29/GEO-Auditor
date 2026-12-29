import type { Robot } from './robots.js';
import type { FetchResult, Fetcher } from './fetch.js';
import type { PageFacts } from './html.js';

/**
 * The three questions an LLM-backed search answers about a page, in order:
 * can it find the page, can it read it, can it understand it.
 */
export type Pillar = 'discoverability' | 'retrievability' | 'understandability';

/** `info` findings are reported but never scored. */
export type Status = 'pass' | 'warn' | 'fail' | 'info';

export interface Finding {
  status: Status;
  message: string;
  /** What to change, phrased as an instruction a developer can act on. */
  fix?: string;
}

export interface CheckResult {
  id: string;
  title: string;
  pillar: Pillar;
  /** Relative importance within the pillar. 0 = reported, not scored. */
  weight: number;
  status: Status;
  findings: Finding[];
}

export interface AuditContext {
  url: string;
  page: FetchResult;
  facts: PageFacts;
  origin: string;
  robotsTxt: FetchResult;
  robots: Robot;
  fetcher: Fetcher;
  probeBots: boolean;
}

export type Check = (ctx: AuditContext) => Promise<CheckResult> | CheckResult;

export interface AuditReport {
  url: string;
  finalUrl: string;
  auditedAt: string;
  score: number;
  pillars: Record<Pillar, number | null>;
  checks: CheckResult[];
}
