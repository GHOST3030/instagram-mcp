import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ConfigurationError, SecurityError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

const AES_ALGORITHM = 'aes-256-gcm' as const;
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;
const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

const storedTokenSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal('bearer'),
  userId: z.string().min(1),
  username: z.string().optional(),
  permissions: z.array(z.string()),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  lastRefreshedAt: z.string().datetime().optional(),
  isLongLived: z.boolean(),
});

const encryptedEnvelopeSchema = z.object({
  version: z.literal(1),
  algorithm: z.literal(AES_ALGORITHM),
  iv: z.string().min(1),
  authTag: z.string().min(1),
  ciphertext: z.string().min(1),
});

export interface StoredInstagramToken {
  accessToken: string;
  tokenType: 'bearer';
  userId: string;
  username?: string;
  permissions: string[];
  issuedAt: string;
  expiresAt: string;
  lastRefreshedAt?: string;
  isLongLived: boolean;
}

interface EncryptedTokenEnvelope {
  version: 1;
  algorithm: typeof AES_ALGORITHM;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface TokenStorageOptions {
  filePath: string;
  encryptionKey?: string;
}

/**
 * Encrypted-at-rest persistence layer for Instagram OAuth tokens.
 *
 * Security model:
 * - Always encrypts tokens using AES-256-GCM with a random 96-bit IV per write.
 * - If `encryptionKey` (64 hex chars / 32 bytes) is provided via config, uses it directly.
 * - If `encryptionKey` is omitted, automatically generates and persists a random 32-byte key
 *   in a sibling `<filePath>.key` file with `0o600` permissions, ensuring tokens are ALWAYS
 *   encrypted at rest across Linux (Zorin OS) and Android (Termux) without manual setup.
 * - Creates parent directories with `0o700` permissions and writes files atomically with `0o600`.
 */
export class TokenStorage {
  private readonly filePath: string;
  private readonly keyFilePath: string;
  private readonly configuredKeyHex: string;

  constructor(options: TokenStorageOptions) {
    this.filePath = path.resolve(options.filePath);
    this.keyFilePath = `${this.filePath}.key`;
    this.configuredKeyHex = (options.encryptionKey ?? '').trim();

    if (this.configuredKeyHex.length > 0 && !HEX_KEY_REGEX.test(this.configuredKeyHex)) {
      throw new ConfigurationError(
        'TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal string (32 bytes for AES-256-GCM).',
      );
    }
  }

  public getFilePath(): string {
    return this.filePath;
  }

  public async exists(): Promise<boolean> {
    try {
      await fs.access(this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  public async save(token: StoredInstagramToken): Promise<void> {
    const validated = storedTokenSchema.parse(token);
    await this.ensureParentDir();
    const key = await this.resolveOrCreateEncryptionKey();

    const iv = crypto.randomBytes(IV_LENGTH_BYTES);
    const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv);
    const plaintext = Buffer.from(JSON.stringify(validated), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: EncryptedTokenEnvelope = {
      version: 1,
      algorithm: AES_ALGORITHM,
      iv: iv.toString('base64url'),
      authTag: authTag.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };

    await this.writeFileAtomic(this.filePath, `${JSON.stringify(envelope, null, 2)}\n`);
    logger.debug({ filePath: this.filePath, userId: validated.userId }, 'Encrypted Instagram token saved');
  }

  public async load(): Promise<StoredInstagramToken | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        return null;
      }
      throw error;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      throw new SecurityError('Stored token file is corrupted (invalid JSON). Please re-authenticate.');
    }

    const envelopeResult = encryptedEnvelopeSchema.safeParse(parsedJson);
    if (!envelopeResult.success) {
      throw new SecurityError(
        'Stored token file does not match expected AES-256-GCM encrypted envelope format. Please re-authenticate.',
      );
    }

    const envelope = envelopeResult.data;
    const key = await this.resolveExistingEncryptionKey();

    let plaintext: string;
    try {
      const iv = Buffer.from(envelope.iv, 'base64url');
      const authTag = Buffer.from(envelope.authTag, 'base64url');
      const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');

      if (iv.length !== IV_LENGTH_BYTES) {
        throw new Error('Invalid IV length');
      }

      const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      plaintext = decrypted.toString('utf8');
    } catch {
      throw new SecurityError(
        'Failed to decrypt stored Instagram token. Check TOKEN_ENCRYPTION_KEY or clear stored tokens and re-authenticate.',
      );
    }

    let tokenJson: unknown;
    try {
      tokenJson = JSON.parse(plaintext);
    } catch {
      throw new SecurityError('Decrypted token payload is invalid JSON.');
    }

    const tokenResult = storedTokenSchema.safeParse(tokenJson);
    if (!tokenResult.success) {
      throw new SecurityError('Decrypted token payload failed schema validation.');
    }

    return tokenResult.data;
  }

  public async clear(): Promise<void> {
    try {
      await fs.unlink(this.filePath);
      logger.info({ filePath: this.filePath }, 'Cleared stored Instagram token');
    } catch (error) {
      if (!isEnoent(error)) {
        throw error;
      }
    }
  }

  private async ensureParentDir(): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await this.tryChmod(dir, 0o700);
  }

  private async resolveOrCreateEncryptionKey(): Promise<Buffer> {
    if (this.configuredKeyHex.length > 0) {
      return Buffer.from(this.configuredKeyHex, 'hex');
    }

    try {
      const existing = (await fs.readFile(this.keyFilePath, 'utf8')).trim();
      if (!HEX_KEY_REGEX.test(existing)) {
        throw new SecurityError(
          'Auto-generated token encryption key file is corrupted. Delete the key and token files and re-authenticate.',
        );
      }
      return Buffer.from(existing, 'hex');
    } catch (error) {
      if (!isEnoent(error)) {
        throw error;
      }
    }

    const generatedKey = crypto.randomBytes(KEY_LENGTH_BYTES);
    const keyHex = generatedKey.toString('hex');

    try {
      await fs.writeFile(this.keyFilePath, `${keyHex}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      await this.tryChmod(this.keyFilePath, 0o600);
      logger.info(
        { keyFilePath: this.keyFilePath },
        'TOKEN_ENCRYPTION_KEY not set; generated local AES-256-GCM key file with 0600 permissions',
      );
      return generatedKey;
    } catch (error) {
      if (isEexist(error)) {
        const existing = (await fs.readFile(this.keyFilePath, 'utf8')).trim();
        if (!HEX_KEY_REGEX.test(existing)) {
          throw new SecurityError('Auto-generated token encryption key file is invalid.');
        }
        return Buffer.from(existing, 'hex');
      }
      throw error;
    }
  }

  private async resolveExistingEncryptionKey(): Promise<Buffer> {
    if (this.configuredKeyHex.length > 0) {
      return Buffer.from(this.configuredKeyHex, 'hex');
    }

    try {
      const existing = (await fs.readFile(this.keyFilePath, 'utf8')).trim();
      if (!HEX_KEY_REGEX.test(existing)) {
        throw new SecurityError('Local token encryption key file is corrupted.');
      }
      return Buffer.from(existing, 'hex');
    } catch (error) {
      if (isEnoent(error)) {
        throw new SecurityError(
          'Cannot decrypt stored token: TOKEN_ENCRYPTION_KEY is not set and local key file is missing.',
        );
      }
      throw error;
    }
  }

  private async writeFileAtomic(targetPath: string, content: string): Promise<void> {
    const suffix = crypto.randomBytes(6).toString('hex');
    const tmpPath = `${targetPath}.${suffix}.tmp`;
    try {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
      await this.tryChmod(tmpPath, 0o600);
      await fs.rename(tmpPath, targetPath);
      await this.tryChmod(targetPath, 0o600);
    } catch (error) {
      try {
        await fs.unlink(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw error;
    }
  }

  private async tryChmod(targetPath: string, mode: number): Promise<void> {
    try {
      await fs.chmod(targetPath, mode);
    } catch (error) {
      logger.debug({ targetPath, mode, err: error }, 'Unable to apply chmod (non-POSIX filesystem)');
    }
  }
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function isEexist(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'EEXIST'
  );
}
