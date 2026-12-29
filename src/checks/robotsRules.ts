import { BOTS, isVisibilityCritical } from '../bots.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

export const robotsRules: Check = (ctx) => {
  const title = 'robots.txt rules for search and AI crawlers';
  const { status } = ctx.robotsTxt;

  // Google treats a 5xx robots.txt as "disallow everything" until it recovers.
  if (status >= 500 || status === 0) {
    return result('robots-rules', title, 'discoverability', 3, [
      {
        status: 'fail',
        message: `robots.txt returned ${status || ctx.robotsTxt.error}. Crawlers treat an unreachable robots.txt as "crawl nothing".`,
        fix: 'Make /robots.txt return 200 (or a clean 404 if there are no rules).',
      },
    ]);
  }

  const findings: Finding[] = [];
  if (status !== 200) findings.push({ status: 'info', message: `robots.txt returned ${status}: no rules, so every crawler is allowed.` });

  const blockedCritical: string[] = [];
  const blockedTraining: string[] = [];
  for (const bot of BOTS) {
    if (ctx.robots.isAllowed(ctx.page.finalUrl, bot.token) !== false) continue;
    (isVisibilityCritical(bot) ? blockedCritical : blockedTraining).push(`${bot.token} (${bot.operator})`);
  }

  if (blockedCritical.length) {
    findings.push({
      status: 'fail',
      message: `This page is disallowed for crawlers that decide whether the site appears in search and AI answers: ${blockedCritical.join(', ')}.`,
      fix: 'Allow these user-agents in robots.txt. Blocking them removes the page from AI-assisted search results, not just from training data.',
    });
  }
  if (blockedTraining.length) {
    findings.push({
      status: 'info',
      message: `Training-only crawlers are disallowed: ${blockedTraining.join(', ')}. This is a business decision, not a visibility defect: it does not stop AI search from citing the page.`,
    });
  }
  if (!blockedCritical.length) {
    findings.push({ status: 'pass', message: 'All search and AI-search crawlers may fetch this page.' });
  }
  return result('robots-rules', title, 'discoverability', 3, findings);
};
