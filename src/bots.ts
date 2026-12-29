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
  // Seen in server logs; listed so robots.txt rules and log analysis both recognise them. Roles per
  // each operator's own description at the time of writing: re-verify before quoting to a client.
  { token: 'Applebot', operator: 'Apple', role: 'search-index' },
  { token: 'DuckAssistBot', operator: 'DuckDuckGo', role: 'ai-search' },
  { token: 'MistralAI-User', operator: 'Mistral', role: 'ai-user-fetch' },
  { token: 'meta-externalfetcher', operator: 'Meta', role: 'ai-user-fetch' },
  { token: 'meta-externalagent', operator: 'Meta', role: 'ai-training' },
  { token: 'Amazonbot', operator: 'Amazon', role: 'ai-training' },
  { token: 'Bytespider', operator: 'ByteDance', role: 'ai-training' },
];

/**
 * Published IP ranges, for telling a real crawler from a spoofed user-agent in server logs.
 * All use Google's `{ prefixes: [{ ipv4Prefix | ipv6Prefix }] }` shape (verified live 2026-12-29).
 */
export const IP_RANGE_SOURCES: Record<string, string> = {
  GPTBot: 'https://openai.com/gptbot.json',
  'OAI-SearchBot': 'https://openai.com/searchbot.json',
  'ChatGPT-User': 'https://openai.com/chatgpt-user.json',
  PerplexityBot: 'https://www.perplexity.ai/perplexitybot.json',
  'Perplexity-User': 'https://www.perplexity.ai/perplexity-user.json',
  Googlebot: 'https://developers.google.com/static/search/apis/ipranges/googlebot.json',
  Bingbot: 'https://www.bing.com/toolbox/bingbot.json',
};

/** Hosts whose referrals mean a person clicked a link inside an AI answer. */
export const AI_REFERRERS: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'chat.openai.com': 'ChatGPT',
  'perplexity.ai': 'Perplexity',
  'claude.ai': 'Claude',
  'gemini.google.com': 'Gemini',
  'copilot.microsoft.com': 'Copilot',
  'chat.mistral.ai': 'Mistral',
};

/** Bots that decide whether the site appears in AI answers at all. */
export const isVisibilityCritical = (bot: Bot) => bot.role !== 'ai-training';
