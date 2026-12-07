import type { AppConfig } from '../config/env.js';
import { AuthenticationError, TokenExpiredError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { redactTokenPreview } from '../utils/security.js';
import type { InstagramOAuthService } from './oauth.js';
import type { StoredInstagramToken, TokenStorage } from './token-storage.js';

export const MIN_REFRESH_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours (Meta requirement)
export const REFRESH_WINDOW_BEFORE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface TokenStatus {
  authenticated: boolean;
  userId?: string;
  username?: string;
  permissions: string[];
  isLongLived: boolean;
  issuedAt?: string;
  expiresAt?: string;
  expiresInSeconds?: number;
  isExpired: boolean;
  needsRefresh: boolean;
  canRefreshNow: boolean;
  tokenPreview?: string;
  redirectUri: string;
  appConfigured: boolean;
}

export interface TokenManagerOptions {
  nowFn?: () => number;
}

/**
 * Coordinates encrypted token persistence and Instagram OAuth lifecycle management,
 * including automatic refresh within 7 days of expiry while enforcing Meta's
 * 24-hour minimum token age rule.
 */
export class TokenManager {
  private readonly storage: TokenStorage;
  private readonly oauthService: InstagramOAuthService;
  private readonly config: AppConfig;
  private readonly nowFn: () => number;
  private refreshInFlight: Promise<StoredInstagramToken> | null = null;

  constructor(
    storage: TokenStorage,
    oauthService: InstagramOAuthService,
    config: AppConfig,
    options: TokenManagerOptions = {},
  ) {
    this.storage = storage;
    this.oauthService = oauthService;
    this.config = config;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  /**
   * Returns safe, non-secret metadata about the current Instagram authentication state.
   * Never returns the raw access token.
   */
  public async getStatus(): Promise<TokenStatus> {
    const appConfigured =
      this.config.instagram.appId.trim().length > 0 &&
      this.config.instagram.appSecret.trim().length > 0;

    const token = await this.storage.load();
    if (!token) {
      return {
        authenticated: false,
        permissions: [],
        isLongLived: false,
        isExpired: false,
        needsRefresh: false,
        canRefreshNow: false,
        redirectUri: this.config.instagram.redirectUri,
        appConfigured,
      };
    }

    const now = this.nowFn();
    const { remainingMs, isExpired, canRefreshNow, needsRefresh } =
      this.evaluateTokenLifecycle(token, now);

    return {
      authenticated: !isExpired,
      userId: token.userId,
      ...(token.username ? { username: token.username } : {}),
      permissions: [...token.permissions],
      isLongLived: token.isLongLived,
      issuedAt: token.issuedAt,
      expiresAt: token.expiresAt,
      expiresInSeconds: Math.max(0, Math.floor(remainingMs / 1000)),
      isExpired,
      needsRefresh,
      canRefreshNow,
      tokenPreview: redactTokenPreview(token.accessToken),
      redirectUri: this.config.instagram.redirectUri,
      appConfigured,
    };
  }

  /**
   * Loads the current valid access token, automatically refreshing it if it is
   * at least 24 hours old and within 7 days of expiration.
   */
  public async getValidAccessToken(): Promise<string> {
    const token = await this.storage.load();
    if (!token) {
      throw new AuthenticationError(
        'Not authenticated with Instagram. Complete the OAuth authorization flow first.',
      );
    }

    const now = this.nowFn();
    const { isExpired, canRefreshNow, needsRefresh } = this.evaluateTokenLifecycle(token, now);

    if (isExpired) {
      throw new TokenExpiredError();
    }

    if (needsRefresh && canRefreshNow) {
      try {
        const refreshed = await this.performRefreshDeduplicated(token);
        return refreshed.accessToken;
      } catch (error) {
        logger.warn(
          { err: error, userId: token.userId },
          'Automatic Instagram token refresh failed; continuing with still-valid token',
        );
      }
    }

    return token.accessToken;
  }

  /**
   * Explicitly refreshes the stored long-lived token if eligible (>= 24 hours old and not expired).
   * Throws a clear error if the token is missing, expired, or younger than 24 hours.
   */
  public async refreshNow(): Promise<StoredInstagramToken> {
    const token = await this.storage.load();
    if (!token) {
      throw new AuthenticationError(
        'Not authenticated with Instagram. Complete the OAuth authorization flow first.',
      );
    }

    const now = this.nowFn();
    const { isExpired, ageMs } = this.evaluateTokenLifecycle(token, now);

    if (isExpired) {
      throw new TokenExpiredError(
        'Instagram access token has expired and cannot be refreshed. Please re-authenticate via OAuth.',
      );
    }

    if (!token.isLongLived) {
      throw new AuthenticationError(
        'Only long-lived Instagram tokens can be refreshed. Please re-authenticate via OAuth.',
      );
    }

    if (ageMs < MIN_REFRESH_AGE_MS) {
      const remainingMinutes = Math.ceil((MIN_REFRESH_AGE_MS - ageMs) / (60 * 1000));
      const hours = Math.floor(remainingMinutes / 60);
      const minutes = remainingMinutes % 60;
      throw new AuthenticationError(
        `Instagram requires long-lived tokens to be at least 24 hours old before refreshing. ` +
          `Try again in approximately ${hours}h ${minutes}m.`,
      );
    }

    return this.performRefreshDeduplicated(token);
  }

  public async saveToken(token: StoredInstagramToken): Promise<void> {
    await this.storage.save(token);
  }

  public async disconnect(): Promise<void> {
    await this.storage.clear();
  }

  public async getUserId(): Promise<string> {
    const token = await this.storage.load();
    if (!token) {
      throw new AuthenticationError(
        'Not authenticated with Instagram. Complete the OAuth authorization flow first.',
      );
    }
    return token.userId;
  }

  private evaluateTokenLifecycle(
    token: StoredInstagramToken,
    now: number,
  ): {
    remainingMs: number;
    isExpired: boolean;
    ageMs: number;
    canRefreshNow: boolean;
    needsRefresh: boolean;
  } {
    const expiresAtMs = Date.parse(token.expiresAt);
    const remainingMs = Number.isFinite(expiresAtMs) ? expiresAtMs - now : 0;
    const isExpired = remainingMs <= 0;

    const baselineIso = token.lastRefreshedAt ?? token.issuedAt;
    const baselineMs = Date.parse(baselineIso);
    const ageMs = Number.isFinite(baselineMs) ? Math.max(0, now - baselineMs) : 0;

    const canRefreshNow = !isExpired && token.isLongLived && ageMs >= MIN_REFRESH_AGE_MS;
    const needsRefresh = !isExpired && remainingMs <= REFRESH_WINDOW_BEFORE_EXPIRY_MS;

    return { remainingMs, isExpired, ageMs, canRefreshNow, needsRefresh };
  }

  private async performRefreshDeduplicated(
    currentToken: StoredInstagramToken,
  ): Promise<StoredInstagramToken> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const refreshPromise = (async (): Promise<StoredInstagramToken> => {
      const refreshed = await this.oauthService.refreshLongLivedToken(currentToken.accessToken);
      const now = this.nowFn();
      const updatedToken: StoredInstagramToken = {
        ...currentToken,
        accessToken: refreshed.accessToken,
        tokenType: refreshed.tokenType,
        expiresAt: new Date(now + refreshed.expiresIn * 1000).toISOString(),
        lastRefreshedAt: new Date(now).toISOString(),
        isLongLived: true,
      };

      await this.storage.save(updatedToken);
      logger.info(
        { userId: updatedToken.userId, expiresAt: updatedToken.expiresAt },
        'Persisted refreshed long-lived Instagram token',
      );
      return updatedToken;
    })();

    this.refreshInFlight = refreshPromise;
    try {
      return await refreshPromise;
    } finally {
      this.refreshInFlight = null;
    }
  }
}
