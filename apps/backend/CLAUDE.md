# apps/backend — NestJS API

Read the root `CLAUDE.md` first. This file adds API-specific rules.

## Module layout

```
src/
  config/       Zod-validated env config
  health/       GET /api/health
  fetcher/      SafeFetcher, IP policy, robots.txt
  engine/       Check contract, the checks, thresholds, engine service
    checks/     one file per check: title.check.ts, h1.check.ts, ...
  audits/       controller, service, DTOs; cache lookup; persistence
  pagespeed/    PageSpeed Insights client (phase 2)
  advisor/      Gemini AI advisor (phase 3)
  prisma/       PrismaService
test/
  unit/         mirrors src/, e.g. test/unit/fetcher/ip-policy.spec.ts
  e2e/          HTTP tests with Supertest, e.g. test/e2e/health.e2e.spec.ts
  fixtures/<checkId>/pass.html | warn.html | fail.html | info.html
  support/      shared test helpers, never run as tests, e.g. test/support/fetcher-test-kit.ts
                (the relaxed test-only fetch policy lives here, never in src/)
```

Folder conventions inside a feature:
- NestJS classes go in subfolders by role: `module/<feature>.module.ts`, `controller/<feature>.controller.ts`, `service/<name>.service.ts`. Example: `health/module/health.module.ts`, `fetcher/service/safe-fetcher.service.ts`.
- Plain TypeScript functions and types stay flat in the feature folder: `fetcher/ip-policy.ts`, `engine/thresholds.ts`, `engine/checks/title.check.ts`.
- Create a folder or a service only when it has real content. No empty folders, no pass-through services.
- Tests live outside `src/`. `tsconfig.build.json` compiles only `src/`, `tsconfig.json` covers `src/` and `test/` for typecheck.
- ESM: relative imports end in `.js` (`import { HealthModule } from './health/module/health.module.js'`).

All routes are under the global prefix `/api`.

## Check contract

One check module measures one element and may produce several granular results (decided in task 1.10). The contract lives in `src/engine/check.ts`; `CheckId`, `CheckStatus` and `CheckResult` come from `@seo-audit/shared`:

```ts
// packages/shared/src/checks/check-result.ts
export type MeasuredValue = string | number | boolean | null;  // JSON primitives; strings are identifiers
export type CheckDetail = Record<string, MeasuredValue>;        // one element, flat
export interface CheckResult {
  checkId: CheckId;
  status: CheckStatus;    // pass | warn | fail | info | not_checked | not_applicable
  measured: Record<string, MeasuredValue>;  // summary values and totals, e.g. { length: 78 }
  message: string;        // short, factual, English
  details?: CheckDetail[];  // optional per-element data, max 50 (MAX_DETAILS)
}

// apps/backend/src/engine/check.ts
export interface EngineInput {      // plain page data: no SafeFetcher, no HTTP objects
  requestedUrl: URL;
  finalUrl: URL;          // after redirects
  httpStatus: number;
  headers: Readonly<Record<string, string>>;
  html: string;
}
export interface CheckContext extends EngineInput {
  $: CheerioAPI;          // parsed once by the engine, shared by all checks: read only
}
export interface Check {
  readonly ids: readonly CheckId[];   // e.g. title.check.ts → title_presence, title_length, title_pixel_width
  run(context: CheckContext): CheckResult[] | Promise<CheckResult[]>;  // exactly one result per id
}
```

`EngineService.run(input)` parses the HTML once, runs every check registered in `EngineModule`, validates each check's output with Zod (exactly one result per declared id, known status, a message that is not blank after trimming, flat `measured` and `details` with JSON-primitive values, at most `MAX_DETAILS` details), and returns the results in catalogue order (`CHECK_IDS`). Two checks may not declare the same id (the constructor throws).

Status meanings (defined in `packages/shared/src/checks/check-status.ts`):
- `pass` — the check passed · `warn` — a potential issue that needs attention, possibly intentional · `fail` — a problem was detected
- `info` — a neutral observation, not an issue (e.g. no JSON-LD on the page)
- `not_checked` — the check could not run or was not executed · `not_applicable` — the check does not apply (e.g. description length when there is no description)

Rules:
- Checks are **pure** functions of the context: no network, no DB, no clock. The only exception is `broken_links`, which receives an injected `LinkChecker` so tests can replace it.
- All thresholds live in `engine/thresholds.ts`, each with a comment naming its source (e.g. Google Search Central). No magic numbers in check files.
- One check throwing must not break the audit: the engine catches it, logs it, and records its results as `not_checked`. The same applies to a check that returns invalid results, and to an exception thrown while validating them (validation is inside the same isolation boundary). The log line is a fixed reason — "Check threw an error", "Check returned invalid results" or "Check results could not be validated" — followed by the CheckIds; never raw HTML, extracted page text, the error message or the check's output.
- **No text from the analysed page is ever stored** (copyright and privacy). `measured` and `details` hold only structural data and numbers (`{ length: 78 }`, `{ position: 5, fromLevel: 2, toLevel: 4 }`): titles, descriptions, headings and other page text are never copied into results. Strings are allowed only as short lowercase identifiers (`/^[a-z0-9_-]{1,40}$/`, e.g. `"h2"`, `"relative_url"`); the engine's validation rejects anything else, including URLs. This is a safety net, not a guarantee: each check must emit structural data only, and its tests assert that no page text appears in its result.
- `details` lists individual elements (e.g. every skipped heading level) when the report needs them; totals stay in `measured`. A check keeps `details` to at most `MAX_DETAILS` (50) items; a longer list fails validation and its ids become `not_checked`. Each check documents its detail keys in its header comment.
- Text is entity-decoded, whitespace-collapsed (JavaScript `\s`, including `&nbsp;`) and trimmed before it is measured (`engine/text.ts`); whitespace-only text counts as empty. Lengths are Unicode code points.
- Duplicate elements: the first one is measured (as a browser does for `<title>`), the count goes into `measured`.
- Each check has tests for every status it can return (`pass`, `warn`, `fail`, `info`, `not_applicable`) using fixtures in `test/fixtures/<checkId>/`, plus edge cases (empty element, whitespace only, multiple elements).
- A technical observation is not automatically an SEO issue: `noindex`, `nofollow` and a canonical pointing elsewhere can be intentional, so they are `warn` or `info`, never an automatic `fail`.
- `structured_data_presence`: no JSON-LD → `info`. Syntax and structure errors are `structured_data_validity`'s job.
- `initial_render` is a heuristic on the initial HTML response, not proof of what a browser or Google renders: low text alone is `warn`, never an automatic `fail`.
- `broken_links` reports only confirmed unavailable links (e.g. 404, 410) as broken. Responses that allow no reliable conclusion (403, 429, 5xx, timeouts) are recorded separately as unverified; a 5xx is never described as permanently broken.

## SafeFetcher (security-critical)

Every outbound request to a user-supplied URL — the page, each redirect hop, robots.txt, broken-link HEAD requests — goes through `SafeFetcher`. The full design and its reasons are in `docs/adr/0002-safe-fetcher.md`; the rules below are the summary.

- Only `http:` and `https:`, and only the scheme's default port (`url.port === ''`). Reject URLs with credentials (`user:pass@`), and the hosts `localhost`, `*.localhost` and single-label names before any DNS lookup.
- Resolve DNS and reject non-public addresses with the pure, **fail-closed** `isAllowedAddress(ip)`. `ipaddr.js` parses and matches addresses, but `range() === 'unicast'` alone is not trusted: the policy is an explicit range table in `ip-policy.ts` with RFC citations, built from the IANA IPv4/IPv6 Special-Purpose Address Registries (snapshot date recorded in the file). Every registry entry is blocked, whether or not it is marked "globally reachable".
  - IPv4: allowed only if it is in **no** table range (private, loopback, link-local incl. `169.254.169.254`, CGNAT, `0.0.0.0/8`, documentation, benchmarking, multicast, reserved, broadcast, ...).
  - IPv6: allowed only inside `2000::/3` **and** in no table range there (e.g. `2001::/23`, `2001:db8::/32`, `3fff::/20`); everything outside `2000::/3` is blocked. IPv4-mapped IPv6 is checked as IPv4; 6to4, Teredo and NAT64 are blocked.
  - Only canonical text is accepted: four-part decimal IPv4 and exact RFC 5952 IPv6. The one exception is the RFC 5952 §5 form `::ffff:a.b.c.d` for IPv4-mapped addresses (canonical IPv4 part). Any other non-canonical, dotted, zone-ID, bracketed or unparseable input is blocked.
- **Validate the IP actually used for the connection**, not a separate earlier lookup (prevents DNS rebinding). With undici, do it in a custom `connect.lookup` on the `Agent`, resolving with `all: true` and rejecting if *any* address is blocked. IP literals in the URL skip `lookup`, so the URL policy checks them with the same IP policy.
- Redirects are followed manually, max 5; every `Location` is resolved against the current URL and fully re-validated.
- One whole-operation deadline (`AbortSignal.timeout`) covers DNS, connect, every hop and the body: 10 s for the page, shorter for robots.txt and link checks. Per-call options can only tighten limits (max 10 s, max 5 MB).
- Body limit counted while streaming, **after decompression** (gzip, deflate, br): 5 MB for the page, 500 KiB for robots.txt. Never trust `Content-Length`. Unknown or stacked `Content-Encoding` is an error.
- Only the final 2xx response of a page fetch must be `text/html`, checked from the headers before reading the body; a missing `Content-Type`, `application/xhtml+xml` and every other type are rejected. Redirect hops, non-2xx responses, robots.txt and link checks don't apply this rule.
- Upstream 4xx/5xx are returned as results (status, headers, final URL, redirect chain), not thrown, whatever their Content-Type; for non-2xx the body is discarded.
- User-Agent `SEOAuditTool/0.1 (+https://github.com/lauratro/seo_audit)` on every request (`USER_AGENT` in `safe-fetcher.service.ts`).
- SafeFetcher throws typed errors (`BlockedUrlError`, `FetchTimeoutError`, `ResponseTooLargeError`, ...) and knows nothing about HTTP. An exception filter at the API boundary maps them (400 invalid/blocked · 422 not auditable · 502 unreachable · 504 timeout, see ADR 0002) to `{ statusCode, code, message }`, with error codes from `@seo-audit/shared`. Never leak internal IPs or stack traces.

Testability: the IP and URL policies are pure functions with table-driven tests. Resolver and policy are injected: fetcher tests use a fake resolver with `.test` hostnames and a local server on `127.0.0.1`. A relaxed policy (loopback, any port) exists **only in test code**; `src/` exports none, no env variable (including `NODE_ENV`) or config can enable one, and a module test proves `FetcherModule` wires the strict policy. undici `MockAgent` bypasses `lookup`, so it is never used to test SSRF protection.

## Responsible crawling

- Check robots.txt (via SafeFetcher, parsed with `robots-parser`) for the requested page before fetching it. Disallowed → audit rejected with a clear message. robots.txt 404 → proceed.
- `broken_links`: `SafeFetcher.checkLink` — HEAD, GET on 405 and to confirm a HEAD 404/410; max 50 links per audit (internal first), concurrency 5, at most 5 s per link and a 15 s total budget (`BROKEN_LINKS`, ADR 0002 rule 11); same SafeFetcher rules. `EngineModule` imports `FetcherModule` only for this check.
- `@nestjs/throttler` on `POST /api/audits`, per IP.

## Audits API

- `POST /api/audits` `{ url }` → 201 new · 200 cached (same `normalizedUrl` within 24 h) · 400 invalid/blocked · 429 rate limited
- `GET /api/audits/:id` → audit + findings + recommendations · 404
- `GET /api/audits?domain=example.com` → last 10 audits for the domain
- `GET /api/health` → 200

The audit runs synchronously inside the POST request in the MVP. `normalizeUrl` lives in `packages/shared` with its own tests: trim, add `https://` when no scheme is given, http(s) only, lowercase scheme and host, drop default port, fragment and an empty `?`, keep path (case, trailing slash) and query as given; returns `null` when unparseable. It is not a security check — SafeFetcher's policies still apply.

## External services (phases 2–3)

- PageSpeed and Gemini are **optional enrichments**: if one fails or times out, the audit is still saved with engine findings and the response says what is missing.
- PageSpeed: mobile strategy; store Lighthouse score, LCP, INP, CLS. Missing field data is `null`, never `0`.
- Gemini: called **once** per audit. Input = only `warn`/`fail` findings + performance data, never HTML. Output validated with `AdvisorOutputSchema` (Zod). Recommendations whose `checkId` is not among this audit's findings are dropped and logged. If validation fails, save the audit without recommendations and flag it. Store the model version on each recommendation.
- In tests, PageSpeed and Gemini clients are always mocked.

## Database

Prisma schema models Audit, Finding, Recommendation; the fields are an open decision for task 2.6. Schema changes always go through `prisma migrate dev --name <change>`; never edit applied migrations.
