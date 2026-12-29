import { parseJsonLd, typesOf } from '../jsonld.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

const ORG_TYPES = ['Organization', 'Corporation', 'LocalBusiness', 'OnlineStore', 'NGO', 'EducationalOrganization'];

export const structuredData: Check = (ctx) => {
  const title = 'Structured data (JSON-LD / microdata)';
  const findings: Finding[] = [];
  const { nodes, invalidBlocks } = parseJsonLd(ctx.facts.jsonLd);
  const types = new Set([...nodes.flatMap(typesOf), ...ctx.facts.microdataTypes]);

  for (const i of invalidBlocks) {
    findings.push({
      status: 'fail',
      message: `JSON-LD block ${i} is not valid JSON, so crawlers ignore it.`,
      fix: 'Fix the JSON syntax; validate with https://validator.schema.org.',
    });
  }

  if (!types.size && !invalidBlocks.length) {
    findings.push({
      status: 'fail',
      message: 'No structured data (neither JSON-LD nor microdata). An AI has to guess what this page is (a product? an article? who publishes it?).',
      fix: 'Add Organization + WebSite JSON-LD sitewide, and Product / Article / FAQPage / BreadcrumbList on matching page types.',
    });
  } else if (types.size) {
    const via = [ctx.facts.jsonLd.length && 'JSON-LD', ctx.facts.microdataTypes.length && 'microdata'].filter(Boolean).join(' + ');
    findings.push({ status: 'pass', message: `Schema.org types found (${via}): ${[...types].sort().join(', ')}.` });
  }

  const isHome = new URL(ctx.page.finalUrl).pathname.replace(/\/+$/, '') === '';
  if (isHome && types.size && !ORG_TYPES.some((t) => types.has(t))) {
    findings.push({
      status: 'warn',
      message: 'The home page has no Organization markup: the brand identity (name, logo, sameAs profiles) is not stated.',
      fix: 'Add Organization JSON-LD with name, url, logo and sameAs.',
    });
  }
  return result('structured-data', title, 'understandability', 3, findings);
};
