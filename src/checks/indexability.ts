import { splitDirectives } from '../html.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

export const indexability: Check = (ctx) => {
  const { page, facts } = ctx;
  const findings: Finding[] = [];

  if (page.status !== 200) {
    findings.push({ status: 'fail', message: `The page returned ${page.status}.`, fix: 'Audit a URL that returns 200, or fix the response.' });
  }
  if (page.finalUrl !== page.url) findings.push({ status: 'info', message: `Redirected to ${page.finalUrl}.` });
  if (page.truncated) findings.push({ status: 'warn', message: 'The HTML exceeded the size cap and was truncated; later checks saw only part of it.' });

  const directives = [...facts.metaRobots, ...splitDirectives(page.headers['x-robots-tag'] ?? '')];
  if (directives.includes('noindex') || directives.includes('none')) {
    findings.push({
      status: 'fail',
      message: 'The page is marked noindex (meta robots or X-Robots-Tag).',
      fix: 'Remove noindex if this page should appear in search and AI answers.',
    });
  }
  // Search engines feed AI answers from their snippets; nosnippet starves them.
  if (directives.includes('nosnippet') || directives.includes('max-snippet:0')) {
    findings.push({
      status: 'warn',
      message: 'nosnippet / max-snippet:0 is set: AI answers built on search snippets cannot quote this page.',
      fix: 'Remove nosnippet unless quoting is deliberately forbidden.',
    });
  }

  if (!facts.canonical) {
    findings.push({
      status: 'warn',
      message: 'No canonical URL.',
      fix: 'Add <link rel="canonical"> so crawlers attribute duplicate URLs to one page.',
    });
  } else {
    const canonical = safeUrl(facts.canonical, page.finalUrl);
    const self = new URL(page.finalUrl);
    if (!canonical) {
      findings.push({ status: 'fail', message: `The canonical "${facts.canonical}" is not a valid URL.`, fix: 'Emit an absolute canonical URL.' });
    } else if (canonical.hostname !== self.hostname) {
      findings.push({
        status: 'warn',
        message: `The canonical points at another host: ${canonical.href}.`,
        fix: 'Confirm that host is intended; a wrong primary host sends citations to the wrong site.',
      });
    } else if (stripSlash(canonical.pathname) !== stripSlash(self.pathname)) {
      findings.push({ status: 'info', message: `The canonical points at another page (${canonical.href}); that page, not this one, will be cited.` });
    } else {
      findings.push({ status: 'pass', message: 'The canonical points at this page.' });
    }
  }

  if (!findings.some((f) => f.status !== 'info')) findings.push({ status: 'pass', message: 'Indexable.' });
  return result('indexability', 'Indexable and canonical', 'retrievability', 3, findings);
};

function safeUrl(href: string, base: string): URL | undefined {
  try {
    return new URL(href, base);
  } catch {
    return undefined;
  }
}

const stripSlash = (p: string) => p.replace(/\/+$/, '') || '/';
