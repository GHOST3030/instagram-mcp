import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InstagramOAuthService,
  MIN_REFRESH_AGE_MS,
  REFRESH_WINDOW_BEFORE_EXPIRY_MS,
  TokenManager,
  TokenStorage,
  type StoredInstagramToken,
} from '../src/auth/index.js';
import { loadConfig } from '../src/config/env.js';
import {
  AuthenticationError,
  ConfigurationError,
  SecurityError,
  TokenExpiredError,
} from '../src/utils/errors.js';

const TEST_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function createSampleToken(overrides: Partial<StoredInstagramToken> = {}): StoredInstagramToken {
  return {
    accessToken: 'IGQWRP_SUPER_SECRET_TOKEN_9876543210_PLAINTEXT',
    tokenType: 'bearer',
    userId: '17841400001112223',
    username: 'test_creator',
    permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-03-02T00:00:00.000Z',
    isLongLived: true,
    ...overrides,
  };
}

describe('TokenStorage (AES-256-GCM encrypted at rest)', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ig-mcp-token-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('encrypts tokens with AES-256-GCM so disk file never contains plaintext access token', async () => {
    const tokenPath = path.join(tempDir, 'nested', 'tokens.enc.json');
    const storage = new TokenStorage({
      filePath: tokenPath,
      encryptionKey: TEST_HEX_KEY,
    });

    const sample = createSampleToken();
    await storage.save(sample);

    expect(await storage.exists()).toBe(true);

    const rawDiskContent = await fs.readFile(tokenPath, 'utf8');
    expect(rawDiskContent).not.toContain(sample.accessToken);
    expect(rawDiskContent).not.toContain('SUPER_SECRET_TOKEN');
    expect(rawDiskContent).not.toContain(sample.userId);

    const envelope = JSON.parse(rawDiskContent) as {
      version: number;
      algorithm: string;
      iv: string;
      authTag: string;
      ciphertext: string;
    };
    expect(envelope.version).toBe(1);
    expect(envelope.algorithm).toBe('aes-256-gcm');
    expect(envelope.iv.length).toBeGreaterThan(0);
    expect(envelope.authTag.length).toBeGreaterThan(0);
    expect(envelope.ciphertext.length).toBeGreaterThan(0);

    // Verify 0600 file permissions on POSIX filesystems
    const stat = await fs.stat(tokenPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const loaded = await storage.load();
    expect(loaded).toEqual(sample);

    await storage.clear();
    expect(await storage.exists()).toBe(false);
    expect(await storage.load()).toBeNull();
  });

  it('auto-generates a 0600 sibling .key file when TOKEN_ENCRYPTION_KEY is omitted', async () => {
    const tokenPath = path.join(tempDir, 'tokens.enc.json');
    const keyPath = `${tokenPath}.key`;

    const storage = new TokenStorage({ filePath: tokenPath });
    const sample = createSampleToken();
    await storage.save(sample);

    const keyStat = await fs.stat(keyPath);
    expect(keyStat.mode & 0o777).toBe(0o600);

    const keyHex = (await fs.readFile(keyPath, 'utf8')).trim();
    expect(keyHex).toMatch(/^[0-9a-f]{64}$/);

    const rawDiskContent = await fs.readFile(tokenPath, 'utf8');
    expect(rawDiskContent).not.toContain(sample.accessToken);

    const loaded = await storage.load();
    expect(loaded).toEqual(sample);
  });

  it('detects tampered ciphertext and wrong encryption key with SecurityError', async () => {
    const tokenPath = path.join(tempDir, 'tokens.enc.json');
    const storageA = new TokenStorage({ filePath: tokenPath, encryptionKey: TEST_HEX_KEY });
    await storageA.save(createSampleToken());

    // Wrong key
    const storageWrongKey = new TokenStorage({
      filePath: tokenPath,
      encryptionKey: 'f'.repeat(64),
    });
    await expect(storageWrongKey.load()).rejects.toThrow(SecurityError);

    // Tampered ciphertext
    const parsed = JSON.parse(await fs.readFile(tokenPath, 'utf8')) as Record<string, string>;
    parsed['ciphertext'] = `${parsed['ciphertext']}A`;
    await fs.writeFile(tokenPath, JSON.stringify(parsed), 'utf8');
    await expect(storageA.load()).rejects.toThrow(SecurityError);
  });

  it('rejects malformed TOKEN_ENCRYPTION_KEY on construction', () => {
    expect(
      () =>
        new TokenStorage({
          filePath: path.join(tempDir, 'tokens.enc.json'),
          encryptionKey: 'not-a-valid-64-char-hex-key',
        }),
    ).toThrow(ConfigurationError);
  });
});

describe('TokenManager lifecycle, expiration, and 24h refresh rules', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ig-mcp-tm-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('throws TokenExpiredError when token is expired', async () => {
    const tokenPath = path.join(tempDir, 'tokens.enc.json');
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      INSTAGRAM_APP_ID: 'app-id',
      INSTAGRAM_APP_SECRET: 'app-secret',
      TOKEN_STORAGE_PATH: tokenPath,
      TOKEN_ENCRYPTION_KEY: TEST_HEX_KEY,
    });
    const storage = new TokenStorage({ filePath: tokenPath, encryptionKey: TEST_HEX_KEY });
    const oauthService = new InstagramOAuthService(config);

    const issuedAtMs = Date.parse('2026-01-01T00:00:00.000Z');
    const expiresAtMs = Date.parse('2026-02-01T00:00:00.000Z');
    await storage.save(
      createSampleToken({
        issuedAt: new Date(issuedAtMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
      }),
    );

    const manager = new TokenManager(storage, oauthService, config, {
      nowFn: () => expiresAtMs + 1000,
    });

    const status = await manager.getStatus();
    expect(status.authenticated).toBe(false);
    expect(status.isExpired).toBe(true);
    expect(status.canRefreshNow).toBe(false);

    await expect(manager.getValidAccessToken()).rejects.toThrow(TokenExpiredError);
    await expect(manager.refreshNow()).rejects.toThrow(TokenExpiredError);
  });

  it('enforces Meta 24-hour minimum token age before allowing manual refreshNow()', async () => {
    const tokenPath = path.join(tempDir, 'tokens.enc.json');
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      INSTAGRAM_APP_ID: 'app-id',
      INSTAGRAM_APP_SECRET: 'app-secret',
      TOKEN_STORAGE_PATH: tokenPath,
      TOKEN_ENCRYPTION_KEY: TEST_HEX_KEY,
    });
    const storage = new TokenStorage({ filePath: tokenPath, encryptionKey: TEST_HEX_KEY });
    const mockFetch = vi.fn<typeof fetch>();
    const oauthService = new InstagramOAuthService(config, { fetchFn: mockFetch });

    const issuedAtMs = Date.parse('2026-01-01T00:00:00.000Z');
    const expiresAtMs = issuedAtMs + 60 * 24 * 60 * 60 * 1000;
    await storage.save(
      createSampleToken({
        issuedAt: new Date(issuedAtMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
      }),
    );

    // Only 12 hours old -> cannot refresh yet
    const managerTooYoung = new TokenManager(storage, oauthService, config, {
      nowFn: () => issuedAtMs + MIN_REFRESH_AGE_MS / 2,
    });

    const status = await managerTooYoung.getStatus();
    expect(status.authenticated).toBe(true);
    expect(status.canRefreshNow).toBe(false);
    await expect(managerTooYoung.refreshNow()).rejects.toThrow(AuthenticationError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('automatically refreshes token when within 7-day expiry window and >= 24h old', async () => {
    const tokenPath = path.join(tempDir, 'tokens.enc.json');
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      INSTAGRAM_APP_ID: 'app-id',
      INSTAGRAM_APP_SECRET: 'app-secret',
      TOKEN_STORAGE_PATH: tokenPath,
      TOKEN_ENCRYPTION_KEY: TEST_HEX_KEY,
    });
    const storage = new TokenStorage({ filePath: tokenPath, encryptionKey: TEST_HEX_KEY });

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'IG_REFRESHED_LONG_LIVED_TOKEN_NEW',
          token_type: 'bearer',
          expires_in: 5184000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const oauthService = new InstagramOAuthService(config, { fetchFn: mockFetch });

    const issuedAtMs = Date.parse('2026-01-01T00:00:00.000Z');
    const expiresAtMs = issuedAtMs + 60 * 24 * 60 * 60 * 1000;
    const nowWithinWindow = expiresAtMs - REFRESH_WINDOW_BEFORE_EXPIRY_MS + 60_000;

    await storage.save(
      createSampleToken({
        issuedAt: new Date(issuedAtMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
      }),
    );

    const manager = new TokenManager(storage, oauthService, config, {
      nowFn: () => nowWithinWindow,
    });

    const statusBefore = await manager.getStatus();
    expect(statusBefore.needsRefresh).toBe(true);
    expect(statusBefore.canRefreshNow).toBe(true);

    const token = await manager.getValidAccessToken();
    expect(token).toBe('IG_REFRESHED_LONG_LIVED_TOKEN_NEW');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Persisted updated token
    const storedAfter = await storage.load();
    expect(storedAfter?.accessToken).toBe('IG_REFRESHED_LONG_LIVED_TOKEN_NEW');
    expect(storedAfter?.lastRefreshedAt).toBe(new Date(nowWithinWindow).toISOString());
  });
});
