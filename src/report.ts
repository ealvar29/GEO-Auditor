import type { AuditReport, Pillar, Status } from './types.js';

const ICON: Record<Status, string> = { pass: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️' };
const PILLARS: { id: Pillar; label: string; question: string }[] = [
  { id: 'discoverability', label: 'Discoverability', question: 'Can AI crawlers find and fetch it?' },
  { id: 'retrievability', label: 'Retrievability', question: 'Can they read the content?' },
  { id: 'understandability', label: 'Understandability', question: 'Can they tell what it is about?' },
];

export function toMarkdown(report: AuditReport): string {
  const lines = [
    `# GEO audit: ${report.finalUrl}`,
    '',
    `**Score: ${report.score}/100** · audited ${report.auditedAt}`,
    '',
    '| Pillar | Question | Score |',
    '|---|---|---|',
    ...PILLARS.map((p) => `| ${p.label} | ${p.question} | ${report.pillars[p.id] ?? 'n/a'} |`),
    '',
  ];

  const fixes = report.checks.flatMap((c) => c.findings.filter((f) => f.fix && (f.status === 'fail' || f.status === 'warn')).map((f) => ({ ...f, check: c })));
  fixes.sort((a, b) => Number(b.status === 'fail') - Number(a.status === 'fail') || b.check.weight - a.check.weight);
  if (fixes.length) {
    lines.push('## Recommended fixes (most important first)', '');
    fixes.forEach((f, i) => lines.push(`${i + 1}. ${ICON[f.status]} **${f.fix}**  _(${f.check.title})_`));
    lines.push('');
  }

  for (const p of PILLARS) {
    lines.push(`## ${p.label}`, '');
    for (const c of report.checks.filter((c) => c.pillar === p.id)) {
      lines.push(`### ${ICON[c.status]} ${c.title}`, '');
      for (const f of c.findings) lines.push(`- ${ICON[f.status]} ${f.message}`);
      lines.push('');
    }
  }
  return lines.join('\n');
}
