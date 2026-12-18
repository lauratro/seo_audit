import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  BlockedUrlError,
  DomainNotFoundError,
  FetchTimeoutError,
  TooManyRedirectsError,
} from '../../../src/fetcher/fetcher.errors.js';
import { STRICT_FETCH_POLICY } from '../../../src/fetcher/fetch-policy.js';
import {
  LINK_DEADLINE_MS,
  SafeFetcherService,
  USER_AGENT,
} from '../../../src/fetcher/service/safe-fetcher.service.js';
import {
  fakeResolver,
  LOOPBACK_V4,
  LOOPBACK_V6,
  RELAXED_TEST_POLICY,
  startTestServer,
  type TestServer,
} from '../../support/fetcher-test-kit.js';

// checkLink: HEAD first; GET when HEAD answers 405 (not allowed) or 404/410
// (confirmed, because some servers answer HEAD wrongly). One deadline for
// HEAD, GET and every redirect hop; no body is ever read. Same URL policy,
// safe lookup and manual redirects as fetchPage (ADR 0002).

interface Seen {
  method: string;
  path: string;
  accept: string | undefined;
  userAgent: string | undefined;
}

let server: TestServer;
let fetcher: SafeFetcherService;
let dns: ReturnType<typeof fakeResolver>;
let seen: Seen[];
/** Set when a streaming body was still being written as the socket closed. */
let streamClosedEarly: boolean;

function urlOf(path: string, host = 'site.test'): string {
  return `http://${host}:${server.port}${path}`;
}

function to(location: string): string {
  return urlOf(`/to?location=${encodeURIComponent(location)}`);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected an error, but none was thrown');
}

/** Status for HEAD and GET, from paths like /head/404/get/200. */
function statusFor(path: string, method: string): number | undefined {
  const match = /^\/head\/(\d{3})\/get\/(\d{3})$/.exec(path);
  if (!match) return undefined;
  return Number(method === 'HEAD' ? match[1] : match[2]);
}

beforeEach(async () => {
  seen = [];
  streamClosedEarly = false;
  server = await startTestServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://placeholder');
    const method = request.method ?? '';
    seen.push({
      method,
      path: url.pathname,
      accept: request.headers.accept,
      userAgent: request.headers['user-agent'],
    });

    const status = statusFor(url.pathname, method);
    if (status !== undefined) {
      response.writeHead(status, { 'content-type': 'text/html' });
      response.end(method === 'HEAD' ? undefined : 'body');
      return;
    }
    if (url.pathname === '/to') {
      response.writeHead(302, {
        location: url.searchParams.get('location') ?? '',
      });
      response.end('redirect body that must be discarded');
      return;
    }
    const chain = /^\/chain\/(\d+)$/.exec(url.pathname);
    if (chain && Number(chain[1]) > 0) {
      response.writeHead(301, { location: `/chain/${Number(chain[1]) - 1}` });
      response.end();
      return;
    }
    if (url.pathname === '/moved-to-missing') {
      response.writeHead(301, { location: '/head/404/get/404' });
      response.end();
      return;
    }
    if (url.pathname === '/pdf') {
      response.writeHead(200, { 'content-type': 'application/pdf' });
      response.end(method === 'HEAD' ? undefined : '%PDF-1.7');
      return;
    }
    if (url.pathname === '/no-content') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname === '/endless') {
      // HEAD not allowed; GET streams a body that never ends.
      if (method === 'HEAD') {
        response.writeHead(405);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      const chunk = Buffer.alloc(64 * 1024, 'x');
      const timer = setInterval(() => response.write(chunk), 5);
      response.on('close', () => {
        streamClosedEarly = !response.writableEnded;
        clearInterval(timer);
      });
      return;
    }
    if (url.pathname === '/hang') {
      return; // never answers
    }
    if (url.pathname === '/slow-head-then-hang') {
      if (method === 'HEAD') {
        setTimeout(() => {
          response.writeHead(405);
          response.end();
        }, 150);
      }
      return; // the GET never answers
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(method === 'HEAD' ? undefined : '<title>page</title>');
  });
  dns = fakeResolver([LOOPBACK_V4]);
  fetcher = new SafeFetcherService(RELAXED_TEST_POLICY, dns.resolver);
});

afterEach(async () => {
  await fetcher.onModuleDestroy();
  await server.close();
});

const methods = () => seen.map((s) => s.method);

describe('SafeFetcherService.checkLink — HEAD, then GET only when needed', () => {
  it('sends only HEAD when it answers 200', async () => {
    const result = await fetcher.checkLink(urlOf('/page'));
    expect(result).toEqual({ status: 200 });
    expect(methods()).toEqual(['HEAD']);
  });

  it('falls back to GET when HEAD answers 405', async () => {
    expect(await fetcher.checkLink(urlOf('/head/405/get/200'))).toEqual({
      status: 200,
    });
    expect(methods()).toEqual(['HEAD', 'GET']);
  });

  it.each([[404], [410]])(
    'confirms a HEAD %i with GET and returns the GET status',
    async (status) => {
      const result = await fetcher.checkLink(
        urlOf(`/head/${status}/get/${status}`),
      );
      expect(result).toEqual({ status });
      expect(methods()).toEqual(['HEAD', 'GET']);
    },
  );

  it('returns 200 when HEAD says 404 but GET finds the page', async () => {
    expect(await fetcher.checkLink(urlOf('/head/404/get/200'))).toEqual({
      status: 200,
    });
  });

  it('returns the GET status when the confirmation fails differently', async () => {
    expect(await fetcher.checkLink(urlOf('/head/404/get/503'))).toEqual({
      status: 503,
    });
  });

  it.each([[403], [429], [500], [503]])(
    'returns HEAD %i without a GET',
    async (status) => {
      const result = await fetcher.checkLink(urlOf(`/head/${status}/get/200`));
      expect(result).toEqual({ status });
      expect(methods()).toEqual(['HEAD']);
    },
  );

  it('sends Accept: */* and the User-Agent on HEAD and GET', async () => {
    await fetcher.checkLink(urlOf('/head/405/get/200'));
    expect(seen.map((s) => [s.accept, s.userAgent])).toEqual([
      ['*/*', USER_AGENT],
      ['*/*', USER_AGENT],
    ]);
  });

  it('accepts any Content-Type: a PDF is a 200', async () => {
    expect(await fetcher.checkLink(urlOf('/pdf'))).toEqual({ status: 200 });
  });

  it('returns 204 as a status', async () => {
    expect(await fetcher.checkLink(urlOf('/no-content'))).toEqual({
      status: 204,
    });
  });
});

describe('SafeFetcherService.checkLink — no body is read', () => {
  it('discards an endless GET body instead of downloading it', async () => {
    const started = Date.now();
    const result = await fetcher.checkLink(urlOf('/endless'));
    expect(result).toEqual({ status: 200 });
    expect(Date.now() - started).toBeLessThan(2000);
    await expect.poll(() => server.openConnections()).toBe(0);
    expect(streamClosedEarly).toBe(true);
  });
});

describe('SafeFetcherService.checkLink — redirects (shared with fetchPage)', () => {
  it('follows redirects with HEAD and returns the final status', async () => {
    expect(await fetcher.checkLink(urlOf('/chain/3'))).toEqual({
      status: 200,
    });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      'HEAD /chain/3',
      'HEAD /chain/2',
      'HEAD /chain/1',
      'HEAD /chain/0',
    ]);
  });

  it('confirms a 404 reached through a redirect with GET from the start', async () => {
    expect(await fetcher.checkLink(urlOf('/moved-to-missing'))).toEqual({
      status: 404,
    });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      'HEAD /moved-to-missing',
      'HEAD /head/404/get/404',
      'GET /moved-to-missing',
      'GET /head/404/get/404',
    ]);
  });

  it('rejects a 6th redirect', async () => {
    expect(await errorOf(fetcher.checkLink(urlOf('/chain/6')))).toBeInstanceOf(
      TooManyRedirectsError,
    );
    expect(seen).toHaveLength(6);
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/', 'address'],
    ['http://127.0.0.1/', 'address'],
    ['http://[::1]/', 'address'],
    ['http://localhost:{port}/', 'host'],
    ['ftp://site.test/file', 'scheme'],
    ['http://user:pass@site.test:{port}/', 'credentials'],
  ])('blocks a redirect to %s (%s)', async (location, reason) => {
    const error = await errorOf(
      fetcher.checkLink(to(location.replace('{port}', String(server.port)))),
    );
    expect(error).toBeInstanceOf(BlockedUrlError);
    expect(error).toMatchObject({ reason });
    expect(seen).toHaveLength(1);
  });

  it('blocks a redirect to a host whose DNS answer is blocked', async () => {
    dns = fakeResolver([LOOPBACK_V4], [LOOPBACK_V6]);
    await fetcher.onModuleDestroy();
    fetcher = new SafeFetcherService(RELAXED_TEST_POLICY, dns.resolver);

    const error = await errorOf(
      fetcher.checkLink(to(urlOf('/page', 'other.test'))),
    );
    expect(error).toBeInstanceOf(BlockedUrlError);
    expect(error).toMatchObject({ reason: 'address' });
    expect(seen).toHaveLength(1);
  });
});

describe('SafeFetcherService.checkLink — the URL policy applies before any request', () => {
  it.each([
    ['http://user:pass@site.test:{port}/', 'credentials'],
    ['http://user@site.test:{port}/', 'credentials'],
    ['http://localhost:{port}/', 'host'],
    ['http://127.0.0.1:{port}/', 'address'],
  ])('blocks %s (%s) without a request', async (template, reason) => {
    const error = await errorOf(
      fetcher.checkLink(template.replace('{port}', String(server.port))),
    );
    expect(error).toBeInstanceOf(BlockedUrlError);
    expect(error).toMatchObject({ reason });
    expect(seen).toHaveLength(0);
  });

  it('blocks a non-default port under the strict policy', async () => {
    const strict = new SafeFetcherService(STRICT_FETCH_POLICY, dns.resolver);
    try {
      const error = await errorOf(strict.checkLink('http://site.test:8080/'));
      expect(error).toMatchObject({ reason: 'port' });
      expect(dns.calls).toEqual([]);
    } finally {
      await strict.onModuleDestroy();
    }
  });

  it('maps a domain that does not exist to DomainNotFoundError', async () => {
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND'), {
      code: 'ENOTFOUND',
    });
    await fetcher.onModuleDestroy();
    fetcher = new SafeFetcherService(
      RELAXED_TEST_POLICY,
      fakeResolver(notFound).resolver,
    );
    expect(await errorOf(fetcher.checkLink(urlOf('/page')))).toBeInstanceOf(
      DomainNotFoundError,
    );
  });
});

describe('SafeFetcherService.checkLink — one deadline', () => {
  it('defaults to and never exceeds 5 seconds', async () => {
    expect(LINK_DEADLINE_MS).toBe(5000);
    await expect(
      fetcher.checkLink(urlOf('/page'), { deadlineMs: 5001 }),
    ).rejects.toThrow(RangeError);
    await expect(
      fetcher.checkLink(urlOf('/page'), { deadlineMs: 0 }),
    ).rejects.toThrow(RangeError);
  });

  it('times out a request that never answers', async () => {
    const started = Date.now();
    const error = await errorOf(
      fetcher.checkLink(urlOf('/hang'), { deadlineMs: 200 }),
    );
    expect(error).toBeInstanceOf(FetchTimeoutError);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('shares the deadline between HEAD and the GET fallback', async () => {
    // HEAD takes 150 ms, the GET never answers: the whole check stops at
    // 300 ms, not 150 + 300.
    const started = Date.now();
    const error = await errorOf(
      fetcher.checkLink(urlOf('/slow-head-then-hang'), { deadlineMs: 300 }),
    );
    expect(error).toBeInstanceOf(FetchTimeoutError);
    expect(Date.now() - started).toBeLessThan(420);
    expect(methods()).toEqual(['HEAD', 'GET']);
  });
});

describe('fetchPage is unchanged by the shared redirect logic', () => {
  it('still sends GET with Accept: text/html and reads the body', async () => {
    const result = await fetcher.fetchPage(urlOf('/page'));
    expect(result.body).toBe('<title>page</title>');
    expect(seen.map((s) => [s.method, s.accept])).toEqual([
      ['GET', 'text/html'],
    ]);
  });

  it('still follows redirects with GET and records the hops', async () => {
    const result = await fetcher.fetchPage(urlOf('/chain/2'));
    expect(result.status).toBe(200);
    expect(result.redirects).toHaveLength(2);
    expect(methods()).toEqual(['GET', 'GET', 'GET']);
  });

  it('never sends HEAD for a 404 page', async () => {
    const result = await fetcher.fetchPage(urlOf('/head/404/get/404'));
    expect(result.status).toBe(404);
    expect(methods()).toEqual(['GET']);
  });
});
