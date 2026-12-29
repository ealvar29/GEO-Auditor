#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { auditUrl } from './audit.js';
import { BOTS } from './bots.js';
import { generateFixes } from './fixes.js';
import { kqlMarkdown } from './kql.js';
import { analyzeLogs } from './logs/analyze.js';
import { compareToMarkdown, fixesToMarkdown, logsToMarkdown, siteToMarkdown, toMarkdown } from './report.js';
import { auditSite, compareSites } from './site.js';

const server = new McpServer({ name: 'geo-auditor', version: '0.1.0' });
const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

server.registerTool(
  'audit_url',
  {
    title: 'GEO audit of a web page',
    description:
      'Audits one URL for generative-search readiness: whether AI crawlers may fetch it (robots.txt, bot/WAF rules, sitemap), ' +
      'whether its content is readable without JavaScript and indexable, and whether it is understandable (JSON-LD, headings). ' +
      'Returns a 0-100 score per pillar and prioritised fixes. Makes ~12 HTTP requests to the target site.',
    inputSchema: {
      url: z.string().describe('Page to audit, e.g. "https://www.example.com/products/x" or "example.com".'),
      probeBots: z.boolean().default(true).describe('Re-fetch the page as each AI crawler user-agent. Disable for a lighter audit.'),
      format: z.enum(['markdown', 'json']).default('markdown'),
    },
    annotations: readOnly,
  },
  async ({ url, probeBots, format }) => {
    try {
      const report = await auditUrl(url, { probeBots });
      return { content: [{ type: 'text', text: format === 'json' ? JSON.stringify(report, null, 2) : toMarkdown(report) }] };
    } catch (e) {
      return errorResult(e);
    }
  },
);

const errorResult = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }] });

server.registerTool(
  'audit_site',
  {
    title: 'GEO audit of a whole site, by template',
    description:
      'Reads the sitemap, groups URLs by shape (a proxy for CMS templates), audits the home page plus one sample per template, ' +
      'and reports each issue against the number of URLs its template renders ("fix once, fixes N pages"). Includes product-data ' +
      'checks for commerce templates. Makes roughly 30-60 HTTP requests to the site.',
    inputSchema: {
      url: z.string().describe('Site home page, e.g. "www.example.com".'),
      maxTemplates: z.number().int().min(1).max(20).default(8).describe('Templates to sample besides the home page.'),
      format: z.enum(['markdown', 'json']).default('markdown'),
    },
    annotations: readOnly,
  },
  async ({ url, maxTemplates, format }) => {
    try {
      const report = await auditSite(url, { maxTemplates });
      return { content: [{ type: 'text', text: format === 'json' ? JSON.stringify(report, null, 2) : siteToMarkdown(report) }] };
    } catch (e) {
      return errorResult(e);
    }
  },
);

server.registerTool(
  'compare_sites',
  {
    title: 'Compare GEO readiness of several sites',
    description:
      'Runs audit_site on each URL in turn and returns a side-by-side table: overall and pillar scores, structured-data coverage, ' +
      'product-data coverage. Use it to benchmark a client against its competitors. Slow: about one site-audit per URL.',
    inputSchema: {
      urls: z.array(z.string()).min(2).max(6).describe('Home pages to compare; put the client first.'),
      maxTemplates: z.number().int().min(1).max(12).default(6),
      format: z.enum(['markdown', 'json']).default('markdown'),
    },
    annotations: readOnly,
  },
  async ({ urls, maxTemplates, format }) => {
    try {
      const results = await compareSites(urls, { maxTemplates });
      return { content: [{ type: 'text', text: format === 'json' ? JSON.stringify(results, null, 2) : compareToMarkdown(results) }] };
    } catch (e) {
      return errorResult(e);
    }
  },
);

server.registerTool(
  'analyze_crawler_logs',
  {
    title: 'Which search and AI crawlers visit a site, from its server logs',
    description:
      'Reads web-server log files on this machine (W3C/IIS, Azure AppServiceHTTPLogs JSON, Cloudflare Logpush JSON, nginx/Apache ' +
      'combined; plain or .gz; files or directories) and reports per crawler: requests, pages, refusals, 404s, and whether each ' +
      'request came from the operator\'s published IP ranges (verified / spoofed / behind CDN). Also counts user-triggered AI ' +
      'fetches (evidence the site is used in live AI answers) and visits referred by AI answers. With `site`, joins the pages AI ' +
      'reads most with a site audit to show which templates lack structured data.',
    inputSchema: {
      paths: z.array(z.string()).min(1).describe('Local log files or directories.'),
      site: z.string().optional().describe('Home page to audit and join with the most-crawled pages, e.g. "www.example.com".'),
      verify: z.boolean().default(true).describe('Verify crawler IPs against published ranges (downloads them).'),
      format: z.enum(['markdown', 'json']).default('markdown'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ paths, site, verify, format }) => {
    try {
      const report = await analyzeLogs(paths, { site, verify });
      return { content: [{ type: 'text', text: format === 'json' ? JSON.stringify(report, null, 2) : logsToMarkdown(report) }] };
    } catch (e) {
      return errorResult(e);
    }
  },
);

server.registerTool(
  'generate_fixes',
  {
    title: 'Structured-data fixes per template',
    description:
      'Audits the site by template, then for each template failing structured data or product data proposes the fix: target JSON-LD ' +
      'filled with the sample page\'s real values, a field-to-CMS mapping table, an Optimizely Razor partial skeleton, and a ticket with ' +
      'acceptance criteria. Each fix is re-checked by the auditor. With `logs`, fixes are ordered by AI-crawler demand.',
    inputSchema: {
      url: z.string().describe('Site home page.'),
      maxTemplates: z.number().int().min(1).max(20).default(8),
      logs: z.array(z.string()).optional().describe('Local server-log files or directories, to order fixes by AI demand.'),
    },
    annotations: readOnly,
  },
  async ({ url, maxTemplates, logs }) => {
    try {
      const { site, fixes } = await generateFixes(url, { maxTemplates, logs });
      return { content: [{ type: 'text', text: [fixesToMarkdown(site, fixes), ...fixes.map((f) => f.ticket)].join('\n\n---\n\n') }] };
    } catch (e) {
      return errorResult(e);
    }
  },
);

server.registerTool(
  'app_insights_queries',
  {
    title: 'Application Insights queries for crawler and AI-referral charts',
    description:
      'Returns KQL to paste into Application Insights → Logs: crawler requests per day (timechart), top crawlers with refusals ' +
      '(bar chart), pages fetched for live AI answers, and visits from AI answers per week. Needs the request user-agent in ' +
      'customDimensions.UserAgent.',
    inputSchema: { days: z.number().int().min(1).max(90).default(30) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ days }) => ({ content: [{ type: 'text', text: kqlMarkdown(days) }] }),
);

server.registerTool(
  'list_ai_crawlers',
  {
    title: 'Known search and AI crawlers',
    description:
      'Lists the crawler tokens the auditor evaluates, their operator, and their role. Role matters: blocking an "ai-training" ' +
      'crawler is a business choice, while blocking "search-index", "ai-search" or "ai-user-fetch" removes the site from AI answers.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => ({
    content: [{ type: 'text', text: BOTS.map((b) => `${b.token}\t${b.operator}\t${b.role}`).join('\n') }],
  }),
);

await server.connect(new StdioServerTransport());
