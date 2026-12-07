import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { timingSafeCompare } from '../utils/security.js';
import type { InstagramOAuthService } from './oauth.js';
import type { TokenManager } from './token-manager.js';

export interface OAuthRouteDependencies {
  oauthService: InstagramOAuthService;
  tokenManager: TokenManager;
  config: AppConfig;
}

interface StartQuery {
  redirect?: string;
}

interface CallbackQuery {
  code?: string;
  state?: string;
  error?: string;
  error_reason?: string;
  error_description?: string;
}

/**
 * Registers Instagram Login OAuth 2.0 HTTP routes on a Fastify instance:
 * - GET  /auth/instagram/start
 * - GET  /auth/instagram/callback
 * - GET  /auth/instagram/status
 * - POST /auth/instagram/disconnect
 */
export function registerOAuthRoutes(
  fastify: FastifyInstance,
  deps: OAuthRouteDependencies,
): void {
  fastify.get<{ Querystring: StartQuery }>(
    '/auth/instagram/start',
    async (request: FastifyRequest<{ Querystring: StartQuery }>, reply: FastifyReply) => {
      applyNoStoreHeaders(reply);

      try {
        const result = deps.oauthService.createAuthorizationUrl();
        const redirectFlag = request.query.redirect?.trim().toLowerCase();

        if (redirectFlag === 'true' || redirectFlag === '1') {
          return reply.redirect(result.url);
        }

        return reply.status(200).send({
          authorizationUrl: result.url,
          expiresAt: result.expiresAt,
          redirectUri: result.redirectUri,
          scopes: result.scopes,
        });
      } catch (error) {
        return sendSafeJsonError(reply, error);
      }
    },
  );

  fastify.get<{ Querystring: CallbackQuery }>(
    '/auth/instagram/callback',
    async (request: FastifyRequest<{ Querystring: CallbackQuery }>, reply: FastifyReply) => {
      applyHtmlSecurityHeaders(reply);

      const { code, state, error, error_reason: errorReason, error_description: errorDescription } =
        request.query;

      if (error) {
        const detail = errorDescription ?? errorReason ?? error;
        logger.warn({ error, errorReason }, 'Instagram OAuth callback returned an error from Meta');
        return reply
          .status(400)
          .type('text/html; charset=utf-8')
          .send(
            renderResultHtml({
              success: false,
              title: 'Instagram Authorization Declined',
              message: `Meta returned an authorization error: ${detail}`,
            }),
          );
      }

      if (!code || !state) {
        return reply
          .status(400)
          .type('text/html; charset=utf-8')
          .send(
            renderResultHtml({
              success: false,
              title: 'Invalid OAuth Callback',
              message: 'Missing required "code" or "state" query parameter.',
            }),
          );
      }

      try {
        const token = await deps.oauthService.completeAuthorization({ code, state });
        await deps.tokenManager.saveToken(token);

        return reply
          .status(200)
          .type('text/html; charset=utf-8')
          .send(
            renderResultHtml({
              success: true,
              title: 'Instagram Account Connected',
              message:
                'Your Instagram Professional account has been authorized and your encrypted long-lived token has been saved. You can safely close this tab.',
              details: [
                { label: 'Instagram User ID', value: token.userId },
                { label: 'Granted Scopes', value: token.permissions.join(', ') || 'Default' },
                { label: 'Token Expires At', value: token.expiresAt },
              ],
            }),
          );
      } catch (err) {
        const statusCode = err instanceof AppError ? err.statusCode : 500;
        const message =
          err instanceof AppError
            ? err.message
            : 'An unexpected error occurred while completing Instagram authorization.';

        logger.error({ err, statusCode }, 'Instagram OAuth callback failed');

        return reply
          .status(statusCode)
          .type('text/html; charset=utf-8')
          .send(
            renderResultHtml({
              success: false,
              title: 'Instagram Authorization Failed',
              message,
            }),
          );
      }
    },
  );

  fastify.get('/auth/instagram/status', async (_request: FastifyRequest, reply: FastifyReply) => {
    applyNoStoreHeaders(reply);
    try {
      const status = await deps.tokenManager.getStatus();
      return reply.status(200).send(status);
    } catch (error) {
      return sendSafeJsonError(reply, error);
    }
  });

  fastify.post(
    '/auth/instagram/disconnect',
    async (request: FastifyRequest, reply: FastifyReply) => {
      applyNoStoreHeaders(reply);

      const expectedToken = deps.config.http.authToken.trim();
      if (expectedToken.length > 0) {
        const authHeader = request.headers.authorization;
        const providedToken = extractBearerToken(authHeader);
        if (!providedToken || !timingSafeCompare(providedToken, expectedToken)) {
          return reply.status(401).send({
            error: 'Unauthorized: valid Bearer token required to disconnect Instagram account.',
            code: 'AUTHENTICATION_ERROR',
          });
        }
      }

      try {
        await deps.tokenManager.disconnect();
        return reply.status(200).send({
          disconnected: true,
          message: 'Stored Instagram access token has been cleared.',
        });
      } catch (error) {
        return sendSafeJsonError(reply, error);
      }
    },
  );
}

function applyNoStoreHeaders(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');
}

function applyHtmlSecurityHeaders(reply: FastifyReply): void {
  applyNoStoreHeaders(reply);
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
}

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function sendSafeJsonError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({
      error: error.message,
      code: error.code,
    });
  }
  logger.error({ err: error }, 'Unhandled error in OAuth route');
  return reply.status(500).send({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderResultHtml(params: {
  success: boolean;
  title: string;
  message: string;
  details?: Array<{ label: string; value: string }>;
}): string {
  const accentColor = params.success ? '#16a34a' : '#dc2626';
  const badgeText = params.success ? 'SUCCESS' : 'ERROR';
  const detailsHtml =
    params.details && params.details.length > 0
      ? `<dl class="details">${params.details
          .map(
            (item) =>
              `<div class="row"><dt>${escapeHtml(item.label)}</dt><dd>${escapeHtml(item.value)}</dd></div>`,
          )
          .join('')}</dl>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(params.title)} — Instagram MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 24px; display: flex; align-items: center; justify-content: center; min-height: 100vh; box-sizing: border-box; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; max-width: 560px; width: 100%; padding: 28px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35); }
    .badge { display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; padding: 4px 10px; border-radius: 999px; background: ${accentColor}; color: #ffffff; margin-bottom: 14px; }
    h1 { margin: 0 0 12px; font-size: 22px; line-height: 1.3; }
    p { margin: 0 0 18px; color: #cbd5e1; line-height: 1.6; }
    .details { margin: 0; padding: 14px; background: #0f172a; border-radius: 8px; border: 1px solid #334155; }
    .row { margin-bottom: 10px; }
    .row:last-child { margin-bottom: 0; }
    dt { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #94a3b8; }
    dd { margin: 2px 0 0; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; color: #e2e8f0; word-break: break-word; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">${badgeText}</span>
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.message)}</p>
    ${detailsHtml}
  </main>
</body>
</html>`;
}
