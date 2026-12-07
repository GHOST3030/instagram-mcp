import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

export const INSTAGRAM_LOGIN_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
  'instagram_business_manage_insights',
] as const;

export type InstagramLoginScope = (typeof INSTAGRAM_LOGIN_SCOPES)[number];

const INSTAGRAM_SCOPE_SET = new Set<string>(INSTAGRAM_LOGIN_SCOPES);

function resolveDefaultTokenPath(): string {
  const xdgConfigHome = process.env['XDG_CONFIG_HOME'];
  const baseDir =
    xdgConfigHome && xdgConfigHome.trim().length > 0
      ? xdgConfigHome.trim()
      : path.join(os.homedir(), '.config');
  return path.join(baseDir, 'instagram-mcp', 'tokens.enc.json');
}

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const envSchema = z.object({
  MCP_TRANSPORT: z.enum(['stdio', 'http', 'oauth']).default('stdio'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  MCP_ALLOWED_HOSTS: z.string().default('127.0.0.1,localhost'),
  MCP_ALLOWED_ORIGINS: z.string().default(''),
  MCP_HTTP_AUTH_TOKEN: z.string().default(''),

  INSTAGRAM_APP_ID: z.string().default(''),
  INSTAGRAM_APP_SECRET: z.string().default(''),
  INSTAGRAM_GRAPH_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/, 'Must match Graph API version format like v22.0')
    .default('v22.0'),
  INSTAGRAM_REDIRECT_URI: z
    .string()
    .url()
    .default('http://127.0.0.1:8000/auth/instagram/callback'),
  INSTAGRAM_OAUTH_SCOPES: z
    .string()
    .default(INSTAGRAM_LOGIN_SCOPES.join(',')),

  TOKEN_STORAGE_PATH: z.string().default(''),
  TOKEN_ENCRYPTION_KEY: z.string().default(''),

  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: z.string().default(''),

  INSTAGRAM_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  INSTAGRAM_API_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  DRY_RUN_DEFAULT: booleanFromEnv.default(true),
});

export interface AppConfig {
  transport: 'stdio' | 'http' | 'oauth';
  nodeEnv: 'development' | 'production' | 'test';
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  http: {
    host: string;
    port: number;
    allowedHosts: string[];
    allowedOrigins: string[];
    authToken: string;
  };
  instagram: {
    appId: string;
    appSecret: string;
    graphApiVersion: string;
    graphBaseUrl: string;
    oauthAuthorizeUrl: string;
    oauthTokenUrl: string;
    redirectUri: string;
    scopes: InstagramLoginScope[];
    timeoutMs: number;
    maxRetries: number;
  };
  tokenStorage: {
    filePath: string;
    encryptionKey: string;
  };
  webhooks: {
    verifyToken: string;
  };
  safety: {
    dryRunDefault: boolean;
  };
}

function parseCsvList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(rawEnv);

  const requestedScopes = parseCsvList(parsed.INSTAGRAM_OAUTH_SCOPES);
  const invalidScopes = requestedScopes.filter((s) => !INSTAGRAM_SCOPE_SET.has(s));
  if (invalidScopes.length > 0) {
    throw new Error(
      `Invalid Instagram Login scopes detected: ${invalidScopes.join(', ')}. ` +
        `Only the coherent Instagram Login scope family is allowed: ${INSTAGRAM_LOGIN_SCOPES.join(', ')}. ` +
        `Do not mix Facebook Login scopes (e.g. instagram_basic, pages_show_list) with Instagram Login.`,
    );
  }

  const scopes: InstagramLoginScope[] =
    requestedScopes.length > 0
      ? (requestedScopes as InstagramLoginScope[])
      : [...INSTAGRAM_LOGIN_SCOPES];

  const storagePath =
    parsed.TOKEN_STORAGE_PATH.trim().length > 0
      ? path.resolve(parsed.TOKEN_STORAGE_PATH.trim())
      : resolveDefaultTokenPath();

  if (
    parsed.TOKEN_ENCRYPTION_KEY.length > 0 &&
    !/^[0-9a-fA-F]{64}$/.test(parsed.TOKEN_ENCRYPTION_KEY)
  ) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal string (32 bytes for AES-256-GCM).',
    );
  }

  return {
    transport: parsed.MCP_TRANSPORT,
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    http: {
      host: parsed.HTTP_HOST,
      port: parsed.HTTP_PORT,
      allowedHosts: parseCsvList(parsed.MCP_ALLOWED_HOSTS),
      allowedOrigins: parseCsvList(parsed.MCP_ALLOWED_ORIGINS),
      authToken: parsed.MCP_HTTP_AUTH_TOKEN,
    },
    instagram: {
      appId: parsed.INSTAGRAM_APP_ID,
      appSecret: parsed.INSTAGRAM_APP_SECRET,
      graphApiVersion: parsed.INSTAGRAM_GRAPH_API_VERSION,
      graphBaseUrl: `https://graph.instagram.com/${parsed.INSTAGRAM_GRAPH_API_VERSION}`,
      oauthAuthorizeUrl: 'https://www.instagram.com/oauth/authorize',
      oauthTokenUrl: 'https://api.instagram.com/oauth/access_token',
      redirectUri: parsed.INSTAGRAM_REDIRECT_URI,
      scopes,
      timeoutMs: parsed.INSTAGRAM_API_TIMEOUT_MS,
      maxRetries: parsed.INSTAGRAM_API_MAX_RETRIES,
    },
    tokenStorage: {
      filePath: storagePath,
      encryptionKey: parsed.TOKEN_ENCRYPTION_KEY,
    },
    webhooks: {
      verifyToken: parsed.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
    },
    safety: {
      dryRunDefault: parsed.DRY_RUN_DEFAULT,
    },
  };
}
