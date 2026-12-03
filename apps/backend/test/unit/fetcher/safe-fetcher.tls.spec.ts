import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { UpstreamUnreachableError } from '../../../src/fetcher/fetcher.errors.js';
import {
  SafeFetcherService,
  toFetcherError,
} from '../../../src/fetcher/service/safe-fetcher.service.js';
import {
  fakeResolver,
  LOOPBACK_V4,
  RELAXED_TEST_POLICY,
  startTestServer,
  type TestServer,
} from '../../support/fetcher-test-kit.js';

// TLS failures are "the website could not be reached" (502), never a
// generic 500 (docs/adr/0002-safe-fetcher.md, rule 9). Certificate
// verification stays on: no test trusts a CA (see test/fixtures/tls/).

const FIXTURES = new URL('../../fixtures/tls/', import.meta.url);

let fetcher: SafeFetcherService | undefined;
let httpsServer: Server | undefined;
let httpServer: TestServer | undefined;
/** Requests that reached the HTTPS handler (must stay 0). */
let handled: number;

function startHttpsServer(fixture: string): Promise<number> {
  const server = createServer(
    {
      key: readFileSync(new URL(`${fixture}.key`, FIXTURES)),
      cert: readFileSync(new URL(`${fixture}.crt`, FIXTURES)),
    },
    (_request, response) => {
      handled += 1;
      response.end('<title>should not be reached</title>');
    },
  );
  // The client aborts the handshake; that is the expected outcome.
  server.on('tlsClientError', () => {});
  httpsServer = server;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected an error, but none was thrown');
}

function causeCode(error: unknown): unknown {
  return error instanceof Error && error.cause instanceof Error
    ? (error.cause as Error & { code?: unknown }).code
    : undefined;
}

afterEach(async () => {
  await fetcher?.onModuleDestroy();
  fetcher = undefined;
  const server = httpsServer;
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await httpServer?.close();
  httpsServer = undefined;
  httpServer = undefined;
});

describe('SafeFetcherService — invalid certificates', () => {
  it.each([
    ['self-signed', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
    ['untrusted-ca', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
  ])(
    'rejects a %s certificate as UpstreamUnreachableError (%s)',
    async (fixture, code) => {
      handled = 0;
      fetcher = new SafeFetcherService(
        RELAXED_TEST_POLICY,
        fakeResolver([LOOPBACK_V4]).resolver,
      );
      const port = await startHttpsServer(fixture);

      const error = await errorOf(
        fetcher.fetchPage(`https://site.test:${port}/`),
      );

      expect(error).toBeInstanceOf(UpstreamUnreachableError);
      expect(causeCode(error)).toBe(code);
      expect(handled).toBe(0);
    },
  );
});

describe('SafeFetcherService — TLS protocol errors', () => {
  it('maps an HTTPS request to a plain HTTP server to UpstreamUnreachableError', async () => {
    fetcher = new SafeFetcherService(
      RELAXED_TEST_POLICY,
      fakeResolver([LOOPBACK_V4]).resolver,
    );
    httpServer = await startTestServer();

    const error = await errorOf(
      fetcher.fetchPage(`https://site.test:${httpServer.port}/`),
    );

    expect(error).toBeInstanceOf(UpstreamUnreachableError);
    expect(causeCode(error)).toBe('ERR_SSL_WRONG_VERSION_NUMBER');
  });
});

describe('toFetcherError — TLS error codes', () => {
  // Codes measured with undici against local servers (Node 24), plus
  // documented verification codes that need a trusted chain to appear.
  it.each([
    ['CERT_HAS_EXPIRED'],
    ['CERT_NOT_YET_VALID'],
    ['ERR_TLS_CERT_ALTNAME_INVALID'],
    ['SELF_SIGNED_CERT_IN_CHAIN'],
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY'],
    ['CERT_REVOKED'],
    ['ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION'],
    ['ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE'],
  ])('maps %s to UpstreamUnreachableError', (code) => {
    const original = Object.assign(new Error('tls'), { code });
    const mapped = toFetcherError(original);
    expect(mapped).toBeInstanceOf(UpstreamUnreachableError);
    expect((mapped as Error).cause).toBe(original);
  });

  it.each([
    // Node's own TLS configuration errors are programming errors.
    ['ERR_TLS_INVALID_PROTOCOL_VERSION'],
    ['ERR_TLS_INVALID_CONTEXT'],
    ['ERR_SSLX'],
  ])('leaves %s unchanged', (code) => {
    const original = Object.assign(new Error('other'), { code });
    expect(toFetcherError(original)).toBe(original);
  });
});
