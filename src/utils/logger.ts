import pino, { type Logger } from 'pino';

const REDACT_PATHS = [
  'accessToken',
  'access_token',
  'clientSecret',
  'client_secret',
  'appSecret',
  'INSTAGRAM_APP_SECRET',
  'TOKEN_ENCRYPTION_KEY',
  'MCP_HTTP_AUTH_TOKEN',
  'authorization',
  'Authorization',
  'req.headers.authorization',
  'headers.authorization',
  '*.accessToken',
  '*.access_token',
  '*.clientSecret',
  '*.client_secret',
  '*.appSecret',
  '*.token',
  '*.secret',
  '*.password',
];

/**
 * Creates a Pino logger that ALWAYS writes to stderr (fd 2).
 * This is critical for MCP STDIO transport because stdout (fd 1) is reserved
 * strictly for JSON-RPC protocol messages.
 */
export function createLogger(level = process.env['LOG_LEVEL'] ?? 'info'): Logger {
  return pino(
    {
      name: 'instagram-mcp',
      level,
      redact: {
        paths: REDACT_PATHS,
        censor: '[REDACTED]',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.destination(2),
  );
}

export const logger: Logger = createLogger();
