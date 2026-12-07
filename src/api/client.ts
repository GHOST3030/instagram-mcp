import type { AppConfig } from '../config/env.js';
import {
  InstagramApiError,
  RateLimitError,
  TokenExpiredError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export type QueryParamValue = string | number | boolean | undefined;
export type QueryParams = Record<string, QueryParamValue>;

export interface PagingCursors {
  before?: string;
  after?: string;
}

export interface PagingInfo {
  cursors?: PagingCursors;
  next?: string;
  previous?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  paging?: PagingInfo;
}

export interface PaginatedRequestOptions {
  query?: QueryParams;
  limit?: number;
  after?: string;
  before?: string;
}

export interface InstagramApiClientOptions {
  config: AppConfig;
  getAccessToken: () => Promise<string>;
  fetchFn?: typeof fetch;
}

interface MetaErrorObject {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

interface MetaErrorPayload {
  error?: MetaErrorObject;
}

const RATE_LIMIT_META_CODES = new Set<number>([4, 17, 32, 613]);
const TOKEN_EXPIRED_META_CODE = 190;
const BASE_BACKOFF_MS = 500;
const MAX_RETRY_AFTER_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sanitizePagingUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) {
    return undefined;
  }
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete('access_token');
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const numeric = Number(headerValue.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    const deltaSeconds = Math.ceil((dateMs - Date.now()) / 1000);
    return deltaSeconds > 0 ? deltaSeconds : 0;
  }
  return undefined;
}

function extractMetaError(payload: unknown): MetaErrorObject | undefined {
  if (typeof payload !== 'object' || payload === null) {
    return undefined;
  }
  const record = payload as MetaErrorPayload;
  if (typeof record.error === 'object' && record.error !== null) {
    return record.error;
  }
  return undefined;
}

export class InstagramApiClient {
  private readonly config: AppConfig;
  private readonly getAccessToken: () => Promise<string>;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: InstagramApiClientOptions) {
    this.config = options.config;
    this.getAccessToken = options.getAccessToken;
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.config.instagram.graphBaseUrl.replace(/\/+$/, '');
  }

  public async get<T>(path: string, query?: QueryParams): Promise<T> {
    return this.request<T>('GET', path, { query });
  }

  public async post<T>(
    path: string,
    body?: Record<string, unknown>,
    query?: QueryParams,
  ): Promise<T> {
    return this.request<T>('POST', path, { body, query });
  }

  public async delete<T>(path: string, query?: QueryParams): Promise<T> {
    return this.request<T>('DELETE', path, { query });
  }

  public async getPaginated<T>(
    path: string,
    options: PaginatedRequestOptions = {},
  ): Promise<PaginatedResponse<T>> {
    const query: QueryParams = {
      ...(options.query ?? {}),
    };

    if (options.limit !== undefined) {
      query['limit'] = options.limit;
    }
    if (options.after !== undefined && options.after.length > 0) {
      query['after'] = options.after;
    }
    if (options.before !== undefined && options.before.length > 0) {
      query['before'] = options.before;
    }

    const response = await this.get<PaginatedResponse<T>>(path, query);
    const data = Array.isArray(response.data) ? response.data : [];

    if (!response.paging) {
      return { data };
    }

    const sanitizedNext = sanitizePagingUrl(response.paging.next);
    const sanitizedPrevious = sanitizePagingUrl(response.paging.previous);

    return {
      data,
      paging: {
        ...(response.paging.cursors ? { cursors: response.paging.cursors } : {}),
        ...(sanitizedNext ? { next: sanitizedNext } : {}),
        ...(sanitizedPrevious ? { previous: sanitizedPrevious } : {}),
      },
    };
  }

  private buildUrl(path: string, query?: QueryParams): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${normalizedPath}`);

    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || key === 'access_token') {
          continue;
        }
        url.searchParams.set(key, String(value));
      }
    }

    return url.toString();
  }

  private computeBackoffMs(attempt: number, retryAfterSeconds?: number): number {
    if (retryAfterSeconds !== undefined) {
      return retryAfterSeconds * 1000;
    }
    const exponential = BASE_BACKOFF_MS * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * 150);
    return exponential + jitter;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    options: {
      query?: QueryParams;
      body?: Record<string, unknown>;
    } = {},
  ): Promise<T> {
    const token = await this.getAccessToken();
    const url = this.buildUrl(path, options.query);
    const sanitizedPath = path.startsWith('/') ? path : `/${path}`;
    const maxRetries = this.config.instagram.maxRetries;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => {
        controller.abort();
      }, this.config.instagram.timeoutMs);

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        };

        let serializedBody: string | undefined;
        if (options.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          serializedBody = JSON.stringify(options.body);
        }

        const response = await this.fetchFn(url, {
          method,
          headers,
          body: serializedBody,
          signal: controller.signal,
        });

        const rawText = await response.text();
        let parsedBody: unknown = undefined;
        if (rawText.length > 0) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = undefined;
          }
        }

        if (response.ok) {
          return (parsedBody ?? {}) as T;
        }

        const metaError = extractMetaError(parsedBody);
        const errorMessage =
          metaError?.message ??
          `Instagram Graph API request failed with HTTP ${response.status}`;

        if (metaError?.code === TOKEN_EXPIRED_META_CODE) {
          logger.warn(
            {
              method,
              path: sanitizedPath,
              status: response.status,
              metaCode: metaError.code,
              metaSubcode: metaError.error_subcode,
              fbtraceId: metaError.fbtrace_id,
            },
            'Instagram access token expired or invalid',
          );
          throw new TokenExpiredError(errorMessage);
        }

        const isRateLimited =
          response.status === 429 ||
          (metaError?.code !== undefined && RATE_LIMIT_META_CODES.has(metaError.code));

        if (isRateLimited) {
          const retryAfterSeconds = parseRetryAfterSeconds(
            response.headers.get('retry-after'),
          );
          const delayMs = this.computeBackoffMs(attempt, retryAfterSeconds);

          logger.warn(
            {
              method,
              path: sanitizedPath,
              status: response.status,
              attempt,
              retryAfterSeconds,
              metaCode: metaError?.code,
              fbtraceId: metaError?.fbtrace_id,
            },
            'Instagram Graph API rate limit encountered',
          );

          if (attempt < maxRetries && delayMs <= MAX_RETRY_AFTER_MS) {
            await sleep(delayMs);
            continue;
          }

          throw new RateLimitError(errorMessage, retryAfterSeconds, {
            statusCode: response.status,
            metaCode: metaError?.code,
            metaSubcode: metaError?.error_subcode,
            fbtraceId: metaError?.fbtrace_id,
          });
        }

        const isTransientServerError = response.status >= 500 && response.status < 600;
        if (isTransientServerError && attempt < maxRetries) {
          const delayMs = this.computeBackoffMs(attempt);
          logger.warn(
            {
              method,
              path: sanitizedPath,
              status: response.status,
              attempt,
              delayMs,
              fbtraceId: metaError?.fbtrace_id,
            },
            'Transient Instagram Graph API 5xx error; retrying',
          );
          await sleep(delayMs);
          continue;
        }

        logger.error(
          {
            method,
            path: sanitizedPath,
            status: response.status,
            metaCode: metaError?.code,
            metaSubcode: metaError?.error_subcode,
            metaType: metaError?.type,
            fbtraceId: metaError?.fbtrace_id,
          },
          'Instagram Graph API request failed',
        );

        throw new InstagramApiError(errorMessage, response.status, {
          code: metaError?.code,
          subcode: metaError?.error_subcode,
          type: metaError?.type,
          fbtraceId: metaError?.fbtrace_id,
        });
      } catch (error: unknown) {
        if (
          error instanceof TokenExpiredError ||
          error instanceof RateLimitError ||
          error instanceof InstagramApiError
        ) {
          throw error;
        }

        const isAbort =
          error instanceof Error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError');

        if (attempt < maxRetries) {
          const delayMs = this.computeBackoffMs(attempt);
          logger.warn(
            {
              method,
              path: sanitizedPath,
              attempt,
              delayMs,
              isAbort,
            },
            'Instagram Graph API network/timeout error; retrying',
          );
          await sleep(delayMs);
          continue;
        }

        if (isAbort) {
          throw new InstagramApiError(
            `Instagram Graph API request timed out after ${this.config.instagram.timeoutMs}ms`,
            504,
          );
        }

        const message =
          error instanceof Error
            ? `Instagram Graph API network error: ${error.message}`
            : 'Instagram Graph API network error';
        throw new InstagramApiError(message, 503);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    throw new InstagramApiError('Instagram Graph API request failed after retries', 503);
  }
}
