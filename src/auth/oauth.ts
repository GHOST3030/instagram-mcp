import crypto from 'node:crypto';
import {
  INSTAGRAM_LOGIN_SCOPES,
  type AppConfig,
  type InstagramLoginScope,
} from '../config/env.js';
import {
  AuthenticationError,
  ConfigurationError,
  InstagramApiError,
  OAuthStateError,
  ValidationError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { timingSafeCompare } from '../utils/security.js';
import type { StoredInstagramToken } from './token-storage.js';

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const LONG_LIVED_EXCHANGE_URL = 'https://graph.instagram.com/access_token';
const LONG_LIVED_REFRESH_URL = 'https://graph.instagram.com/refresh_access_token';
const ALLOWED_SCOPE_SET = new Set<string>(INSTAGRAM_LOGIN_SCOPES);

interface PendingStateRecord {
  createdAt: number;
  expiresAt: number;
}

export interface AuthorizationUrlResult {
  url: string;
  state: string;
  expiresAt: string;
  redirectUri: string;
  scopes: string[];
}

export interface ShortLivedTokenResult {
  accessToken: string;
  userId: string;
  permissions: string[];
}

export interface LongLivedTokenResult {
  accessToken: string;
  tokenType: 'bearer';
  expiresIn: number;
}

export interface InstagramOAuthServiceOptions {
  fetchFn?: typeof fetch;
  stateTtlMs?: number;
  nowFn?: () => number;
}

interface MetaOAuthErrorPayload {
  error_type?: string;
  code?: number;
  error_message?: string;
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

/**
 * Implements the coherent "Instagram API with Instagram Login" OAuth 2.0 flow.
 *
 * Endpoints:
 * - Authorize:       https://www.instagram.com/oauth/authorize
 * - Short-lived:     POST https://api.instagram.com/oauth/access_token (form-urlencoded)
 * - Long-lived:      GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token
 * - Refresh token:   GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token
 */
export class InstagramOAuthService {
  private readonly config: AppConfig;
  private readonly fetchFn: typeof fetch;
  private readonly stateTtlMs: number;
  private readonly nowFn: () => number;
  private readonly pendingStates = new Map<string, PendingStateRecord>();

  constructor(config: AppConfig, options: InstagramOAuthServiceOptions = {}) {
    this.config = config;
    this.fetchFn = options.fetchFn ?? fetch;
    this.stateTtlMs = options.stateTtlMs ?? DEFAULT_STATE_TTL_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  /**
   * Builds the Instagram Login authorization URL with a cryptographically secure,
   * single-use CSRF state parameter.
   */
  public createAuthorizationUrl(options?: {
    scopes?: InstagramLoginScope[];
  }): AuthorizationUrlResult {
    const appId = this.config.instagram.appId.trim();
    if (appId.length === 0) {
      throw new ConfigurationError(
        'INSTAGRAM_APP_ID is not configured. Set INSTAGRAM_APP_ID in your environment before starting OAuth.',
      );
    }

    const scopes = this.resolveValidatedScopes(options?.scopes);
    const now = this.nowFn();
    this.pruneExpiredStates(now);

    if (this.pendingStates.size >= MAX_PENDING_STATES) {
      // Evict the oldest pending state to prevent unbounded memory growth
      const oldestKey = this.pendingStates.keys().next().value;
      if (oldestKey !== undefined) {
        this.pendingStates.delete(oldestKey);
      }
    }

    const state = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now + this.stateTtlMs;
    this.pendingStates.set(state, { createdAt: now, expiresAt });

    const authorizeUrl = new URL(this.config.instagram.oauthAuthorizeUrl);
    authorizeUrl.searchParams.set('client_id', appId);
    authorizeUrl.searchParams.set('redirect_uri', this.config.instagram.redirectUri);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('scope', scopes.join(','));
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('enable_fb_login', '0');
    authorizeUrl.searchParams.set('force_authentication', '1');

    logger.info(
      { redirectUri: this.config.instagram.redirectUri, scopeCount: scopes.length },
      'Generated Instagram OAuth authorization URL',
    );

    return {
      url: authorizeUrl.toString(),
      state,
      expiresAt: new Date(expiresAt).toISOString(),
      redirectUri: this.config.instagram.redirectUri,
      scopes: [...scopes],
    };
  }

  /**
   * Validates and consumes an OAuth CSRF state parameter using constant-time comparison.
   * State validation can never be disabled.
   */
  public validateAndConsumeState(state: string): void {
    const now = this.nowFn();
    this.pruneExpiredStates(now);

    if (typeof state !== 'string' || state.trim().length === 0) {
      throw new OAuthStateError('Missing OAuth state parameter.');
    }

    let matchedKey: string | undefined;
    for (const storedState of this.pendingStates.keys()) {
      if (timingSafeCompare(storedState, state)) {
        matchedKey = storedState;
      }
    }

    if (matchedKey === undefined) {
      throw new OAuthStateError(
        'Invalid, expired, or already-used OAuth state parameter. Please restart authorization.',
      );
    }

    const record = this.pendingStates.get(matchedKey);
    // Always consume state immediately (single-use)
    this.pendingStates.delete(matchedKey);

    if (!record || record.expiresAt <= now) {
      throw new OAuthStateError(
        'OAuth state parameter has expired. Please restart authorization.',
      );
    }
  }

  /**
   * Exchanges an authorization code for a short-lived Instagram User access token (~1 hour).
   * Automatically strips Instagram's trailing `#_` fragment if present.
   */
  public async exchangeCodeForShortLivedToken(code: string): Promise<ShortLivedTokenResult> {
    const appId = this.config.instagram.appId.trim();
    const appSecret = this.config.instagram.appSecret.trim();

    if (appId.length === 0 || appSecret.length === 0) {
      throw new ConfigurationError(
        'INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET must be configured to exchange OAuth codes.',
      );
    }

    const cleanedCode = stripTrailingInstagramCodeFragment(code);
    if (cleanedCode.length === 0) {
      throw new ValidationError('Authorization code is empty or invalid.');
    }

    const body = new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      grant_type: 'authorization_code',
      redirect_uri: this.config.instagram.redirectUri,
      code: cleanedCode,
    });

    const data = await this.requestJson(this.config.instagram.oauthTokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    const payload = extractShortLivedPayload(data);
    if (!payload) {
      throw new AuthenticationError(
        'Instagram token exchange response did not include access_token and user_id.',
      );
    }

    const permissions =
      payload.permissions.length > 0 ? payload.permissions : [...this.config.instagram.scopes];

    logger.info(
      { userId: payload.userId, permissionCount: permissions.length },
      'Exchanged authorization code for short-lived Instagram token',
    );

    return {
      accessToken: payload.accessToken,
      userId: payload.userId,
      permissions,
    };
  }

  /**
   * Exchanges a short-lived Instagram User token for a long-lived token (valid ~60 days).
   */
  public async exchangeForLongLivedToken(shortLivedToken: string): Promise<LongLivedTokenResult> {
    const appSecret = this.config.instagram.appSecret.trim();
    if (appSecret.length === 0) {
      throw new ConfigurationError(
        'INSTAGRAM_APP_SECRET must be configured to exchange for a long-lived token.',
      );
    }

    if (shortLivedToken.trim().length === 0) {
      throw new ValidationError('Short-lived access token must not be empty.');
    }

    const url = new URL(LONG_LIVED_EXCHANGE_URL);
    url.searchParams.set('grant_type', 'ig_exchange_token');
    url.searchParams.set('client_secret', appSecret);
    url.searchParams.set('access_token', shortLivedToken);

    const data = await this.requestJson(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    const result = parseLongLivedTokenResponse(data);
    logger.info({ expiresIn: result.expiresIn }, 'Upgraded to long-lived Instagram token');
    return result;
  }

  /**
   * Refreshes an existing, non-expired long-lived Instagram token (must be >= 24 hours old).
   */
  public async refreshLongLivedToken(currentToken: string): Promise<LongLivedTokenResult> {
    if (currentToken.trim().length === 0) {
      throw new ValidationError('Current access token must not be empty.');
    }

    const url = new URL(LONG_LIVED_REFRESH_URL);
    url.searchParams.set('grant_type', 'ig_refresh_token');
    url.searchParams.set('access_token', currentToken);

    const data = await this.requestJson(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    const result = parseLongLivedTokenResponse(data);
    logger.info({ expiresIn: result.expiresIn }, 'Refreshed long-lived Instagram token');
    return result;
  }

  /**
   * Completes the full OAuth callback flow:
   * 1. Validates and consumes CSRF state (constant-time, single-use)
   * 2. Exchanges authorization code for short-lived token
   * 3. Upgrades short-lived token to 60-day long-lived token
   */
  public async completeAuthorization(params: {
    code: string;
    state: string;
  }): Promise<StoredInstagramToken> {
    this.validateAndConsumeState(params.state);
    const shortLived = await this.exchangeCodeForShortLivedToken(params.code);
    const longLived = await this.exchangeForLongLivedToken(shortLived.accessToken);

    const now = this.nowFn();
    const issuedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + longLived.expiresIn * 1000).toISOString();

    return {
      accessToken: longLived.accessToken,
      tokenType: longLived.tokenType,
      userId: shortLived.userId,
      permissions: shortLived.permissions,
      issuedAt,
      expiresAt,
      isLongLived: true,
    };
  }

  private resolveValidatedScopes(requested?: InstagramLoginScope[]): InstagramLoginScope[] {
    const scopes =
      requested && requested.length > 0 ? requested : this.config.instagram.scopes;
    const invalid = scopes.filter((scope) => !ALLOWED_SCOPE_SET.has(scope));
    if (invalid.length > 0) {
      throw new ValidationError(
        `Invalid Instagram Login scopes: ${invalid.join(', ')}. Only instagram_business_* scopes are allowed.`,
      );
    }
    return scopes;
  }

  private pruneExpiredStates(now: number): void {
    for (const [key, record] of this.pendingStates.entries()) {
      if (record.expiresAt <= now) {
        this.pendingStates.delete(key);
      }
    }
  }

  private async requestJson(
    url: string,
    init: RequestInit,
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.instagram.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new InstagramApiError(
          `Instagram OAuth request timed out after ${this.config.instagram.timeoutMs}ms.`,
          504,
        );
      }
      throw new InstagramApiError(
        'Network error while communicating with Instagram OAuth endpoint.',
        502,
      );
    } finally {
      clearTimeout(timeout);
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch {
      rawText = '';
    }

    let parsed: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        if (!response.ok) {
          throw new InstagramApiError(
            `Instagram OAuth endpoint returned HTTP ${response.status}.`,
            response.status,
          );
        }
        throw new InstagramApiError(
          'Instagram OAuth endpoint returned a non-JSON response.',
          502,
        );
      }
    }

    if (!response.ok) {
      throw buildMetaOAuthError(response.status, parsed);
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new InstagramApiError('Unexpected Instagram OAuth JSON response shape.', 502);
    }

    return parsed as Record<string, unknown>;
  }
}

export function stripTrailingInstagramCodeFragment(code: string): string {
  return code.trim().replace(/#_$/, '');
}

function extractShortLivedPayload(
  data: Record<string, unknown>,
): { accessToken: string; userId: string; permissions: string[] } | null {
  // Instagram API with Instagram Login can return either top-level fields
  // or a `{ data: [{ access_token, user_id, permissions }] }` envelope.
  let candidate: Record<string, unknown> = data;
  if (Array.isArray(data['data']) && data['data'].length > 0) {
    const first = data['data'][0];
    if (typeof first === 'object' && first !== null && !Array.isArray(first)) {
      candidate = first as Record<string, unknown>;
    }
  }

  const accessToken = candidate['access_token'];
  const rawUserId = candidate['user_id'];

  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    return null;
  }
  if (
    (typeof rawUserId !== 'string' && typeof rawUserId !== 'number') ||
    String(rawUserId).trim().length === 0
  ) {
    return null;
  }

  const permissions = parsePermissionsField(candidate['permissions']);

  return {
    accessToken: accessToken.trim(),
    userId: String(rawUserId).trim(),
    permissions,
  };
}

function parsePermissionsField(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function parseLongLivedTokenResponse(data: Record<string, unknown>): LongLivedTokenResult {
  const accessToken = data['access_token'];
  const expiresIn = data['expires_in'];

  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new AuthenticationError(
      'Instagram long-lived token response did not include access_token.',
    );
  }

  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new AuthenticationError(
      'Instagram long-lived token response did not include a valid positive expires_in value.',
    );
  }

  return {
    accessToken: accessToken.trim(),
    tokenType: 'bearer',
    expiresIn,
  };
}

function buildMetaOAuthError(statusCode: number, payload: unknown): InstagramApiError {
  const meta = (typeof payload === 'object' && payload !== null
    ? payload
    : {}) as MetaOAuthErrorPayload;

  if (meta.error) {
    return new InstagramApiError(
      meta.error.message ?? `Instagram OAuth error (HTTP ${statusCode})`,
      statusCode,
      {
        code: meta.error.code,
        subcode: meta.error.error_subcode,
        type: meta.error.type,
        fbtraceId: meta.error.fbtrace_id,
      },
    );
  }

  return new InstagramApiError(
    meta.error_message ?? `Instagram OAuth error (HTTP ${statusCode})`,
    statusCode,
    {
      code: meta.code,
      type: meta.error_type,
    },
  );
}
