import type { CheckResult, Finding, Pillar, Status } from '../types.js';

const RANK: Record<Status, number> = { info: 0, pass: 1, warn: 2, fail: 3 };

/** A check's status is its worst finding; a check with only `info` findings is `info`. */
export function result(id: string, title: string, pillar: Pillar, weight: number, findings: Finding[]): CheckResult {
  const status = findings.reduce<Status>((worst, f) => (RANK[f.status] > RANK[worst] ? f.status : worst), 'info');
  return { id, title, pillar, weight, status, findings };
}
