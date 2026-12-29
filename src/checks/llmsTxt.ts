import type { Check } from '../types.js';
import { result } from './result.js';

/**
 * Reported, never scored: llms.txt is a proposed convention, and no major AI provider has
 * committed to reading it. Recommending it as a fix would be selling hype.
 */
export const llmsTxt: Check = async (ctx) => {
  const res = await ctx.fetcher(`${ctx.origin}/llms.txt`);
  const isText = res.status === 200 && !/text\/html/i.test(res.headers['content-type'] ?? '');
  return result('llms-txt', 'llms.txt (emerging, unscored)', 'understandability', 0, [
    {
      status: 'info',
      message: isText
        ? '/llms.txt is present.'
        : '/llms.txt is absent. Unscored: it is a proposal that no major AI provider has committed to reading.',
    },
  ]);
};
