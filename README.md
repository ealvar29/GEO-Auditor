# GEO-Auditor

Audits web pages for **generative engine optimisation (GEO)**: whether AI search (ChatGPT, Claude, Perplexity,
Google AI Overviews, Copilot) can find a page, read it, and understand it well enough to cite it.
Runs as a **CLI** and as an **MCP server**, over one shared core.

## What it checks

| Pillar | Question | Checks |
|---|---|---|
| **Discoverability** | Can AI crawlers find and fetch it? | robots.txt per crawler role · same response to crawler user-agents as to the baseline (WAF/CDN rules) · XML sitemap present, valid, on the right host |
| **Retrievability** | Can they read the content? | 200 + not `noindex`/`nosnippet` (meta and `X-Robots-Tag`) · canonical · content present **without JavaScript** |
| **Understandability** | Can they tell what it is about? | JSON-LD structured data (valid, which types, `Organization` on the home page) · title, meta description, one `<h1>`, heading outline, `lang` |

Each pillar scores 0–100 (pass = 1, warn = ½, fail = 0, weighted); the overall score is their mean.
`llms.txt` is **reported, never scored**: it is a proposal no major AI provider has committed to reading.

**Crawler roles matter.** Blocking a *training* crawler (`GPTBot`, `ClaudeBot`, `CCBot`, `Google-Extended`) is a
legitimate business choice and is reported as info. Blocking a *search* or *user-fetch* crawler (`OAI-SearchBot`,
`ChatGPT-User`, `Claude-SearchBot`, `Claude-User`, `PerplexityBot`, `Googlebot`, `Bingbot`) removes the site from
AI answers and fails the check. The crawler list lives in `src/bots.ts` and needs periodic re-verification
against each operator's documentation.

## Use

```bash
npm install
npm test                                   # offline: a fake fetcher, no network
npm run audit -- www.example.com           # Markdown report
npm run audit -- www.example.com --json    # machine-readable
npm run audit -- a.com b.com --no-bot-probe
npm run build                              # → dist/cli.js, dist/mcp.js
```

### As an MCP server (Claude Code)

```bash
npm run build
claude mcp add geo-auditor -- node G:/GitKraken/GEO-Auditor/GEO-Auditor/dist/mcp.js
```

Tools: `audit_url` (`url`, `probeBots`, `format`) and `list_ai_crawlers`. Both are read-only.

## What it cannot see (say so in client reports)

- **IP-verified bot blocking.** Crawler probes spoof the user-agent from our IP. A CDN that verifies real crawlers
  by IP range (e.g. Cloudflare's AI-bot setting) treats us as an ordinary visitor. Confirm in the CDN dashboard
  or the server logs which crawlers actually arrive and what they get.
- **Whether the site is actually cited.** A perfect score means "nothing stops an AI from using this page", not
  "AIs recommend this brand". That needs the visibility probe on the roadmap.
- **One page per run.** Audit the home page plus one page per template (product, article, category).

## Design notes

- **Honest user-agent for the baseline.** Bot managers fingerprint TLS/HTTP behaviour; a client claiming to be
  Chrome without behaving like Chrome is challenged (`cf-mitigated: challenge`). If the auditor itself is
  challenged, the audit stops instead of reporting the challenge page as the site's defects.
- **Untrusted input.** Bodies are capped at 5 MB with a 20 s timeout; HTML is parsed with `parse5` ≥ 8.1.1
  (cheerio was dropped: its pinned parser chain carried open DoS advisories for deeply nested documents).
- **SSRF guard.** Only http(s); private-network literals (`localhost`, `10/8`, `169.254.169.254`…) are refused
  unless `--allow-private`. Hostnames that *resolve* to private addresses are not caught: do not expose the MCP
  server to untrusted callers without adding a resolving guard.

## Roadmap

1. **Site mode**: sample one URL per template from the sitemap and aggregate.
2. **AI visibility probe**: run a fixed set of buying-intent questions through AI search APIs monthly and record
   whether the brand is named or linked (share of AI answers). This is the client-facing outcome metric.
3. **Log mode**: read CDN / App Service logs to report which real AI crawlers visited and what status they got.
4. **Fix generation**: emit JSON-LD snippets for Optimizely CMS page types, and Jira tickets per failed check.
5. **Opal tools**: expose the same tools to Optimizely Opal (the `Jaxon.Redirector.Opal` pattern).
