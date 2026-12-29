#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { auditUrl } from './audit.js';
import { BOTS } from './bots.js';
import { toMarkdown } from './report.js';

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
      return { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] };
    }
  },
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
