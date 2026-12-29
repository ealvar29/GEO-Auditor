#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { auditUrl } from './audit.js';
import { toMarkdown } from './report.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean', default: false },
    'no-bot-probe': { type: 'boolean', default: false },
    'allow-private': { type: 'boolean', default: false },
  },
});

if (!positionals.length) {
  console.error('Usage: geo-audit <url> [more urls...] [--json] [--no-bot-probe] [--allow-private]');
  process.exit(2);
}

let failed = false;
for (const url of positionals) {
  try {
    const report = await auditUrl(url, { probeBots: !values['no-bot-probe'], allowPrivateHosts: values['allow-private'] });
    console.log(values.json ? JSON.stringify(report, null, 2) : toMarkdown(report));
  } catch (e) {
    failed = true;
    console.error(`${url}: ${e instanceof Error ? e.message : e}`);
  }
}
process.exit(failed ? 1 : 0);
