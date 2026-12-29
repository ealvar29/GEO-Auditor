/**
 * Why a crawler visits. The distinction drives the verdict: blocking a TRAINING crawler is a
 * legitimate business choice; blocking a SEARCH or USER-FETCH crawler removes the site from AI answers.
 */
export type BotRole = 'search-index' | 'ai-search' | 'ai-user-fetch' | 'ai-training';

export interface Bot {
  /** The robots.txt product token. */
  token: string;
  operator: string;
  role: BotRole;
  /** Absent for robots.txt-only tokens (e.g. Google-Extended), which never fetch anything themselves. */
  userAgent?: string;
}

// Operators rename and add crawlers often. Re-verify against each operator's published docs
// before relying on a verdict for a client: OpenAI, Anthropic, Perplexity, Google, Apple, Microsoft.
export const BOTS: Bot[] = [
  { token: 'Googlebot', operator: 'Google', role: 'search-index', userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
  { token: 'Bingbot', operator: 'Microsoft', role: 'search-index', userAgent: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)' },
  { token: 'OAI-SearchBot', operator: 'OpenAI', role: 'ai-search', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)' },
  { token: 'ChatGPT-User', operator: 'OpenAI', role: 'ai-user-fetch', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)' },
  { token: 'Claude-SearchBot', operator: 'Anthropic', role: 'ai-search', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +https://www.anthropic.com)' },
  { token: 'Claude-User', operator: 'Anthropic', role: 'ai-user-fetch', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +https://www.anthropic.com)' },
  { token: 'PerplexityBot', operator: 'Perplexity', role: 'ai-search', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)' },
  { token: 'Perplexity-User', operator: 'Perplexity', role: 'ai-user-fetch', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)' },
  { token: 'GPTBot', operator: 'OpenAI', role: 'ai-training', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)' },
  { token: 'ClaudeBot', operator: 'Anthropic', role: 'ai-training', userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)' },
  { token: 'CCBot', operator: 'Common Crawl', role: 'ai-training', userAgent: 'CCBot/2.0 (https://commoncrawl.org/faq/)' },
  { token: 'Google-Extended', operator: 'Google', role: 'ai-training' },
  { token: 'Applebot-Extended', operator: 'Apple', role: 'ai-training' },
];

/** Bots that decide whether the site appears in AI answers at all. */
export const isVisibilityCritical = (bot: Bot) => bot.role !== 'ai-training';
