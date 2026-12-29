import type { FixProposal } from './fixes.js';
import type { LogReport } from './logs/analyze.js';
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

export function fixesToMarkdown(site: SiteReport, fixes: FixProposal[]): string {
  const reach = fixes.reduce((s, f) => s + f.urls, 0);
  const withDemand = fixes.some((f) => f.aiDemand !== undefined);
  return [
    `# Structured-data fixes: ${site.site}`,
    '',
    `${fixes.length} template fix(es) reaching ${n(reach)} of ${n(site.totalUrls)} sitemap URLs. Ordered by ${withDemand ? 'AI-crawler demand, then ' : ''}product pages first, then reach.`,
    '',
    `| # | Template | Type | URLs | ${withDemand ? 'AI fetches | ' : ''}Effort | After fix: structured · product | Ticket |`,
    `|---|---|---|---|${withDemand ? '---|' : ''}---|---|---|`,
    ...fixes.map(
      (f, i) =>
        `| ${i + 1} | \`${f.pattern}\` | ${f.jsonLd.map((j) => j['@type']).join(' + ')} | ${n(f.urls)} | ${withDemand ? `${n(f.aiDemand ?? 0)} | ` : ''}${f.effort} | ` +
        `${ICON[f.selfCheck.structuredData]} · ${ICON[f.selfCheck.commerce]} | ${f.slug}.md |`,
    ),
    '',
    '_"After fix" re-runs the auditor on the generated markup. ⚠️ there means a field the page does not show (e.g. availability) still has to be mapped from the CMS._',
  ].join('\n');
}

const ROLE_LABEL: Record<string, string> = {
  'search-index': 'Search index',
  'ai-search': 'AI search',
  'ai-user-fetch': 'AI answer (user-triggered)',
  'ai-training': 'AI training',
};
const n = (v: number) => v.toLocaleString('en-US');
const bar = (v: number, max: number, width = 24) => '█'.repeat(Math.max(v ? 1 : 0, Math.round((v / max) * width)));

export function logsToMarkdown(r: LogReport): string {
  const period = r.from && r.to ? `${r.from.slice(0, 10)} → ${r.to.slice(0, 10)}` : 'unknown period';
  const crawlerHits = r.bots.reduce((s, b) => s + b.hits, 0);
  const lines = [
    '# Crawler activity',
    '',
    `${n(r.requests)} requests in ${r.files.length} log file(s), ${period}. **${n(crawlerHits)} from known search and AI crawlers.**`,
    '',
  ];

  if (r.insights.length) {
    lines.push('## What it means', '');
    for (const f of r.insights) lines.push(`- ${ICON[f.status]} ${f.message}${f.fix ? ` **→ ${f.fix}**` : ''}`);
    lines.push('');
  }

  if (r.bots.length) {
    const max = r.bots[0]!.hits;
    lines.push('## Top crawlers', '', '```');
    for (const b of r.bots) lines.push(`${b.token.padEnd(20)} ${bar(b.hits, max).padEnd(24)} ${n(b.hits).padStart(8)}  ${ROLE_LABEL[b.role]}`);
    lines.push('```', '');

    lines.push(
      '| Crawler | Role | Requests | Pages | OK | Refused | 404 | Verified | Spoofed | Behind CDN |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...r.bots.map(
        (b) =>
          `| ${b.token} (${b.operator}) | ${ROLE_LABEL[b.role]} | ${n(b.hits)} | ${n(b.pageHits)} | ${n(b.status.ok)} | ${n(b.status.blocked)} | ${n(b.status.notFound)} | ` +
          `${n(b.verification.verified)} | ${n(b.verification.spoofed)} | ${n(b.verification['behind-cdn'])} |`,
      ),
      '',
    );
  }

  if (r.topAiPages.length) {
    const joined = r.topAiPages.some((p) => p.template);
    lines.push('## Pages AI crawlers read most', '');
    lines.push(joined ? '| Page | AI fetches | For a live answer | Template | Structured data | Product data |' : '| Page | AI fetches | For a live answer |');
    lines.push(joined ? '|---|---|---|---|---|---|' : '|---|---|---|');
    for (const p of r.topAiPages) {
      const base = `| ${p.path} | ${n(p.aiHits)} | ${n(p.userFetches)} |`;
      lines.push(
        joined
          ? `${base} \`${p.template?.pattern ?? '?'}\` | ${p.template?.structuredData ? ICON[p.template.structuredData] : 'not sampled'} | ${p.template?.commerce ? ICON[p.template.commerce] : '–'} |`
          : base,
      );
    }
    lines.push('');
  }

  if (r.aiReferrals.visits) {
    lines.push('## Visits from AI answers', '', '| Landing page | Visits |', '|---|---|', ...r.aiReferrals.topLandingPages.map(([p, v]) => `| ${p} | ${n(v)} |`), '');
  }
  if (r.rangeErrors.length) lines.push('> IP ranges unavailable for verification: ' + r.rangeErrors.join('; '), '');
  return lines.join('\n');
}
