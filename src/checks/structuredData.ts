import type { Check, Finding } from '../types.js';
import { result } from './result.js';

export const structuredData: Check = (ctx) => {
  const title = 'Structured data (JSON-LD)';
  const findings: Finding[] = [];
  const types = new Set<string>();

  ctx.facts.jsonLd.forEach((raw, i) => {
    try {
      collectTypes(JSON.parse(stripWrappers(raw)), types);
    } catch {
      findings.push({
        status: 'fail',
        message: `JSON-LD block ${i + 1} is not valid JSON, so crawlers ignore it.`,
        fix: 'Fix the JSON syntax; validate with https://validator.schema.org.',
      });
    }
  });

  if (!ctx.facts.jsonLd.length) {
    findings.push({
      status: 'fail',
      message: 'No JSON-LD structured data. An AI has to guess what this page is (a product? an article? who publishes it?).',
      fix: 'Add Organization + WebSite JSON-LD sitewide, and Product / Article / FAQPage / BreadcrumbList on matching page types.',
    });
  } else if (types.size) {
    findings.push({ status: 'pass', message: `Schema.org types found: ${[...types].sort().join(', ')}.` });
  }

  const isHome = new URL(ctx.page.finalUrl).pathname.replace(/\/+$/, '') === '';
  if (isHome && ctx.facts.jsonLd.length && !types.has('Organization') && !hasSubtype(types)) {
    findings.push({
      status: 'warn',
      message: 'The home page has no Organization markup: the brand identity (name, logo, sameAs profiles) is not stated.',
      fix: 'Add Organization JSON-LD with name, url, logo and sameAs.',
    });
  }
  return result('structured-data', title, 'understandability', 3, findings);
};

// CMS templates sometimes wrap JSON-LD in CDATA or HTML comments.
const stripWrappers = (raw: string) =>
  raw
    .trim()
    .replace(/^<!--|-->$/g, '')
    .replace(/^\s*\/\/\s*<!\[CDATA\[|\/\/\s*\]\]>\s*$/g, '');

function collectTypes(node: unknown, types: Set<string>): void {
  if (Array.isArray(node)) return node.forEach((n) => collectTypes(n, types));
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const t = obj['@type'];
  for (const name of Array.isArray(t) ? t : [t]) if (typeof name === 'string') types.add(name);
  if (obj['@graph']) collectTypes(obj['@graph'], types);
}

const ORG_SUBTYPES = ['Corporation', 'LocalBusiness', 'OnlineStore', 'NGO', 'EducationalOrganization'];
const hasSubtype = (types: Set<string>) => ORG_SUBTYPES.some((t) => types.has(t));
