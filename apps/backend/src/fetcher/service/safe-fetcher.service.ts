import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Agent, type Dispatcher, request } from 'undici';

import {
  DNS_RESOLVER,
  FETCH_POLICY,
  type FetchPolicy,
  type Resolver,
} from '../fetch-policy.js';
import {
  FetcherError,
  FetchTimeoutError,
  TooManyRedirectsError,
  UpstreamUnreachableError,
} from '../fetcher.errors.js';
import { discardBody, readHtmlBody } from '../read-html-body.js';
import { createSafeLookup } from '../safe-lookup.js';

export const USER_AGENT =
  'SEOAuditTool/0.1 (+https://github.com/lauratro/seo_audit)';

/** One redirect that was followed: the URL that answered, and its status. */
export interface RedirectHop {
  url: string;
  status: number;
}

/** The response of the audited page. 4xx/5xx are results, not errors. */
export interface FetchResult {
  status: number;
  /**
   * Lowercase names; repeated headers joined with ", ", except
   * X-Robots-Tag, whose lines are joined with "\n". Set-Cookie is excluded.
   * A null-prototype object: only real headers are found.
   */
  headers: Record<string, string>;
  finalUrl: URL;
  /** Redirects followed before the final response, in order. */
  redirects: RedirectHop[];
  /** The decoded HTML; null for non-2xx, 204 and 205 responses. */
  body: string | null;
}

/** ADR 0002, rule 4: at most 5 redirects, i.e. at most 6 requests. */
export const MAX_REDIRECTS = 5;

/** ADR 0002, rule 5: default and maximum deadline for the whole operation. */
export const MAX_DEADLINE_MS = 10_000;

export interface FetchPageOptions {
  /** Shorter deadline in ms; can only tighten MAX_DEADLINE_MS. */
  deadlineMs?: number;
  /** Smaller limit on decoded body bytes; can only tighten MAX_BODY_BYTES. */
  maxBytes?: number;
}

/** ADR 0002, rule 6: default and maximum decoded body size (5 MiB). */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** ADR 0002, rule 5: default and maximum deadline of one link check. */
export const LINK_DEADLINE_MS = 5_000;

export interface CheckLinkOptions {
  /** Shorter deadline in ms; can only tighten LINK_DEADLINE_MS. */
  deadlineMs?: number;
}

/** The outcome of a link check: the final status, after redirects. */
export interface LinkCheckResult {
  status: number;
}

/**
 * HEAD statuses that are checked again with GET: 405 (HEAD not allowed),
 * and 404/410, because some servers answer HEAD wrongly. Only a GET can
 * confirm that a link is broken.
 */
const GET_AFTER_HEAD: ReadonlySet<number> = new Set([404, 405, 410]);

/** One request of the redirect loop: what to send. */
interface RequestKind {
  method: 'GET' | 'HEAD';
  accept: string;
}

const PAGE_REQUEST: RequestKind = { method: 'GET', accept: 'text/html' };
const LINK_HEAD: RequestKind = { method: 'HEAD', accept: '*/*' };
const LINK_GET: RequestKind = { method: 'GET', accept: '*/*' };

/** The final response of the redirect loop; its body is still unread. */
interface FinalResponse {
  response: Dispatcher.ResponseData;
  url: URL;
  redirects: RedirectHop[];
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

// Successful, but without page content by definition (RFC 9110 §15.3.5,
// §15.3.6): reported with body null, not as an unsupported Content-Type.
const NO_CONTENT_STATUSES: ReadonlySet<number> = new Set([204, 205]);

// undici's own timeouts: a second layer behind the deadline.
const TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

// Socket error codes that mean "the website could not be reached".
const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
]);

// Certificate verification failures, as Node reports them on error.code:
// the OpenSSL X509_V_ERR_* names from the Node.js TLS docs ("X509
// certificate error codes"), without CRL codes (no CRLs are used) and
// OUT_OF_MEM (a local failure). Plus Node's own hostname check.
const TLS_ERROR_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'CERT_SIGNATURE_FAILURE',
  'CERT_NOT_YET_VALID',
  'CERT_HAS_EXPIRED',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_CHAIN_TOO_LONG',
  'CERT_REVOKED',
  'INVALID_CA',
  'PATH_LENGTH_EXCEEDED',
  'INVALID_PURPOSE',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

// Handshake and protocol failures: Node names every OpenSSL SSL error
// "ERR_SSL_" + its reason (e.g. ERR_SSL_WRONG_VERSION_NUMBER,
// ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE), so they can't be listed.
const TLS_PROTOCOL_ERROR_PREFIX = 'ERR_SSL_';

/**
 * The only way the API makes requests to user-supplied URLs
 * (docs/adr/0002-safe-fetcher.md). Every connection goes through the safe
 * lookup, so the socket only ever connects to an address that passed the
 * IP policy.
 */
@Injectable()
export class SafeFetcherService implements OnModuleDestroy {
  private readonly agent: Agent;

  constructor(
    @Inject(FETCH_POLICY) private readonly policy: FetchPolicy,
    @Inject(DNS_RESOLVER) resolver: Resolver,
  ) {
    // undici's per-phase timeouts never exceed the deadline; the deadline
    // signal below is what actually bounds the operation.
    this.agent = new Agent({
      headersTimeout: MAX_DEADLINE_MS,
      bodyTimeout: MAX_DEADLINE_MS,
      connect: {
        lookup: createSafeLookup(resolver, policy.isAllowedAddress),
        timeout: MAX_DEADLINE_MS,
      },
    });
  }

  async fetchPage(
    input: string,
    options: FetchPageOptions = {},
  ): Promise<FetchResult> {
    const deadlineMs = checkLimit(
      'deadlineMs',
      options.deadlineMs,
      MAX_DEADLINE_MS,
    );
    const maxBytes = checkLimit('maxBytes', options.maxBytes, MAX_BODY_BYTES);
    return this.withDeadline(deadlineMs, (signal) =>
      this.fetchWithin(input, signal, maxBytes),
    );
  }

  /**
   * Checks a link without reading any body: HEAD, then GET from the start
   * when HEAD answers 405, 404 or 410 (GET_AFTER_HEAD). HEAD, GET and every
   * redirect hop share one deadline (ADR 0002, rules 5–6). Returns the
   * status of the last request; the caller classifies it.
   */
  async checkLink(
    input: string,
    options: CheckLinkOptions = {},
  ): Promise<LinkCheckResult> {
    const deadlineMs = checkLimit(
      'deadlineMs',
      options.deadlineMs,
      LINK_DEADLINE_MS,
    );
    return this.withDeadline(deadlineMs, async (signal) => {
      const head = await this.follow(input, LINK_HEAD, signal);
      discardBody(head.response.body);
      if (!GET_AFTER_HEAD.has(head.response.statusCode)) {
        return { status: head.response.statusCode };
      }
      const get = await this.follow(input, LINK_GET, signal);
      // Never downloaded: the status is all a link check needs.
      discardBody(get.response.body);
      return { status: get.response.statusCode };
    });
  }

  /**
   * One signal for the whole operation: DNS, connect, every request and
   * redirect hop, headers and body. Per-request timeouts would add up.
   */
  private async withDeadline<T>(
    deadlineMs: number,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.timeout(deadlineMs);
    try {
      return await operation(signal);
    } catch (error) {
      if (signal.aborted && !(error instanceof FetcherError)) {
        throw new FetchTimeoutError({ cause: error });
      }
      throw toFetcherError(error);
    }
  }

  private async fetchWithin(
    input: string,
    signal: AbortSignal,
    maxBytes: number,
  ): Promise<FetchResult> {
    const { response, url, redirects } = await this.follow(
      input,
      PAGE_REQUEST,
      signal,
    );

    // Non-2xx responses (incl. 3xx without Location) are results; their
    // body is not read, whatever its Content-Type (ADR 0002, rule 8).
    // 204 and 205 have no page content: results with body null (rule 7).
    const isSuccess = response.statusCode >= 200 && response.statusCode < 300;
    let body: string | null = null;
    if (isSuccess && !NO_CONTENT_STATUSES.has(response.statusCode)) {
      body = await readHtmlBody(response, maxBytes);
    } else {
      discardBody(response.body);
    }

    return {
      status: response.statusCode,
      headers: toHeaderRecord(response.headers),
      finalUrl: url,
      redirects,
      body,
    };
  }

  /**
   * Sends `kind` to the URL and follows redirects until a final response,
   * whose body is left unread for the caller. Redirects are followed here,
   * not by undici, so every target passes the URL policy and a new host
   * goes through the safe lookup again (ADR 0002, rule 4).
   */
  private async follow(
    input: string,
    kind: RequestKind,
    signal: AbortSignal,
  ): Promise<FinalResponse> {
    let url = this.policy.checkUrl(input);
    const redirects: RedirectHop[] = [];

    for (;;) {
      const response = await this.send(url, kind, signal);
      const location = response.headers.location;

      if (
        REDIRECT_STATUSES.has(response.statusCode) &&
        typeof location === 'string'
      ) {
        // Never download a redirect body: it could be large or slow.
        // Destroying it closes the connection, which is cheap here.
        discardBody(response.body);
        if (redirects.length === MAX_REDIRECTS) {
          throw new TooManyRedirectsError();
        }
        redirects.push({ url: url.href, status: response.statusCode });
        url = this.policy.checkUrl(location, url);
        continue;
      }
      return { response, url, redirects };
    }
  }

  /** One request through the safe Agent; never follows redirects. */
  private send(
    url: URL,
    kind: RequestKind,
    signal: AbortSignal,
  ): Promise<Dispatcher.ResponseData> {
    return request(url, {
      dispatcher: this.agent,
      method: kind.method,
      headers: { 'user-agent': USER_AGENT, accept: kind.accept },
      signal,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.agent.close();
  }
}

/** Keeps our typed errors; maps known network failures; rethrows the rest. */
export function toFetcherError(error: unknown): unknown {
  if (error instanceof FetcherError) {
    return error;
  }
  const code =
    error instanceof Error && 'code' in error ? String(error.code) : '';
  if (TIMEOUT_CODES.has(code)) {
    return new FetchTimeoutError({ cause: error });
  }
  if (
    UNREACHABLE_CODES.has(code) ||
    TLS_ERROR_CODES.has(code) ||
    code.startsWith(TLS_PROTOCOL_ERROR_PREFIX)
  ) {
    return new UpstreamUnreachableError({ cause: error });
  }
  return error;
}

/**
 * Per-call limits can only tighten the maximum (ADR 0002, rules 5–6). A
 * wrong value is a programming error, so it throws a RangeError.
 */
function checkLimit(
  name: string,
  value: number | undefined,
  max: number,
): number {
  if (value === undefined) {
    return max;
  }
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new RangeError(
      `${name} must be an integer in 1..${max}, got ${value}`,
    );
  }
  return value;
}

function toHeaderRecord(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  // No prototype: a lookup such as record['constructor'] finds only real
  // headers, and a header named "__proto__" is a plain property.
  const record = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(headers)) {
    // Set-Cookie can't be joined with commas (its Expires contains one),
    // and no check needs another site's cookies.
    if (value !== undefined && name !== 'set-cookie') {
      // Repeated list headers (Link, ...) may be joined with ", " without
      // changing their meaning (RFC 9110 §5.3). X-Robots-Tag is the
      // exception: a crawler prefix ("googlebot: noindex") covers the rest
      // of its own line, so ", " would put the next line's generic rules
      // under that prefix. Its lines are joined with "\n", which a header
      // value can never contain (RFC 9110 §5.5).
      const separator = name === 'x-robots-tag' ? '\n' : ', ';
      record[name] = Array.isArray(value) ? value.join(separator) : value;
    }
  }
  return record;
}
