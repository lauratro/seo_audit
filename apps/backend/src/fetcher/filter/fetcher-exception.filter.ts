import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Logger,
} from '@nestjs/common';

import { toApiError } from '../fetch-error-mapping.js';
import { BlockedUrlError, FetcherError } from '../fetcher.errors.js';

/** The part of the HTTP response the filter uses (Express-compatible). */
interface JsonResponse {
  status(code: number): { json(body: unknown): void };
}

/**
 * Turns typed SafeFetcher errors into API error responses at the HTTP
 * boundary (docs/adr/0002-safe-fetcher.md, rule 9). @Catch(FetcherError)
 * means every other exception keeps the NestJS default handling.
 *
 * Logs contain only values from our own code: the HTTP status, the API
 * error code and, for a blocked URL, the policy rule. Error names, messages
 * and causes are never logged: a cause from Node or undici can contain the
 * URL, a resolved IP address or text sent by the target site.
 */
@Catch(FetcherError)
export class FetcherExceptionFilter implements ExceptionFilter<FetcherError> {
  private readonly logger = new Logger(FetcherExceptionFilter.name);

  catch(error: FetcherError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<JsonResponse>();
    const body = toApiError(error);

    if (!body) {
      this.logger.error('FetcherError without an HTTP mapping: responded 500');
      response
        .status(500)
        .json({ statusCode: 500, message: 'Internal server error' });
      return;
    }

    // reason is a fixed union ('scheme' | 'credentials' | ...), safe to log.
    const reason =
      error instanceof BlockedUrlError ? ` (reason: ${error.reason})` : '';
    this.logger.warn(`Fetch failed: ${body.statusCode} ${body.code}${reason}`);
    response.status(body.statusCode).json(body);
  }
}
