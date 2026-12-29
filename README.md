# GEO-Auditor

Audits web pages for **generative engine optimisation (GEO)**: whether AI search (ChatGPT, Claude, Perplexity,
Google AI Overviews, Copilot) can find a page, read it, and understand it well enough to cite it.
Runs as a **CLI** and as an **MCP server**, over one shared core.

## What it checks

| Pillar | Question | Checks |
|---|---|---|
| **Discoverability** | Can AI crawlers find and fetch it? | robots.txt per crawler role · same response to crawler user-agents as to the baseline (WAF/CDN rules) · XML sitemap present, valid, on the right host |
| **Retrievability** | Can they read the content? | 200 + not `noindex`/`nosnippet` (meta and `X-Robots-Tag`) · canonical · content present **without JavaScript** |
| **Understandability** | Can they tell what it is about? | Structured data, JSON-LD or microdata (valid, which types, `Organization` on the home page) · **product data** on product pages (name, offers with price/currency/availability, brand, image, sku/gtin; flags a price shown on the page but not declared) · title, meta description, one `<h1>`, heading outline, `lang` |

### Three modes

| Mode | What it does |
|---|---|
| `page` | Audits one URL. |
| `site` | Reads the sitemap, groups URLs by shape (a proxy for CMS templates), audits the home page + one sample per template, and reports each issue against the URLs it reaches: **fix once in the template, fix every URL it renders**. Markup issues scale by template; per-page settings (noindex, canonical) count only the sampled page; robots.txt/sitemap issues are site-wide. Only the default locale is sampled. |
| `compare` | `site` for several URLs, side by side: a client against its competitors. |
| `logs` | Reads server logs and reports which search and AI crawlers actually visited, what they got, and whether each was real (see below). |
| `fixes` | For each template failing structured data or product data: target JSON-LD filled with the sample page's real values, a field-to-CMS mapping (where each value was found, what should supply it), an Optimizely Razor partial, and a ticket with acceptance criteria. Every fix is **re-checked by the auditor**; `--logs` orders fixes by AI-crawler demand. `--out <dir>` writes one `.md` + `.cshtml` per template. |
| `kql` | Application Insights queries (timechart, bar chart, live-answer pages, AI referrals per week) for sites whose request telemetry carries `customDimensions.UserAgent`. |

### Getting DXP logs

```powershell
$env:DXP_CLIENT_KEY = '…'; $env:DXP_CLIENT_SECRET = '…'   # a key with access to that environment
.\scripts\fetch-dxp-logs.ps1 -ProjectId <guid> -Environment Production -Days 7 -OutDir C:\temp\site-logs
```

Downloads the `insights-logs-appservicehttplogs` container (Azure `AppServiceHTTPLogs` JSON), skipping
deployment slots. Keep `-OutDir` outside any repository: logs hold visitor IPs.

### Log mode: what real crawlers did

```bash
npm run audit -- logs ./logs/ --site www.example.com
```

Accepts W3C/IIS (Azure App Service file logs), Azure `AppServiceHTTPLogs` JSON, Cloudflare Logpush JSON and
nginx/Apache combined format, plain or `.gz`, as files or directories. It reports:

- **Requests per crawler** (chart + table): pages vs assets, refusals (401/403/429), 404s, server errors.
- **Real or spoofed**: each request's IP is checked against the operator's published ranges (OpenAI ×3,
  Perplexity ×2, Google, Bing). A request logged with a **CDN edge IP** is reported as *behind CDN*, never as
  spoofed: behind Cloudflare, the origin log holds Cloudflare's address, not the crawler's.
- **Used in live AI answers**: `ChatGPT-User`, `Claude-User`, `Perplexity-User` and similar fetch a page only when
  a person's conversation needs it. Their hits are direct evidence the site feeds AI answers.
- **Visits from AI answers**: referrers `chatgpt.com`, `perplexity.ai`, `claude.ai`, Gemini, Copilot, plus
  ChatGPT's `utm_source=chatgpt.com` tag.
- **With `--site`**: the pages AI crawlers read most, joined with a site audit, so fixes are ordered by
  what AI already reads.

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
npm run audit -- www.example.com                       # one page, Markdown report
npm run audit -- www.example.com --json                # machine-readable
npm run audit -- site www.example.com --templates 10   # whole site, by template
npm run audit -- compare www.client.com www.rival1.com www.rival2.com
npm run build                                          # → dist/cli.js, dist/mcp.js (the MCP server runs from dist/)
```

### As an MCP server (Claude Code)

```bash
npm run build
claude mcp add geo-auditor -- node G:/GitKraken/GEO-Auditor/GEO-Auditor/dist/mcp.js
```

Tools (all read-only): `audit_url`, `audit_site`, `compare_sites`, `analyze_crawler_logs`, `list_ai_crawlers`.
`analyze_crawler_logs` reads files on the machine running the server; keep the server local (stdio).

## What it cannot see (say so in client reports)

- **IP-verified bot blocking.** Crawler probes spoof the user-agent from our IP. A CDN that verifies real crawlers
  by IP range (e.g. Cloudflare's AI-bot setting) treats us as an ordinary visitor. Confirm in the CDN dashboard
  or the server logs which crawlers actually arrive and what they get.
- **Whether the site is actually cited.** A perfect score means "nothing stops an AI from using this page", not
  "AIs recommend this brand". That needs the visibility probe on the roadmap.
- **Site mode samples.** One page stands in for each template. Template grouping is by URL shape, which is a
  proxy: two templates can share a shape. Microdata Product is detected but its fields are not yet validated.

## Design notes

- **Honest user-agent for the baseline.** Bot managers fingerprint TLS/HTTP behaviour; a client claiming to be
  Chrome without behaving like Chrome is challenged (`cf-mitigated: challenge`). If the auditor itself is
  challenged, the audit stops instead of reporting the challenge page as the site's defects.
- **A failure to answer is not a finding.** One retry on timeout/429/5xx; a timed-out sitemap is a warning, not
  "no sitemap"; a body cut off by the timeout is kept as a sample. (Two competitor sitemaps were misreported as
  missing before this: one was 5.7 MB on a slow origin, one was a transient failure.)
- **Fair to manufacturers.** A Product with no offers only warns when no price is shown: distributor-sold
  brands legitimately publish no price.
- **Untrusted input.** Pages are capped at 5 MB / 20 s (sitemaps 20 MB / 60 s); HTML is parsed with `parse5` ≥ 8.1.1
  (cheerio was dropped: its pinned parser chain carried open DoS advisories for deeply nested documents).
- **SSRF guard.** Only http(s); private-network literals (`localhost`, `10/8`, `169.254.169.254`…) are refused
  unless `--allow-private`. Hostnames that *resolve* to private addresses are not caught: do not expose the MCP
  server to untrusted callers without adding a resolving guard.

## Roadmap

1. **Microdata validation**: validate Product fields declared as microdata, not just detect them.
2. **AI visibility probe**: run a fixed set of buying-intent questions through AI search APIs monthly and record
   whether the brand is named or linked (share of AI answers). This is the client-facing outcome metric.
3. **Log fetching**: pull DXP / Cloudflare logs directly instead of from downloaded files; trend over time.
4. **Fix generation, next steps**: read the real content-type property names from a client repo to fill the Razor mapping; open the Jira ticket directly.
5. **Opal tools**: expose the same tools to Optimizely Opal (the `Jaxon.Redirector.Opal` pattern).
