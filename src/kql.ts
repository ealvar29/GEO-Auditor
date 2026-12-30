import { AI_REFERRERS, BOTS } from './bots.js';

/**
 * Application Insights (KQL) queries for the same numbers log mode computes, for sites whose
 * `requests` telemetry carries the user-agent in customDimensions.UserAgent (OxyChem does, via
 * UserAgentTelemetryInitializer; most sites need that initializer added first).
 *
 * Counts use sum(itemCount), not count(): App Insights samples adaptively, and itemCount is how many
 * real requests each stored row stands for.
 */
export function kqlQueries(days = 30): { title: string; query: string }[] {
  const ordered = [...BOTS].sort((a, b) => b.token.length - a.token.length);
  const caseExpr = ordered.map((b) => `ua contains "${b.token}", "${b.token}"`).join(',\n    ');
  const roleExpr = ordered.map((b) => `bot == "${b.token}", "${b.role}"`).join(',\n    ');
  const classify = [
    `| extend ua = tostring(customDimensions.UserAgent)`,
    `| extend bot = case(\n    ${caseExpr},\n    "")`,
    `| where bot != ""`,
    `| extend role = case(\n    ${roleExpr},\n    "")`,
  ].join('\n');
  const hosts = Object.keys(AI_REFERRERS).map((h) => `"${h}"`).join(', ');

  return [
    {
      title: 'Search and AI crawler requests per day (timechart)',
      query: [`requests`, `| where timestamp > ago(${days}d)`, classify, `| summarize requests = sum(itemCount) by bot, bin(timestamp, 1d)`, `| render timechart`].join('\n'),
    },
    {
      title: 'Top crawlers, with refusals and errors (bar chart)',
      query: [
        `requests`,
        `| where timestamp > ago(${days}d)`,
        classify,
        `| summarize requests = sum(itemCount), refused = sumif(itemCount, resultCode in ("401", "403", "429")), notFound = sumif(itemCount, resultCode == "404"), serverErrors = sumif(itemCount, toint(resultCode) >= 500) by bot, role`,
        `| order by requests desc`,
        `| render barchart`,
      ].join('\n'),
    },
    {
      title: 'Pages AI assistants fetched for a live answer (user-triggered)',
      query: [
        `requests`,
        `| where timestamp > ago(${days}d)`,
        classify,
        `| where role == "ai-user-fetch"`,
        `| summarize fetches = sum(itemCount) by page = tostring(split(url, "?")[0]), bot`,
        `| order by fetches desc`,
        `| take 25`,
      ].join('\n'),
    },
    {
      title: 'Visits from AI answers per week (needs RefererHost or Referer in customDimensions, or ChatGPT\'s utm_source)',
      query: [
        `requests`,
        `| where timestamp > ago(${days}d)`,
        // RefererHost is the bare host (what the Jaxon initializer logs); Referer is a full URL.
        `| extend rawHost = coalesce(tostring(customDimensions.RefererHost), tostring(parse_url(tostring(customDimensions.Referer)).Host))`,
        `| extend refHost = tolower(replace_regex(rawHost, @"^www\\.", ""))`,
        `| extend utm = tolower(extract(@"[?&]utm_source=([^&]+)", 1, url))`,
        `| where refHost in (${hosts}) or utm in (${hosts})`,
        `| extend source = iff(isnotempty(refHost) and refHost in (${hosts}), refHost, utm)`,
        `| summarize visits = sum(itemCount) by source, bin(timestamp, 7d)`,
        `| render columnchart`,
      ].join('\n'),
    },
  ];
}

export function kqlMarkdown(days = 30): string {
  return [
    `# Application Insights queries: search and AI crawlers (last ${days} days)`,
    '',
    'Paste each into Application Insights → Logs. They need the request user-agent in `customDimensions.UserAgent`.',
    '',
    ...kqlQueries(days).flatMap((q) => [`## ${q.title}`, '', '```kql', q.query, '```', '']),
  ].join('\n');
}
