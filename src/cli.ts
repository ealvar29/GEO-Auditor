#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { auditUrl } from './audit.js';
import { generateFixes } from './fixes.js';
import { kqlReportMarkdown, loadCreds, runKqlReport } from './appinsights.js';
import { kqlMarkdown } from './kql.js';
import { analyzeLogs } from './logs/analyze.js';
import { compareToMarkdown, fixesToMarkdown, logsToMarkdown, siteToMarkdown, toMarkdown } from './report.js';
import { auditSite, compareSites } from './site.js';

const USAGE = `Usage:
  geo-audit [page] <url> [more urls...]     audit single pages
  geo-audit site <url>                      audit a site, one sample per template from the sitemap
  geo-audit compare <url> <url> [...]       site audits side by side (e.g. a client vs competitors)
  geo-audit logs <file|dir> [...] [--site <url>] [--no-verify]
                                            which search/AI crawlers hit the site, from server logs
  geo-audit fixes <url> [--logs <dir>] [--out <dir>]
                                            JSON-LD fixes per failing template: markup, field mapping, Razor, ticket
  geo-audit kql [--days <n>]                Application Insights queries for crawler and AI-referral charts
  geo-audit kql --run [--creds <file>]      run them through the Application Insights API
                                            (file: {"appId","apiKey"}; or APPINSIGHTS_APP_ID/APPINSIGHTS_API_KEY)

Options: --json  --no-bot-probe  --allow-private  --templates <n> (site/compare, default 8)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean', default: false },
    'no-bot-probe': { type: 'boolean', default: false },
    'allow-private': { type: 'boolean', default: false },
    templates: { type: 'string', default: '8' },
    site: { type: 'string' },
    'no-verify': { type: 'boolean', default: false },
    logs: { type: 'string', multiple: true },
    out: { type: 'string' },
    days: { type: 'string', default: '30' },
    run: { type: 'boolean', default: false },
    creds: { type: 'string' },
  },
});

const mode = ['page', 'site', 'compare', 'logs', 'fixes', 'kql'].includes(positionals[0] ?? '') ? positionals.shift()! : 'page';
if ((!positionals.length && mode !== 'kql') || (mode === 'compare' && positionals.length < 2)) {
  console.error(USAGE);
  process.exit(2);
}

const allowPrivateHosts = values['allow-private'];
const siteOpts = { allowPrivateHosts, maxTemplates: Number(values.templates) || 8 };
const print = (data: unknown, markdown: string) => console.log(values.json ? JSON.stringify(data, null, 2) : markdown);

let failed = false;
try {
  if (mode === 'compare') {
    const results = await compareSites(positionals, siteOpts);
    failed = results.some((r) => 'error' in r);
    print(results, compareToMarkdown(results));
  } else if (mode === 'logs') {
    const report = await analyzeLogs(positionals, { verify: !values['no-verify'], site: values.site });
    print(report, logsToMarkdown(report));
  } else if (mode === 'kql') {
    const days = Number(values.days) || 30;
    if (values.run) {
      const report = await runKqlReport(await loadCreds(values.creds), days);
      failed = report.results.some((r) => 'error' in r);
      print(report, kqlReportMarkdown(report));
    } else {
      console.log(kqlMarkdown(days));
    }
  } else if (mode === 'fixes') {
    const { site, fixes } = await generateFixes(positionals[0]!, { maxTemplates: siteOpts.maxTemplates, logs: values.logs });
    if (values.out) {
      await mkdir(values.out, { recursive: true });
      for (const f of fixes) {
        await writeFile(join(values.out, `${f.slug}.md`), f.ticket);
        await writeFile(join(values.out, `${f.slug}.cshtml`), f.razor);
      }
      await writeFile(join(values.out, 'README.md'), fixesToMarkdown(site, fixes));
      console.log(`${fixes.length} fix(es) written to ${values.out}`);
    } else {
      print(fixes, [fixesToMarkdown(site, fixes), ...fixes.map((f) => f.ticket)].join('\n\n---\n\n'));
    }
  } else {
    for (const url of positionals) {
      try {
        if (mode === 'site') {
          const report = await auditSite(url, siteOpts);
          print(report, siteToMarkdown(report));
        } else {
          const report = await auditUrl(url, { probeBots: !values['no-bot-probe'], allowPrivateHosts });
          print(report, toMarkdown(report));
        }
      } catch (e) {
        failed = true;
        console.error(`${url}: ${e instanceof Error ? e.message : e}`);
      }
    }
  }
} catch (e) {
  failed = true;
  console.error(e instanceof Error ? e.message : e);
}
process.exit(failed ? 1 : 0);
