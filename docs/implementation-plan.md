# Implementation plan

MVP = phases 1–3, from 16 November to 13 December 2026 (~55 h). Each task is small enough for one Claude Code session and has an acceptance criterion. Tick a task only when lint, typecheck and tests are green and you have reviewed the diff.

Every week ends with something you can show in an interview.

**Terms.** A *check result* is the outcome of one CheckId for one audit; every audit has 16 (one per CheckId), each with one of six statuses: `pass`, `warn`, `fail`, `info`, `not_checked`, `not_applicable`. A *finding* is a check result with status `warn` or `fail` — only these represent potential SEO issues.

---

## Week 1 · 16–22 Nov · ~10 h — Foundations and safe fetching

Demo at the end: CI is green, `POST /api/audits` returns the title/description/h1 check results for a real URL, and localhost is rejected.

- [ ] **1.1 Monorepo skeleton** — npm workspaces with `apps/backend` (NestJS), `apps/frontend` (Next.js), `packages/shared`; root scripts `dev`, `lint`, `typecheck`, `test`; strict TS base config; ESLint + Prettier.
  *Done when:* `npm install && npm run lint && npm run typecheck && npm test` pass on an empty project.
- [ ] **1.2 Local database** — `docker-compose.yml` with PostgreSQL, `.env.example`, Zod-validated config module in the API, `GET /api/health`.
  *Done when:* `docker compose up -d && npm run dev` → `/api/health` returns 200.
- [ ] **1.3 CI** — GitHub Actions on every push: install with `npm ci`, lint, typecheck, test (npm cache keyed on `package-lock.json`).
  *Done when:* a failing test turns the pipeline red.
- [ ] **1.4 ADR 0001** — monorepo and stack choice (context, decision, alternatives). *You write it; Claude Code can review.*
- [ ] **1.5 Shared package** — `CheckId`, `CheckStatus`, `Priority`, `normalizeUrl()` with tests.
  *Done when:* both apps import from `@seo-audit/shared`; `normalizeUrl` has ≥ 8 test cases.
  *Pending:* the frontend integration is done in task 3.1 (URL form), with a real use rather than an artificial import.
- [x] **1.6 ADR 0002 — SafeFetcher** — decide timeouts (whole-operation deadline), error → HTTP status mapping, allowed ports. *You write it, starting from the proposals in `apps/backend/CLAUDE.md`.*
  *Status:* accepted — `docs/adr/0002-safe-fetcher.md`.

SafeFetcher is split into three tasks (design in ADR 0002, rules summarised in `apps/backend/CLAUDE.md` → "SafeFetcher"):

- [x] **1.7 IP policy** — `fetcher/ip-policy.ts`, pure, fail-closed function `isAllowedAddress(ip)`; `ipaddr.js` for parsing and matching, but an explicit range table with RFC comments, built from the IANA IPv4/IPv6 Special-Purpose Address Registries (snapshot date in the file; every entry blocked, whether or not marked "globally reachable"), instead of trusting `range() === 'unicast'` alone. IPv4 allowed only if in no table range; IPv6 allowed only inside `2000::/3` and in no table range there; IPv4-mapped IPv6 checked as IPv4; 6to4, Teredo, NAT64 blocked; only canonical text accepted.
  *Done when:* table-driven tests cover every table entry (first and last address plus a neighbouring public address), public IPv4/IPv6, IPv4-mapped and transition forms, non-canonical and unparseable input.
- [x] **1.8 URL policy** — `fetcher/url-policy.ts`: scheme, credentials, default ports only, `localhost`/`*.localhost`/single-label hosts, IP literals checked with ip-policy; `fetcher.errors.ts` with the first typed errors.
  *Done when:* table-driven tests pass, including `http://127.0.0.1`, `http://[::ffff:7f00:1]`, `http://169.254.169.254`.
- [x] **1.9 Safe HTTP client** — `fetcher/service/safe-fetcher.service.ts` + `fetcher/module/fetcher.module.ts`: undici Agent with checked `lookup`, manual redirects (max 5, each re-checked), whole-operation deadline, 5 MB decoded-size limit, `text/html` only on the final 2xx page response (missing Content-Type rejected), per-call limits can only tighten (max 10 s / 5 MB; robots.txt 500 KiB), User-Agent, 4xx/5xx returned as results; exception filter at the API boundary with the ADR 0002 mapping (400/422/502/504) and error codes in `packages/shared`. The relaxed test policy exists only in test code.
  *Done when:* tests with a real undici Agent and a fake resolver cover private address, DNS rebinding, mixed addresses, redirect to metadata/localhost, 6 redirects, > 5 MB (plain and gzip), slow body, missing and non-HTML Content-Type; a test proves the module wires the strict policy.
- [x] **1.10 Engine + first checks** — `Check` contract, engine service that parses once with cheerio; checks `title_presence`, `title_length`, `title_pixel_width`, `meta_description_presence`, `meta_description_length`, `h1_presence`, `h1_multiple` with fixtures for each status they return; `thresholds.ts` with sources.
  *Resolved in 1.10:* a check module declares several CheckIds (`ids`) and returns one result per id (`CheckResult[]`); `CheckResult` lives in `packages/shared`; contract in `apps/backend/CLAUDE.md`.
  *Resolved in 1.5:* a check that could not run is `not_checked`, distinct from `fail`. `title_pixel_width` is an approximation (at most `warn`) and the first to defer if time runs short.
- [x] **1.11 README v1** — concept, architecture diagram, roadmap, local setup.

If week 1 runs long, 1.10 moves to the start of week 2 — don't shorten the SafeFetcher tests.

## Week 2 · 23–29 Nov · 13–18 h — Complete engine and persistence (closes phase 1)

Demo: a full audit with all 16 check results saved in PostgreSQL, retrievable by ID, cached for 24 h.

- [x] **2.1 Checks** `heading_order`, `canonical_presence`, `canonical_validity`, `robots_directives` (meta tag + `X-Robots-Tag` header; `noindex`/`nofollow` may be intentional → never an automatic `fail`) — fixtures and tests first.
  *Resolved in 2.1:* `CheckResult` has an optional `details` list (at most `MAX_DETAILS` = 50 flat entries; identifiers and numbers only, totals counted in full in `measured`). Elements inside `<template>` are ignored by every check that reads headings, canonical links or robots meta tags.
  - `heading_order`: a skip is `currentLevel > previousLevel + 1`, a `warn`, never a `fail`; empty headings are ignored and counted; no headings with text → `not_applicable`.
  - `canonical_presence` / `canonical_validity`: `<head>` only (links in `<body>` counted as `bodyCount`); every declaration inspected; empty `href`, unparseable URL, non-http(s) protocol and credentials → `fail`; relative URL, fragment, HTTP on an HTTPS page, another host and several canonical links → `warn`. Hosts compared without one leading `www.` and a trailing dot (no Public Suffix List). Not covered: the HTTP `Link` header, `<base href>`, reachability of the target.
  - `robots_directives`: generic and Googlebot directives from meta tags (`<head>` and `<body>`) and `X-Robots-Tag`; Googlebot's effective rules are the generic ones plus its own, restrictions win; contradictions checked on each crawler's effective rules; supported crawlers are a list in the check, so adding Bingbot is one entry. Not covered: other crawlers, other rules (`nosnippet`, `max-snippet`, ...), unknown `name: value` rules in a header line (read as a crawler prefix), directives separated only by spaces.
  - SafeFetcher: repeated `X-Robots-Tag` lines are joined with `\n` instead of `, `, so a crawler prefix applies only to its own line; every other header is still joined with `, `. The header type and the security logic are unchanged.
- [x] **2.2 Checks** `img_alt_presence` (an empty `alt=""` is valid for decorative images), `structured_data_presence` (absent = `info`), `structured_data_validity` (safe JSON-LD parsing; invalid JSON = `fail`; renamed from `structured_data_syntax` before it was used, because it also checks basic structure).
  *Resolved in 2.2:*
  - `img_alt_presence`: every `<img>` outside `<template>` and `<noscript>`, lazy-loaded, hidden and tracking images included; a missing `alt` → `warn` whatever `role`/ARIA say; an empty or whitespace-only `alt` (`normalizeText`) is counted as `emptyAltCount`, never an issue; no images → `not_applicable`. `details`: `{ position, issue: 'missing_alt' }`. Alt text quality is in the backlog (`img_alt_quality`).
  - `structured_data_presence` / `structured_data_validity`: one module, JSON-LD only, `<head>` and `<body>`, `<template>` ignored. Presence counts every script, broken or not; none → `info`. Validity: `empty_script`, `invalid_json`, `invalid_root`, `invalid_node` → `fail`; `empty_object`, `empty_array`, `missing_context`, `missing_type` → `warn` (heuristics, not JSON-LD errors). Top-level nodes (root object, root array items, `@graph` items at any depth, walked with a queue) are the only ones checked; `@graph` items inherit the wrapper's context, `@context: null` resets it, root array items inherit nothing; an `@id`-only node needs no `@type`; an object with `@graph` and other properties is checked as a node too. Each script counts once by its worst issue; `issueCount` counts distinct script/issue pairs.
- [x] **2.3 Check** `initial_render` — heuristic on the initial HTML: body text ratio after removing scripts/styles; threshold documented; low text = `warn`, never an automatic `fail`; fixture of a React "app shell".
  *Resolved in 2.3:* body text from a copy of `<body>` without `script`, `style`, `noscript`, `template`, `svg` (the shared document is never changed); text nodes joined with a space, `normalizeText`, code points. `measured`: `htmlLength`, `textLength`, `textRatio` (percentage, 2 decimals, 0 for empty HTML; the status uses the rounded value). `warn` only when `textLength < 150` **and** `textRatio < 5` (`INITIAL_RENDER` in `thresholds.ts`, this tool's own heuristic, not a Google rule); otherwise `pass`, never `fail`; no `details`. A heuristic on the initial HTML, not a rendering or indexability test: hidden text counts, a shell with 150+ characters of server-rendered navigation passes.
- [x] **2.4 Check** `broken_links` — injected `LinkChecker`, HEAD (GET on 405), max 50 links, concurrency 5, via SafeFetcher; only confirmed unavailable links (404, 410) count as broken, 403/429/5xx/timeouts are reported as unverified.
  *Resolved in 2.4:*
  - SafeFetcher: new `checkLink(url, { deadlineMs })` → `{ status }`. HEAD first; GET from the original URL when HEAD answers 405, and also to confirm a HEAD 404/410 (only a GET 404/410 counts as broken). Same URL policy, safe lookup, manual redirects (max 5) and error mapping as `fetchPage`; `Accept: */*`; no Content-Type rule; no body is ever read. One deadline (`LINK_DEADLINE_MS` = 5 s, can only be tightened) covers HEAD, GET and every hop. The redirect loop is shared with `fetchPage` (private `follow()`), whose behaviour is unchanged and covered by regression tests. ADR 0002 updated (rule 11).
  - `LinkChecker` (`engine/link-checker.ts`): maps 2xx → `available`, 404/410 → `broken`, any other status → `unverified` (`http_status`), and typed errors → `unverified` (`timeout`, `dns_failure`, `network_error`, `too_many_redirects`, `blocked_by_policy`, `error`). Never throws, never reads error messages.
  - Extraction: every `<a href>` outside `<template>`; hrefs resolved against the first http(s) `<base href>` or the final URL; empty, fragment-only, unparseable, non-http(s) and self links skipped; fragment removed, query kept, duplicates merged at their first position. Internal = same host after removing one leading `www.` (`engine/site-host.ts`, shared with `canonical_validity`).
  - Selection and limits (`BROKEN_LINKS` in `thresholds.ts`): internal links first, then external, each in document order, at most 50; 5 checks at a time; each link at most 5 s and never more than the budget left; 15 s total budget, no request started with less than 1 s left (`time_budget`). URLs with credentials are never requested (`credentials_in_url`).
  - Statuses: no eligible link → `not_applicable`; any confirmed broken link → `fail`; no link verified → `not_checked`; some unverified, none broken → `warn`; all available → `pass`. `measured`: `uniqueLinkCount`, `internalLinkCount`, `externalLinkCount`, `selectedLinkCount`, `availableLinkCount`, `brokenLinkCount`, `unverifiedLinkCount`, `allLinksSelected`. `details`: broken, then unverified links, as `{ position, internal, outcome, status, reason }`. Messages separate selection, availability, confirmed broken and unverified links, and say when only a sample was checked.
  - Privacy: a link is identified only by its 1-based position among the page's anchors (first occurrence, before deduplication and prioritisation); no URL, host, path, query, anchor text or error message in results or logs. More informative diagnostics are in the backlog.
  - `EngineModule` imports `FetcherModule`; `broken_links` is built by a factory around `SafeFetcherService`. A module test proves link checks use the strict policy.
- [ ] **2.5 robots.txt** — `fetcher/robots-policy.ts`, fetched through `SafeFetcher`; respected for the requested page; tests for allowed, disallowed, missing, unreachable.
- [ ] **2.6 Prisma** — schema for Audit, Finding, Recommendation, first migration, `PrismaService`.
  *Open decision before this task:* the field list (start from `apps/backend/CLAUDE.md`).
- [ ] **2.7 Audits endpoints** — `POST` (201 / 200 cache / 400 / 429), `GET /:id`, `GET ?domain=`; Supertest e2e tests with mocked fetcher.
- [ ] **2.8 Phase 1 check** — go through the week 1 and week 2 demos and every *Done when* in weeks 1–2 of this plan, and tick them.

## Week 3 · 30 Nov–6 Dec · 13–18 h — Dashboard, performance, deploy (phase 2)

Demo: a live HTTPS link you can put in your CV.

- [ ] **3.1 Input page** — form with client validation, loading state, API errors shown clearly. Integrates `@seo-audit/shared` into the frontend: client validation uses `normalizeUrl()` (`null` → inline error), with no duplicated URL rules.
  *Done when:* the frontend imports and uses `@seo-audit/shared` (this completes the remaining part of 1.5).
- [ ] **3.2 Report page** — server-rendered, score, check results grouped by status, recent audits for the domain, mobile-friendly.
- [ ] **3.3 PageSpeed Insights** — client with Zod-parsed response, mobile strategy, missing field data as `null`, failure does not break the audit.
- [ ] **3.4 Performance section** in the report, "not available" states.
- [ ] **3.5 SEO of the tool** — metadata, canonical, Open Graph, `noindex` on reports, sitemap, robots, JSON-LD, Lighthouse CI.
- [ ] **3.6 ADR 0003 — AWS service** (e.g. App Runner vs ECS Fargate vs Elastic Beanstalk), linked to AWS Developer exam topics. *You decide.*
- [ ] **3.7 AWS** — budget alert first, then RDS, container deploy, HTTPS, secrets out of the repo.
- [ ] **3.8 Live link** in README, CV and LinkedIn.

## Week 4 · 7–13 Dec · 13–18 h — AI Marketing Advisor (phase 3)

Demo: report with "AI suggestion" cards tied to measured findings; the 30-second pitch.

- [ ] **4.1 Advisor schema** — `AdvisorOutputSchema` in `packages/shared`; prompt in its own file, versioned.
- [ ] **4.2 Gemini client** — one call per audit, input = findings (`warn`/`fail` check results) + performance only, structured JSON output.
- [ ] **4.3 Validation and filtering** — Zod validation, drop recommendations with unknown `checkId` (logged), tests for valid, invalid and hallucinated output.
- [ ] **4.4 Graceful degradation** — audit saved and flagged when Gemini or PageSpeed fail; tests.
- [ ] **4.5 AI section in the report** — visually distinct, labelled "AI suggestion".
- [ ] **4.6 Content** — 2 guides (`initial_render`, `meta_description_length` suggested), Search Console with sitemap, privacy-friendly analytics, one conversion (audits started from home).
- [ ] **4.7 Final README** — screenshots, live link, architectural choices, the tool's audit of its own home page.

---

## Known issues

- **Intermittent failure in a SafeFetcher Content-Type test** (found while closing task 1.9, 14 Dec 2026).
  - *Observed:* `safe-fetcher.content.spec.ts > Content-Type of the final 2xx response > rejects "application/json"` failed twice: once in a full `npm test` run and once with only that file running. It failed with "expected an error, but none was thrown": `fetchPage` resolved instead of throwing `UnsupportedContentTypeError`. About 45 later runs (on the 1.9 commit and the commit before it, alone and in the full suite) all passed. The test checks code that 1.9's final fixes did not change.
  - *Hypothesis, not confirmed:* the request reached a different server. The test server listens on `::` with a random port, while the fake resolver sends requests to `127.0.0.1`. If another process (or a parallel test, e.g. the TLS spec, which binds `127.0.0.1`) holds the same port on `127.0.0.1`, macOS may route the connection to the more specific bind; any non-2xx reply from that server is a result, not an error. No port collision has been observed.
  - *Next step if it recurs:* log the response status and server port in the failing test; if the hypothesis holds, bind the test server to the loopback address the resolver returns.
- **Intermittent failure in a SafeFetcher Content-Encoding test** (found while closing task 2.3, 18 Dec 2026). Investigate before deployment (week 3).
  - *Observed:* `safe-fetcher.content.spec.ts > Content-Encoding > maps a corrupt compressed body to UpstreamUnreachableError` failed once in a full `npm test` run. The SafeFetcher code and its tests had not changed (`git diff` empty for `src/fetcher` and `test/unit/fetcher`). Immediately afterwards the file passed 10 times on its own and the full suite passed 3 times (1259/1259). The failure output was not captured.
  - *Root cause:* unknown. It is in the same spec file as the Content-Type failure above, but no link between them has been established.
  - *Next step:* when it recurs, capture the full assertion output (expected vs. actual error type) and the order of tests in the run; then run the file repeatedly, alone and in the full suite, to estimate how often it fails.

---

## Backlog (after 13 Dec, phase 4 — do not start earlier)

Multi-page crawler · cross-page duplicates · job queue · PDF export · IT/DE reports · monitoring.

Deferred CheckIds (decided in 1.5; add an ID only when its check is built):
- `img_alt_empty` — an empty `alt` is correct for decorative images, so it could only ever be `info`; the count can go in `img_alt_presence.measured`.
- `img_dimensions` — CSS can also prevent layout shift and is invisible without rendering (false positives); PageSpeed CLS covers it.
- `structured_data_consistency` — matching JSON-LD to visible content needs rules per schema type and is close to semantic evaluation.
- Microdata and RDFa — `structured_data_presence` and `structured_data_validity` read JSON-LD only (Google's recommended format); pages using only Microdata or RDFa get `info` / `not_applicable` today.
- Advanced structured data validation — full JSON-LD processing (remote contexts, expansion, `@id` values), schema.org types and properties, and Google's required properties for rich results. The MVP checks only JSON syntax and basic structure, with `missing_context` / `missing_type` as heuristics; `issueCount` counts distinct script/issue pairs, not affected nodes.
- `internal_links` — no threshold to judge a count against; link structure is out of scope.
- `nofollow_links` — often intentional, so only `info`; overlaps page-level `nofollow` in `robots_directives`.
- More informative link diagnostics — `broken_links` identifies a link only by its position among the page's anchors, never by URL, host, path or anchor text, so a report cannot say *which* link is broken. Showing the URL needs a privacy model first: public shareable reports vs. private ones, which parts of a URL may be shown (host only, path, query with tokens removed), and how long they are stored. Not before phase 4.
- AI content checks (title relevance, clarity, keyword stuffing) — need a separate AI Content Advisor design; Gemini never creates check results or findings.
- `img_alt_quality` — possible AI-assisted improvement: whether alt text describes the image and is relevant to it (`img_alt_presence` only checks that an alt attribute exists). Needs the alt text and probably the image itself, which today's rules forbid (no page text is stored; Gemini never sees page content), so its architecture, privacy implications and data requirements will be evaluated separately. Not before phase 4.

## How to give Claude Code a task

> Read `CLAUDE.md` and `docs/implementation-plan.md`. Implement task **1.7**. Restate the acceptance criteria, write the tests first, then the implementation. Stop and ask if you need a decision not covered by the project docs or an ADR.
