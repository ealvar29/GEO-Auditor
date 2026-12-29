#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { auditUrl } from './audit.js';
import { analyzeLogs } from './logs/analyze.js';
import { compareToMarkdown, logsToMarkdown, siteToMarkdown, toMarkdown } from './report.js';
import { auditSite, compareSites } from './site.js';

const USAGE = `Usage:
  geo-audit [page] <url> [more urls...]     audit single pages
  geo-audit site <url>                      audit a site, one sample per template from the sitemap
  geo-audit compare <url> <url> [...]       site audits side by side (e.g. a client vs competitors)
  geo-audit logs <file|dir> [...] [--site <url>] [--no-verify]
                                            which search/AI crawlers hit the site, from server logs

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
  },
});

const mode = ['page', 'site', 'compare', 'logs'].includes(positionals[0] ?? '') ? positionals.shift()! : 'page';
if (!positionals.length || (mode === 'compare' && positionals.length < 2)) {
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
