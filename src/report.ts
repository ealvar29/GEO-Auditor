import type { SiteReport } from './site.js';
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

const pct = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : `${v}%`);
const num = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : String(v));

export function siteToMarkdown(site: SiteReport): string {
  const otherLocales = Object.entries(site.locales).filter(([l]) => l !== 'default');
  const lines = [
    `# GEO site audit: ${site.site}`,
    '',
    `**Site score: ${site.score}/100** (URL-weighted across templates) · ${site.totalUrls} sitemap URLs · audited ${site.auditedAt}`,
    '',
    '| Pillar | Score |',
    '|---|---|',
    ...PILLARS.map((p) => `| ${p.label} | ${num(site.pillars[p.id])} |`),
    '',
  ];
  if (otherLocales.length) {
    lines.push(`Locales in the sitemap (only the default was sampled): ${otherLocales.map(([l, n]) => `${l} (${n})`).join(', ')}.`, '');
  }

  if (site.issues.length) {
    lines.push('## Fix once in the template, fix every URL it renders', '', '| Issue | Status | URLs affected | Templates |', '|---|---|---|---|');
    for (const i of site.issues) lines.push(`| ${i.title} | ${ICON[i.status]} | ${i.urlsAffected} | ${i.patterns.map((p) => `\`${p}\``).join(' ')} |`);
    lines.push('');
  }

  lines.push('## Templates sampled', '', '| Template | URLs | Score | Sample |', '|---|---|---|---|', `| \`/\` (home) | 1 | ${site.home.score} | ${site.home.finalUrl} |`);
  for (const t of site.templates) lines.push(`| \`${t.pattern}\` | ${t.urls} | ${t.report ? t.report.score : `error: ${t.error}`} | ${t.sample} |`);
  return lines.join('\n');
}

export function compareToMarkdown(results: (SiteReport | { site: string; error: string })[]): string {
  const ok = results.filter((r): r is SiteReport => 'score' in r).sort((a, b) => b.score - a.score);
  const lines = [
    '# GEO comparison',
    '',
    '| Site | Score | Find | Read | Understand | Has structured data | Has product markup | Basis |',
    '|---|---|---|---|---|---|---|---|',
    ...ok.map(
      (s) =>
        `| ${s.site} | **${s.score}** | ${num(s.pillars.discoverability)} | ${num(s.pillars.retrievability)} | ${num(s.pillars.understandability)} | ` +
        `${pct(s.coverage['structured-data'])} | ${pct(s.coverage['commerce'])} | ` +
        `${s.templates.length ? `${s.templates.length} templates, ${s.totalUrls} sitemap URLs` : '⚠️ home page only (sitemap unreadable)'} |`,
    ),
    '',
    '_"Has …" = share of sampled URLs whose template declares it at all (complete or not). Product markup counts product templates only._',
  ];
  for (const r of results) if ('error' in r) lines.push('', `❌ ${r.site}: ${r.error}`);
  return lines.join('\n');
}
