import type { Check, Finding } from '../types.js';
import { result } from './result.js';

/**
 * Most AI crawlers do not execute JavaScript. Whatever is not in the raw HTML does not exist to them.
 */
export const rendering: Check = (ctx) => {
  const words = ctx.facts.wordCount;
  const spa = ctx.facts.emptyAppRoot ? ' An empty app mount point (#root/#app/#__next) suggests client-side rendering.' : '';
  const fix = 'Server-render (or pre-render) the main content so it is present in the initial HTML.';
  let finding: Finding;
  if (words < 50) finding = { status: 'fail', message: `Only ${words} words of content are in the HTML before JavaScript runs.${spa}`, fix };
  else if (words < 150) finding = { status: 'warn', message: `${words} words of content in the raw HTML: thin for an AI to answer from.${spa}`, fix };
  else finding = { status: 'pass', message: `${words} words of content are in the raw HTML (no JavaScript needed).` };
  return result('rendering', 'Content readable without JavaScript', 'retrievability', 3, [finding]);
};
