import crypto from 'node:crypto';
import path from 'node:path';
import { SecurityError, ValidationError } from './errors.js';

const PRIVATE_IP_PATTERNS: RegExp[] = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^0\./,
  /^::1$/,
  /^fc/i,
  /^fd/i,
  /^fe80:/i,
];

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  '0.0.0.0',
  '::1',
  '[::1]',
]);

/**
 * Validates that a user-supplied media URL is a public HTTPS URL.
 * Protects against SSRF / arbitrary internal URL fetching.
 */
export function assertPublicHttpsUrl(rawUrl: string, fieldName = 'url'): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ValidationError(`${fieldName} must be a valid URL.`);
  }

  if (parsed.protocol !== 'https:') {
    throw new SecurityError(
      `${fieldName} must use HTTPS protocol (Meta requires publicly reachable HTTPS media URLs).`,
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new SecurityError(`${fieldName} points to a disallowed internal hostname.`);
  }

  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) {
      throw new SecurityError(`${fieldName} points to a disallowed private or loopback IP address.`);
    }
  }

  if (parsed.username || parsed.password) {
    throw new SecurityError(`${fieldName} must not contain embedded credentials.`);
  }

  return parsed;
}

/**
 * Validates that an Instagram Graph API identifier contains only safe characters.
 * Prevents path traversal or query injection into Graph API URLs.
 */
export function assertSafeGraphId(id: string, fieldName = 'id'): string {
  const trimmed = id.trim();
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new ValidationError(`${fieldName} contains invalid characters.`);
  }
  return trimmed;
}

/**
 * Constant-time string comparison to prevent timing attacks on tokens/signatures.
 */
export function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against itself to keep constant time behavior before returning false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Ensures a resolved file path stays strictly within an allowed base directory.
 * Protects against arbitrary file access / path traversal.
 */
export function assertPathWithinBase(targetPath: string, baseDir: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new SecurityError('Access denied: path escapes the allowed directory.');
  }
  return resolvedTarget;
}

/**
 * Redacts a secret token for safe human display (e.g. "IGAA...9f2a").
 */
export function redactTokenPreview(token: string): string {
  if (token.length <= 10) return '[REDACTED]';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}
