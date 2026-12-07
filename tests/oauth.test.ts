import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InstagramOAuthService,
  registerOAuthRoutes,
  stripTrailingInstagramCodeFragment,
  TokenManager,
  TokenStorage,
} from '../src/auth/index.js';
import { INSTAGRAM_LOGIN_SCOPES, loadConfig, type AppConfig } from '../src/config/env.js';
import { ConfigurationError, OAuthStateError, ValidationError } from '../src/utils/errors.js';

function createTestConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INSTAGRAM_APP_ID: 'test-app-id-12345',
    INSTAGRAM_APP_SECRET: 'test-app-secret-67890',
    INSTAGRAM_REDIRECT_URI: 'http://127.0.0.1:8000/auth/instagram/callback',
    INSTAGRAM_OAUTH_SCOPES: INSTAGRAM_LOGIN_SCOPES.join(','),
    INSTAGRAM_API_TIMEOUT_MS: '5000',
    INSTAGRAM_API_MAX_RETRIES: '0',
    ...overrides,
  });
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Instagram OAuth 2.0 (Instagram Login)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ig-mcp-oauth-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('Scope validation & authorization URL generation', () => {
    it('generates an Instagram Login authorization URL with valid instagram_business_* scopes', () => {
      const config = createTestConfig();
      const service = new InstagramOAuthService(config);

      const result = service.createAuthorizationUrl();
      const parsed = new URL(result.url);

      expect(parsed.origin + parsed.pathname).toBe('https://www.instagram.com/oauth/authorize');
      expect(parsed.searchParams.get('client_id')).toBe('test-app-id-12345');
      expect(parsed.searchParams.get('redirect_uri')).toBe(
        'http://127.0.0.1:8000/auth/instagram/callback',
      );
      expect(parsed.searchParams.get('response_type')).toBe('code');
      expect(parsed.searchParams.get('enable_fb_login')).toBe('0');
      expect(parsed.searchParams.get('force_authentication')).toBe('1');
      expect(parsed.searchParams.get('scope')).toBe(INSTAGRAM_LOGIN_SCOPES.join(','));
      expect(parsed.searchParams.get('state')).toBe(result.state);
      expect(result.state.length).toBeGreaterThanOrEqual(40);
      expect(result.scopes).toEqual([...INSTAGRAM_LOGIN_SCOPES]);
    });

    it('rejects mixed Facebook Login scopes in loadConfig (instagram_basic, pages_show_list)', () => {
      expect(() =>
        loadConfig({
          INSTAGRAM_OAUTH_SCOPES: 'instagram_business_basic,instagram_basic',
        }),
      ).toThrow(/Invalid Instagram Login scopes/);

      expect(() =>
        loadConfig({
          INSTAGRAM_OAUTH_SCOPES: 'pages_show_list,instagram_business_basic',
        }),
      ).toThrow(/Invalid Instagram Login scopes/);
    });

    it('rejects invalid scopes passed directly to createAuthorizationUrl', () => {
      const config = createTestConfig();
      const service = new InstagramOAuthService(config);

      expect(() =>
        service.createAuthorizationUrl({
          scopes: ['instagram_basic' as unknown as (typeof INSTAGRAM_LOGIN_SCOPES)[number]],
        }),
      ).toThrow(ValidationError);
    });

    it('throws ConfigurationError when INSTAGRAM_APP_ID is missing', () => {
      const config = createTestConfig({ INSTAGRAM_APP_ID: '' });
      const service = new InstagramOAuthService(config);

      expect(() => service.createAuthorizationUrl()).toThrow(ConfigurationError);
    });
  });

  describe('CSRF state generation, single-use validation, replay & expiry protection', () => {
    it('generates cryptographically unique states and accepts each state exactly once', () => {
      const config = createTestConfig();
      const service = new InstagramOAuthService(config);

      const first = service.createAuthorizationUrl();
      const second = service.createAuthorizationUrl();
      expect(first.state).not.toBe(second.state);

      expect(() => service.validateAndConsumeState(first.state)).not.toThrow();
      // Replay of consumed state must fail
      expect(() => service.validateAndConsumeState(first.state)).toThrow(OAuthStateError);
      // Second state still valid once
      expect(() => service.validateAndConsumeState(second.state)).not.toThrow();
    });

    it('rejects missing, empty, or unknown OAuth state values', () => {
      const config = createTestConfig();
      const service = new InstagramOAuthService(config);
      service.createAuthorizationUrl();

      expect(() => service.validateAndConsumeState('')).toThrow(OAuthStateError);
      expect(() => service.validateAndConsumeState('   ')).toThrow(OAuthStateError);
      expect(() => service.validateAndConsumeState('forged-csrf-state-value')).toThrow(
        OAuthStateError,
      );
    });

    it('rejects expired OAuth state tokens', () => {
      let currentTime = 1_700_000_000_000;
      const config = createTestConfig();
      const service = new InstagramOAuthService(config, {
        stateTtlMs: 60_000,
        nowFn: () => currentTime,
      });

      const { state } = service.createAuthorizationUrl();
      currentTime += 61_000;

      expect(() => service.validateAndConsumeState(state)).toThrow(OAuthStateError);
    });
  });

  describe('Authorization code exchange & long-lived token upgrade (mocked fetch)', () => {
    it('strips Instagram trailing #_ fragment from authorization codes', () => {
      expect(stripTrailingInstagramCodeFragment('AQD123456#_')).toBe('AQD123456');
      expect(stripTrailingInstagramCodeFragment('  AQD123456#_  ')).toBe('AQD123456');
      expect(stripTrailingInstagramCodeFragment('AQD123456')).toBe('AQD123456');
    });

    it('exchanges code (stripping #_) for short-lived token and upgrades to 60-day long-lived token', async () => {
      const fixedNow = Date.parse('2026-01-15T12:00:00.000Z');
      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'IG_SHORT_LIVED_TOKEN_XYZ',
            user_id: '17841400001234567',
            permissions: 'instagram_business_basic,instagram_business_content_publish',
          }),
        )
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'IG_LONG_LIVED_TOKEN_ABC123456789',
            token_type: 'bearer',
            expires_in: 5184000,
          }),
        );

      const config = createTestConfig();
      const service = new InstagramOAuthService(config, {
        fetchFn: mockFetch,
        nowFn: () => fixedNow,
      });

      const { state } = service.createAuthorizationUrl();
      const stored = await service.completeAuthorization({
        code: 'AUTH_CODE_999#_',
        state,
      });

      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Verify first call: POST form-urlencoded to api.instagram.com/oauth/access_token without #_
      const [firstUrl, firstInit] = mockFetch.mock.calls[0]!;
      expect(firstUrl).toBe('https://api.instagram.com/oauth/access_token');
      expect(firstInit?.method).toBe('POST');
      const formParams = new URLSearchParams(String(firstInit?.body ?? ''));
      expect(formParams.get('code')).toBe('AUTH_CODE_999');
      expect(formParams.get('grant_type')).toBe('authorization_code');
      expect(formParams.get('client_id')).toBe('test-app-id-12345');
      expect(formParams.get('client_secret')).toBe('test-app-secret-67890');

      // Verify second call: GET graph.instagram.com/access_token?grant_type=ig_exchange_token
      const [secondUrl, secondInit] = mockFetch.mock.calls[1]!;
      const parsedSecond = new URL(String(secondUrl));
      expect(secondInit?.method).toBe('GET');
      expect(parsedSecond.origin + parsedSecond.pathname).toBe(
        'https://graph.instagram.com/access_token',
      );
      expect(parsedSecond.searchParams.get('grant_type')).toBe('ig_exchange_token');
      expect(parsedSecond.searchParams.get('access_token')).toBe('IG_SHORT_LIVED_TOKEN_XYZ');

      expect(stored.accessToken).toBe('IG_LONG_LIVED_TOKEN_ABC123456789');
      expect(stored.userId).toBe('17841400001234567');
      expect(stored.isLongLived).toBe(true);
      expect(stored.permissions).toEqual([
        'instagram_business_basic',
        'instagram_business_content_publish',
      ]);
      expect(stored.issuedAt).toBe('2026-01-15T12:00:00.000Z');
      expect(Date.parse(stored.expiresAt)).toBe(fixedNow + 5184000 * 1000);
    });
  });

  describe('Fastify OAuth routes (/auth/instagram/*)', () => {
    it('supports /start, /callback (success, provider error, invalid state), /status, and /disconnect', async () => {
      const tokenPath = path.join(tempDir, 'tokens.enc.json');
      const config = createTestConfig({
        TOKEN_STORAGE_PATH: tokenPath,
        TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
        MCP_HTTP_AUTH_TOKEN: 'super-secret-http-token',
      });

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'IG_SHORT_TOKEN',
            user_id: '17841400009999999',
            permissions: ['instagram_business_basic'],
          }),
        )
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'IG_LONG_TOKEN_SUPER_SECRET_VALUE',
            token_type: 'bearer',
            expires_in: 5184000,
          }),
        );

      const storage = new TokenStorage({
        filePath: config.tokenStorage.filePath,
        encryptionKey: config.tokenStorage.encryptionKey,
      });
      const oauthService = new InstagramOAuthService(config, { fetchFn: mockFetch });
      const tokenManager = new TokenManager(storage, oauthService, config);

      const app = Fastify({ logger: false });
      registerOAuthRoutes(app, { oauthService, tokenManager, config });

      // 1. /auth/instagram/start returns authorizationUrl JSON
      const startRes = await app.inject({ method: 'GET', url: '/auth/instagram/start' });
      expect(startRes.statusCode).toBe(200);
      expect(startRes.headers['cache-control']).toBe('no-store');
      const startBody = startRes.json<{ authorizationUrl: string; scopes: string[] }>();
      const state = new URL(startBody.authorizationUrl).searchParams.get('state');
      expect(state).toBeTruthy();

      // 2. /auth/instagram/callback with Meta error returns 400 HTML
      const errRes = await app.inject({
        method: 'GET',
        url: '/auth/instagram/callback?error=access_denied&error_description=User+denied',
      });
      expect(errRes.statusCode).toBe(400);
      expect(errRes.headers['content-type']).toContain('text/html');
      expect(errRes.body).toContain('Instagram Authorization Declined');

      // 3. /auth/instagram/callback with invalid state returns 400 HTML
      const badStateRes = await app.inject({
        method: 'GET',
        url: '/auth/instagram/callback?code=FAKECODE&state=INVALID_STATE',
      });
      expect(badStateRes.statusCode).toBe(400);
      expect(badStateRes.body).toContain('Instagram Authorization Failed');

      // 4. /auth/instagram/callback with valid state & code succeeds and saves encrypted token
      const okRes = await app.inject({
        method: 'GET',
        url: `/auth/instagram/callback?code=VALID_CODE%23_&state=${encodeURIComponent(state!)}`,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.body).toContain('Instagram Account Connected');
      expect(okRes.body).not.toContain('IG_LONG_TOKEN_SUPER_SECRET_VALUE');

      // 5. /auth/instagram/status shows authenticated=true and never exposes raw token
      const statusRes = await app.inject({ method: 'GET', url: '/auth/instagram/status' });
      expect(statusRes.statusCode).toBe(200);
      const statusBody = statusRes.json<{
        authenticated: boolean;
        userId: string;
        tokenPreview: string;
      }>();
      expect(statusBody.authenticated).toBe(true);
      expect(statusBody.userId).toBe('17841400009999999');
      expect(statusRes.body).not.toContain('IG_LONG_TOKEN_SUPER_SECRET_VALUE');

      // 6. /auth/instagram/disconnect requires Bearer token when MCP_HTTP_AUTH_TOKEN is set
      const unauthDisconnect = await app.inject({
        method: 'POST',
        url: '/auth/instagram/disconnect',
      });
      expect(unauthDisconnect.statusCode).toBe(401);

      const authDisconnect = await app.inject({
        method: 'POST',
        url: '/auth/instagram/disconnect',
        headers: { Authorization: 'Bearer super-secret-http-token' },
      });
      expect(authDisconnect.statusCode).toBe(200);
      expect(authDisconnect.json<{ disconnected: boolean }>().disconnected).toBe(true);

      // 7. /auth/instagram/status after disconnect shows authenticated=false
      const statusAfter = await app.inject({ method: 'GET', url: '/auth/instagram/status' });
      expect(statusAfter.json<{ authenticated: boolean }>().authenticated).toBe(false);

      await app.close();
    });
  });
});
