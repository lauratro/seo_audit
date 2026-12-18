# SEO Audit Tool

A technical SEO audit for a single web page. You enter a URL; the tool fetches the page safely, runs a set of deterministic checks, and explains the results in plain language, with a public link you can share.

> **Work in progress.** The secure fetching layer and all 16 SEO checks are built and tested. The audit API, the database, the report pages, performance data, AI recommendations and deployment are still planned. See [Status](#status) and [Roadmap](#roadmap).

## Why this project

Small business owners, marketers and junior developers often need a quick answer to "is this page set up correctly for search engines?" Existing tools either show long lists of technical warnings without context, or give vague advice that is hard to verify.

This tool aims to sit in between:

- **Facts first.** Every result comes from a check that measures something exact (for example "the title is 78 characters long") and can be reproduced.
- **Explained in business terms.** In a later phase, an AI assistant (Google Gemini) will turn the measured issues into prioritised recommendations. It will only interpret results the checks produced; it never invents findings and never sees the page's HTML.
- **Honest about uncertainty.** A missing description, several `<h1>` headings, a `noindex` directive or a canonical URL pointing to another host are reported as warnings or observations, not as errors, because they can be intentional. Thresholds without an official Google rule are labelled as industry recommendations.

It is also a portfolio project: the code is meant to be small, tested and explainable line by line.

## Status

| Area | Status |
|---|---|
| Monorepo, TypeScript, linting, CI (GitHub Actions) | Implemented |
| API skeleton with validated configuration and `GET /api/health` | Implemented |
| **SafeFetcher**: secure HTTP client for user-supplied URLs (SSRF protection) | Implemented, tested |
| **SEO engine** with all 16 checks | Implemented, tested |
| Shared types and error codes (`packages/shared`) | Implemented |
| Frontend | Placeholder page only |
| Audit API (`POST /api/audits`, `GET /api/audits/:id`) | Planned |
| Database persistence (PostgreSQL + Prisma) | Planned (local PostgreSQL container is already set up) |
| Report pages in the frontend | Planned |
| PageSpeed Insights performance data | Planned |
| Gemini recommendations | Planned |
| Deployment on AWS | Planned |

SafeFetcher and the engine are not yet reachable over HTTP: they are used by the test suite today and will be connected by the audit API.

## Implemented features

### SafeFetcher: safe requests to user-supplied URLs

An audit tool fetches pages chosen by anonymous users. Without controls, a user could make the server call internal services or the cloud metadata endpoint (`169.254.169.254`), a vulnerability called Server-Side Request Forgery (SSRF). Every request to a user-supplied URL goes through one component, `SafeFetcher`, which:

- allows only `http`/`https` on their default ports, and rejects URLs with credentials, `localhost` and single-label hosts;
- checks **every resolved IP address at connection time** against an explicit table of blocked ranges built from the IANA special-purpose registries (private, loopback, link-local, cloud metadata, multicast, …), which prevents DNS rebinding;
- follows redirects manually (at most 5) and re-checks every hop;
- applies one deadline to the whole operation (10 s) and limits the body to 5 MB **after** decompression, so compressed "bombs" and slow responses are stopped;
- accepts only `text/html` for the final page, and returns 4xx/5xx responses as results rather than errors;
- returns the response headers with lowercase names, joining a repeated header with `, `. The exception is `X-Robots-Tag`: its lines are joined with a line break, because a crawler prefix such as `googlebot:` applies only to the rest of its own line, and joining with `, ` would move the next line's generic directives under that prefix;
- checks links for `broken_links` with `checkLink`: HEAD first, GET when needed, at most 5 s per link for HEAD, GET and every redirect together, and no response body is ever read (see [Broken links](#broken-links));
- throws typed errors that the API maps to clear responses (`400`, `422`, `502`, `504`) without exposing internal addresses.

Requests identify themselves with the User-Agent `SEOAuditTool/0.1 (+https://github.com/lauratro/seo_audit)`.

The full design and its reasons are in [ADR 0002](docs/adr/0002-safe-fetcher.md).

### SEO engine and the implemented checks

The engine parses the HTML once and runs independent checks on it. Each result has a status (`pass`, `warn`, `fail`, `info`, `not_checked` or `not_applicable`), the exact measured values and a short message. Some results also list individual elements, such as each skipped heading level (at most 50, all of them counted). If one check fails or returns invalid data, only its own results become `not_checked`; the others still run. Every check is a pure function of the page, except `broken_links`, which sends requests through SafeFetcher via an injected `LinkChecker` (a fake in tests).

No text from the analysed page is stored: results hold only numbers, booleans and short identifiers (for example `relative_url` or `noindex`), never titles, headings, URLs or header values.

All 16 planned checks are implemented:

| Check | What it measures | Possible results |
|---|---|---|
| `title_presence` | A `<title>` with text exists | pass / fail |
| `title_length` | Title length, 30–60 characters recommended | pass / warn |
| `title_pixel_width` | Estimated display width, about 580 px or less (an approximation) | pass / warn |
| `meta_description_presence` | A meta description with text exists | pass / warn |
| `meta_description_length` | Description length, 70–160 characters recommended | pass / warn |
| `h1_presence` | At least one `<h1>` with text | pass / warn |
| `h1_multiple` | Number of `<h1>` headings with text | pass / info |
| `heading_order` | No heading level is skipped in the `<h1>`–`<h6>` sequence (e.g. `h2` → `h4`); going back up is fine. Every skip is counted | pass / warn / not_applicable |
| `canonical_presence` | A `<link rel="canonical">` exists in `<head>`; canonical links in `<body>` are counted but ignored, as search engines do | pass / warn |
| `canonical_validity` | Every canonical link in `<head>`. Missing or empty `href`, unparseable URL, protocol other than http(s) or credentials in the URL → fail. Relative URL, fragment, HTTP on an HTTPS page, another host or several canonical links → warn | pass / warn / fail / not_applicable |
| `img_alt_presence` | Every `<img>` (lazy-loaded, hidden and tracking images included) has an `alt` attribute. An empty `alt=""` is valid for decorative images and only counted; a missing `alt` → warn | pass / warn / not_applicable |
| `robots_directives` | `index`, `follow`, `all`, `noindex`, `nofollow` and `none` from `robots` and `googlebot` meta tags and `X-Robots-Tag` headers, generic or Googlebot-specific. `noindex`, `nofollow` or contradictory directives → warn, never fail | pass / warn |
| `structured_data_presence` | At least one JSON-LD script (`<script type="application/ld+json">`) in `<head>` or `<body>`, valid or not. None → info, because structured data is optional | pass / info |
| `structured_data_validity` | Each JSON-LD script parses as JSON and has a basic JSON-LD structure. Empty script, invalid JSON, a top level that is not an object or array, or a non-object item in an array or `@graph` → fail. Empty object or array, or a top-level item without `@context` or `@type` (SEO heuristics, not JSON-LD errors) → warn | pass / warn / fail / not_applicable |
| `initial_render` | A heuristic on the initial HTML response, not a rendering or indexability test: the amount of body text (outside `script`, `style`, `noscript`, `template` and `svg`) and its share of the HTML. Under 150 characters **and** under 5 % of the HTML → warn (the page may depend on JavaScript to display its main content); a low ratio alone is fine | pass / warn |
| `broken_links` | Whether the page's `http`/`https` links are available (up to 50, internal links first; see [Broken links](#broken-links)). Any link confirmed unavailable (404 or 410, confirmed with GET) → fail. Some links could not be verified (403, 429, 5xx, timeout, DNS or network error, blocked by the security policy, credentials in the URL, time budget used up) and none is broken → warn. No link could be verified → not_checked. No links to check → not_applicable | pass / warn / fail / not_checked / not_applicable |

Google publishes no length limits for titles or descriptions. The ranges above are industry recommendations; each one's source is documented in [`thresholds.ts`](apps/backend/src/engine/thresholds.ts). Elements inside `<template>` are never rendered, so every check that reads headings, canonical links, robots meta tags, images or JSON-LD ignores them.

Known limitations of these checks in the first version:

- **Canonical URLs:** only the HTML is read; a canonical sent in an HTTP `Link` header is not detected. `<base href>` is not applied when resolving relative URLs. Hosts are compared after removing one leading `www.`, without the Public Suffix List, so a subdomain and an unrelated domain both count as "another host". Whether the canonical target is reachable, redirects or is indexable is not checked.
- **Robots directives:** only generic and Googlebot directives are evaluated; other crawlers (including `googlebot-news`) are ignored, and other rules such as `nosnippet` or `max-snippet` are out of scope. In an `X-Robots-Tag` line, an unknown `name: value` rule is read as a crawler prefix, so the generic directives after it on that line are ignored (the four rules with values that Google documents are recognised). Directives separated only by spaces are ignored. Flagging contradictory directives, and treating `index` and `follow` as allowed, are rules of this tool; Google only documents that the more restrictive directive applies. robots.txt is handled separately (planned).
- **Image alt text:** only `<img>` elements in the initial HTML are read. Images inside `<noscript>`, images added by JavaScript, CSS background images, inline SVG, `<input type="image">` and `<object>` are not checked. CSS is not evaluated, so hidden images and tracking pixels count. A missing `alt` is reported whatever the `role` or ARIA attributes. The quality and relevance of alt text are not judged (a possible AI-assisted improvement, see the backlog).
- **Structured data:** JSON-LD only; Microdata, RDFa and JSON-LD added by JavaScript are not detected. Only JSON syntax and basic structure are checked: no remote `@context` is fetched, and schema.org types and properties, Google's required properties, rich result eligibility and consistency with the visible content are not validated. JSON parsing is strict, so comments or HTML comment wrappers count as invalid JSON. An issue found in several items of one script counts once.
- **Initial render:** a heuristic on the initial HTML only. No JavaScript runs and no CSS is evaluated, so the result says nothing certain about what a browser or Google renders or indexes, and hidden text (menus, modals, `display:none`) counts as text. The thresholds (150 characters, 5 %) are this tool's own heuristic, not a Google rule or ranking factor: 150 characters is about two sentences, more than a loading message or a few navigation links; an app shell's HTML is mostly tags and scripts, so its ratio is near 0. Both must be low for a warning, because server-rendered apps often have a low ratio (large inline scripts and hydration data) with plenty of text. A shell with 150 or more characters of server-rendered navigation passes. Text in `<textarea>`, `<option>`, `<button>` and fallback content counts; text in adjacent inline elements gains a space. Lengths are code points of the decoded HTML, not bytes on the network.
- **Broken links:** only `<a href>` links in the initial HTML are checked; links added by JavaScript, `<area>`, `<link>`, images and scripts are not. Pages with more than 50 unique links get a sample (internal links first), and the message says how many were not checked. Some sites block automated requests (403, 429) or answer slowly; those links are reported as unverified, so a site with strong bot protection may get `warn` or `not_checked` although its links work. A 5xx is never called permanently broken. Links to sites on non-default ports, to private addresses or with credentials are never requested, because the security policy forbids it. Subdomains count as external links. Results show positions, not URLs (see below).

### Broken links

`broken_links` is the only check that makes network requests, so it has its own limits:

- **Selection:** links are taken from every `<a href>` outside `<template>`, resolved against `<base href>` or the final page URL. Fragment-only, `mailto:`, `tel:`, `javascript:`, unparseable and self links are skipped; fragments are removed and duplicates merged; the query is kept, because `?page=2` is another page. **Internal links** (same host, ignoring one leading `www.`) are selected first, then external links, each in document order, up to **50 unique links**. Beyond that the check is a sample: `allLinksSelected` is `false` and the message says how many links were not checked.
- **Requests:** at most **5 at a time**, all through SafeFetcher with the same SSRF protections as the page fetch (URL policy, IP check at connection time, re-checked redirects). Each link gets **at most 5 s**, shared by HEAD, GET and every redirect. All link checks share a **total budget of 15 s**; once less than 1 s is left, no new request starts and the remaining links are unverified (`time_budget`). This keeps a synchronous audit bounded.
- **HEAD, then GET:** a HEAD request first, because no body is needed. If HEAD answers 405 (method not allowed), a GET follows. If HEAD answers 404 or 410, a GET is sent to **confirm** it, because some servers answer HEAD wrongly; if the GET finds the page, the link is available. Bodies are never downloaded.
- **Broken vs. unverified:** a link is **broken** only when a GET confirms 404 (Not Found) or 410 (Gone). Every response that allows no reliable conclusion is **unverified**, with a reason code: `http_status` (403, 429, 5xx, ...), `timeout`, `dns_failure`, `network_error`, `too_many_redirects`, `blocked_by_policy`, `credentials_in_url` (never requested) or `time_budget`. Unverified links never count as broken: a temporary error or bot protection is not a dead link.
- **Diagnostics by position:** each broken or unverified link is listed as `{ position, internal, outcome, status, reason }`, where `position` is the 1-based index of its first `<a href>` among the page's anchors, in document order, counted before deduplication and prioritisation (skipped anchors such as `mailto:` count too). `measured` holds the counts: unique, internal, external, selected, available, broken and unverified links.
- **Privacy:** reports are public, shareable links, and URLs can carry tokens, session IDs or personal data, so no URL, host, path, query parameter or anchor text is stored, and upstream error messages (which may contain the URL) are never read, stored or logged. The trade-off: the report says *which position* is broken, not which URL; finding it means looking at the page. More informative diagnostics, with a privacy model for public and private reports, are in the backlog.

## Architecture

```mermaid
flowchart LR
  user([Browser]) --> web["Next.js frontend<br/>apps/frontend"]
  web -->|"REST /api"| api["NestJS API<br/>apps/backend"]
  api --> audits["Audits module"]
  audits --> fetcher["SafeFetcher"]
  fetcher -->|"checked HTTP(S)"| site[("Audited website")]
  audits --> engine["SEO engine<br/>16 checks"]
  engine -->|"broken_links"| linkchecker["LinkChecker"]
  linkchecker -->|"checkLink: HEAD / GET"| fetcher
  audits --> psi["PageSpeed Insights client"]
  audits --> advisor["Gemini advisor"]
  audits --> db[("PostgreSQL<br/>via Prisma")]
  shared["packages/shared<br/>types, check IDs, error codes"] -.-> web
  shared -.-> api

  classDef planned stroke-dasharray: 5 5
  class audits,psi,advisor,db planned
```

Dashed boxes are planned; solid boxes exist today. The frontend currently serves a placeholder page. The engine's only outbound dependency is `broken_links`: `EngineModule` imports `FetcherModule` and wraps `SafeFetcher` in a `LinkChecker`, so link checks get the same SSRF protections as the page fetch and tests can replace them with a fake.

How an audit will work once the audit API exists: the API receives a URL → SafeFetcher fetches the page → the engine runs every check → PageSpeed Insights adds performance data → Gemini turns failing checks into recommendations that must reference those checks → the audit is saved and gets a shareable link.

## Technology stack

| Layer | Technology |
|---|---|
| Language | TypeScript (strict), Node.js 24 |
| Backend | NestJS, undici (HTTP client), cheerio (HTML parsing), Zod (validation), ipaddr.js |
| Frontend | Next.js (App Router), React |
| Shared | `@seo-audit/shared` package for API types and check catalogue |
| Database | PostgreSQL (Docker locally); Prisma planned |
| Testing | Vitest, Supertest |
| Quality | ESLint (type-aware), Prettier, GitHub Actions |
| Planned | Tailwind CSS, PageSpeed Insights API, Google Gen AI SDK (Gemini), AWS hosting |

Why a TypeScript monorepo with NestJS and Next.js: see [ADR 0001](docs/adr/0001-monorepo-and-stack.md).

## Repository structure

```
apps/
  backend/      NestJS API (@seo-audit/backend)
    src/fetcher/  SafeFetcher: URL and IP policies, safe DNS lookup, HTTP client, error mapping
    src/engine/   SEO engine, checks, thresholds
    src/config/   environment validation
    src/health/   GET /api/health
    test/         unit and end-to-end tests, HTML fixtures
  frontend/     Next.js frontend (@seo-audit/frontend)
packages/
  shared/       Types, check IDs and API error codes shared by both apps (@seo-audit/shared)
docs/
  adr/                    Architecture Decision Records
  implementation-plan.md  Task list and roadmap
.github/workflows/ci.yml  Lint, typecheck and tests on every push
docker-compose.yml        Local PostgreSQL
```

## Local development

### Prerequisites

- **Node.js 24** and npm (the version is pinned in [`.nvmrc`](.nvmrc); with nvm, run `nvm use`)
- **Docker** with Docker Compose, for the local PostgreSQL database

### Setup

```bash
git clone https://github.com/lauratro/seo_audit.git
cd seo_audit
npm install
cp .env.example .env      # local placeholder values; .env is git-ignored
docker compose up -d      # PostgreSQL on localhost:5433
npm run dev               # API on http://localhost:3001/api, frontend on http://localhost:3000
```

Check that the API is running:

```bash
curl http://localhost:3001/api/health
# {"status":"ok"}
```

### Environment variables

All variables are listed in [`.env.example`](.env.example) with local-development values.

| Variable | Used by | Purpose |
|---|---|---|
| `NODE_ENV` | API | `development`, `test` or `production` |
| `PORT` | API | API port (default `3001`) |
| `DATABASE_URL` | API | PostgreSQL connection string. Validated at startup; the API does not connect to the database yet. |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Docker Compose | Credentials of the local database; must match `DATABASE_URL` |
| `POSTGRES_PORT` | Docker Compose | Host port of the database (default `5433`, to avoid clashing with a local PostgreSQL on `5432`) |

The API reads environment variables only through a Zod-validated config module and fails at startup with a list of the invalid variables (never their values).

## Testing and code quality

Run from the repository root:

| Command | What it does |
|---|---|
| `npm test` | All tests (backend and shared package) |
| `npm test -w apps/backend -- <pattern>` | Backend tests matching a file name or pattern, e.g. `-- url-policy` |
| `npm run lint` | ESLint and Prettier check |
| `npm run format` | Format files with Prettier |
| `npm run typecheck` | TypeScript check of every package |
| `npm run build -w apps/backend` | Build the API |
| `npm run build -w apps/frontend` | Production build of the frontend |

Tests never contact external services. SafeFetcher tests run a real HTTP client against a local test server with a fake DNS resolver, so SSRF protections are tested end to end. Each SEO check has an HTML fixture for every result it can return. CI runs lint, typecheck and tests on every push.

## Security and architecture decisions

- **One gate for outbound requests.** Every request to a user-supplied URL goes through SafeFetcher; no other code calls an HTTP client on such a URL. The production policy cannot be relaxed by configuration. → [ADR 0002](docs/adr/0002-safe-fetcher.md)
- **No internal details in responses.** API errors contain a status, a code and a generic message only, never resolved IP addresses or stack traces. The API error filter and the SEO engine log fixed messages and codes, not page content or upstream error messages.
- **Facts from the engine, interpretation from AI (planned).** Gemini will receive only the measured findings, never the HTML, and any recommendation that does not refer to an existing finding is discarded.
- **Validation at every boundary.** Environment variables, check results and (later) external API responses are validated with Zod.
- **Monorepo with shared contracts.** Types and error codes are defined once and used by both apps. → [ADR 0001](docs/adr/0001-monorepo-and-stack.md)

Known limitations, including intermittent test failures under investigation, are listed in the [implementation plan](docs/implementation-plan.md#known-issues).

## Roadmap

The stages follow the four sections of the [implementation plan](docs/implementation-plan.md), which has the detailed task list.

| Stage | Scope | Status |
|---|---|---|
| 1 — Foundations and safe fetching | Monorepo, CI, configuration, SafeFetcher, SEO engine, first 7 checks, this README | Done (the frontend starts using the shared package with the URL form in stage 3) |
| 2 — Complete engine and persistence | Remaining 9 checks (all done: heading order, canonical, robots directives, image alt text, structured data, initial render, broken links), robots.txt support, Prisma schema, audit API | In progress |
| 3 — Dashboard, performance, deployment | URL form and report pages, PageSpeed Insights, SEO of the tool itself, AWS deployment (service chosen in a future ADR) | Planned |
| 4 — AI recommendations | Gemini advisor with validated JSON output, graceful degradation when it fails, "AI suggestion" section in the report | Planned |

**Out of scope for the first version:** multi-page crawling, scheduled monitoring, user accounts, PDF export and translated reports.
