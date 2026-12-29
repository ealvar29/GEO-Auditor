import { BOTS } from '../bots.js';
import { isChallenge } from '../fetch.js';
import { extractFacts } from '../html.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

const PROBED = ['Googlebot', 'OAI-SearchBot', 'ChatGPT-User', 'Claude-User', 'PerplexityBot', 'GPTBot', 'ClaudeBot'];

/**
 * Fetches the page as each crawler and compares the answer with the auditor's own baseline request.
 * Catches WAF / bot-manager rules keyed on the user-agent string. It CANNOT see rules keyed on
 * verified crawler IP ranges (e.g. Cloudflare's AI-bot blocking): a spoofed UA from our IP is not
 * a verified bot. Confirm those in the CDN settings or the server logs.
 */
export const botAccess: Check = async (ctx) => {
  const title = 'Same content served to crawlers as to browsers';
  if (!ctx.probeBots) {
    return result('bot-access', title, 'discoverability', 2, [{ status: 'info', message: 'Skipped (bot probing disabled).' }]);
  }

  const baseline = { status: ctx.page.status, words: ctx.facts.wordCount };
  const bots = BOTS.filter((b) => b.userAgent && PROBED.includes(b.token));
  const responses = await Promise.all(bots.map((b) => ctx.fetcher(ctx.page.finalUrl, { userAgent: b.userAgent })));

  const findings: Finding[] = [];
  bots.forEach((bot, i) => {
    const res = responses[i]!;
    const words = res.status === 200 ? extractFacts(res.body).wordCount : 0;
    if (isChallenge(res) || res.status !== baseline.status) {
      const why = isChallenge(res) ? 'a bot-protection challenge' : res.status || res.error;
      findings.push({
        status: 'fail',
        message: `${bot.token} got ${why} where the baseline request got ${baseline.status}.`,
        fix: `Check the WAF/CDN bot rules for the "${bot.token}" user-agent.`,
      });
    } else if (baseline.words > 0 && words < baseline.words * 0.5) {
      findings.push({
        status: 'warn',
        message: `${bot.token} received ${words} words of content against the baseline's ${baseline.words}.`,
        fix: 'Serve crawlers the same server-rendered content as browsers (no bot-specific stripping or challenge pages).',
      });
    }
  });

  if (!findings.length) {
    findings.push({ status: 'pass', message: `All ${bots.length} crawler user-agents got the same status and content as the baseline request.` });
  }
  findings.push({
    status: 'info',
    message: 'User-agent probe only. IP-verified bot blocking (e.g. a CDN "block AI bots" setting) is invisible from outside; confirm in the CDN dashboard or server logs.',
  });
  return result('bot-access', title, 'discoverability', 2, findings);
};
