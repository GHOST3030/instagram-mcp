import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { registerOAuthRoutes } from '../../auth/index.js';
import { ConfigurationError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { timingSafeCompare } from '../../utils/security.js';
import { registerWebhookRoutes } from '../../webhooks/instagram-webhook.js';
import {
  createInstagramMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from '../server.js';
import type { McpToolDependencies } from '../tools/index.js';

const BODY_LIMIT_BYTES = 1024 * 1024; // 1 MiB
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

interface ActiveMcpSession {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
}

export interface RunningHttpServer {
  app: FastifyInstance;
  close: () => Promise<void>;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK_HOSTS.has(normalized);
}

function extractHostnameFromHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const closingBracket = trimmed.indexOf(']');
    if (closingBracket !== -1) {
      return trimmed.slice(1, closingBracket);
    }
  }
  const colonIndex = trimmed.indexOf(':');
  return colonIndex !== -1 ? trimmed.slice(0, colonIndex) : trimmed;
}

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

function getSessionIdHeader(request: FastifyRequest): string | undefined {
  const raw = request.headers['mcp-session-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function enforceBearerAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  expectedToken: string,
): boolean {
  if (expectedToken.length === 0) {
    return true;
  }
  const providedToken = extractBearerToken(request.headers.authorization);
  if (!providedToken || !timingSafeCompare(providedToken, expectedToken)) {
    void reply.code(401).send({
      error: 'Unauthorized: valid Bearer token required.',
      code: 'AUTHENTICATION_ERROR',
    });
    return false;
  }
  return true;
}

/**
 * Builds and configures the Fastify HTTP server hosting:
 * - Streamable HTTP MCP transport on `/mcp` (POST, GET, DELETE)
 * - Health endpoint on `/health`
 * - Instagram OAuth routes on `/auth/instagram/*`
 * - Instagram Webhook routes on `/webhooks/instagram`
 *
 * Enforces DNS rebinding protection (Host header allowlist), strict CORS,
 * Bearer token authentication on `/mcp`, and 1 MiB request body limits.
 */
export async function createHttpServer(deps: McpToolDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: BODY_LIMIT_BYTES,
  });

  const allowedHosts = new Set(
    deps.config.http.allowedHosts.map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0),
  );
  const allowedOrigins = new Set(
    deps.config.http.allowedOrigins
      .map((o) => o.trim())
      .filter((o) => o.length > 0 && o !== '*'),
  );
  const expectedAuthToken = deps.config.http.authToken.trim();

  // Host header validation (DNS rebinding protection) + strict CORS
  app.addHook('onRequest', async (request, reply) => {
    const rawHost = request.headers.host;
    if (!rawHost || rawHost.trim().length === 0) {
      return reply.code(400).send({
        error: 'Bad Request: Missing Host header.',
        code: 'VALIDATION_ERROR',
      });
    }

    if (allowedHosts.size > 0) {
      const normalizedRaw = rawHost.trim().toLowerCase();
      const extractedHost = extractHostnameFromHostHeader(rawHost);
      if (!allowedHosts.has(normalizedRaw) && !allowedHosts.has(extractedHost)) {
        logger.warn({ host: rawHost }, 'Rejected HTTP request with disallowed Host header');
        return reply.code(403).send({
          error: 'Forbidden: Host header is not allowed.',
          code: 'SECURITY_ERROR',
        });
      }
    }

    const originHeader = request.headers.origin;
    if (originHeader !== undefined) {
      if (!allowedOrigins.has(originHeader)) {
        logger.warn({ origin: originHeader }, 'Rejected HTTP request with disallowed Origin header');
        return reply.code(403).send({
          error: 'Forbidden: Origin is not allowed by CORS policy.',
          code: 'SECURITY_ERROR',
        });
      }

      reply.header('Access-Control-Allow-Origin', originHeader);
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      reply.header(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Mcp-Session-Id, Last-Event-Id',
      );
      reply.header('Access-Control-Expose-Headers', 'Mcp-Session-Id');

      if (request.method === 'OPTIONS') {
        return reply.code(204).send();
      }
    }
  });

  // Health check endpoint
  app.get('/health', async (_request, reply) => {
    const tokenStatus = await deps.tokenManager.getStatus();
    return reply.code(200).send({
      status: 'ok',
      service: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      transport: deps.config.transport,
      authenticated: tokenStatus.authenticated,
    });
  });

  // OAuth & Webhook routes
  registerOAuthRoutes(app, {
    oauthService: deps.oauthService,
    tokenManager: deps.tokenManager,
    config: deps.config,
  });

  registerWebhookRoutes(app, {
    config: deps.config,
    registry: deps.webhookRegistry,
  });

  // Stateful Streamable HTTP MCP transport sessions
  const sessions = new Map<string, ActiveMcpSession>();

  app.post('/mcp', async (request, reply) => {
    if (!enforceBearerAuth(request, reply, expectedAuthToken)) {
      return;
    }

    const sessionId = getSessionIdHeader(request);

    if (sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing) {
        return reply.code(404).send({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Session not found.',
          },
          id: null,
        });
      }

      reply.hijack();
      await existing.transport.handleRequest(request.raw, reply.raw, request.body);
      return;
    }

    if (!isInitializeRequest(request.body)) {
      return reply.code(400).send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: No valid session ID provided for non-initialize request.',
        },
        id: null,
      });
    }

    const { server } = createInstagramMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (newSessionId) => {
        sessions.set(newSessionId, { server, transport });
        logger.info({ sessionId: newSessionId }, 'Initialized Streamable HTTP MCP session');
      },
    });

    transport.onclose = () => {
      const sid = transport.sessionId;
      if (sid && sessions.has(sid)) {
        sessions.delete(sid);
        logger.info({ sessionId: sid }, 'Closed Streamable HTTP MCP session');
      }
    };

    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  app.get('/mcp', async (request, reply) => {
    if (!enforceBearerAuth(request, reply, expectedAuthToken)) {
      return;
    }

    const sessionId = getSessionIdHeader(request);
    if (!sessionId) {
      return reply.code(400).send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: Missing Mcp-Session-Id header.',
        },
        id: null,
      });
    }

    const existing = sessions.get(sessionId);
    if (!existing) {
      return reply.code(404).send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Session not found.',
        },
        id: null,
      });
    }

    reply.hijack();
    await existing.transport.handleRequest(request.raw, reply.raw);
  });

  app.delete('/mcp', async (request, reply) => {
    if (!enforceBearerAuth(request, reply, expectedAuthToken)) {
      return;
    }

    const sessionId = getSessionIdHeader(request);
    if (!sessionId) {
      return reply.code(400).send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: Missing Mcp-Session-Id header.',
        },
        id: null,
      });
    }

    const existing = sessions.get(sessionId);
    if (!existing) {
      return reply.code(404).send({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Session not found.',
        },
        id: null,
      });
    }

    reply.hijack();
    await existing.transport.handleRequest(request.raw, reply.raw);
  });

  app.addHook('onClose', async () => {
    const activeSessions = Array.from(sessions.values());
    sessions.clear();
    await Promise.allSettled(
      activeSessions.map(async ({ server, transport }) => {
        await transport.close();
        await server.close();
      }),
    );
  });

  return app;
}

/**
 * Starts the Fastify HTTP server for Streamable HTTP MCP transport, OAuth, and Webhooks.
 * Refuses to bind to any non-loopback address unless `MCP_HTTP_AUTH_TOKEN` is configured.
 */
export async function startHttpServer(deps: McpToolDependencies): Promise<RunningHttpServer> {
  const { host, port, authToken } = deps.config.http;

  if (!isLoopbackHost(host) && authToken.trim().length === 0) {
    throw new ConfigurationError(
      `Refusing to bind HTTP server to non-loopback host "${host}" without MCP_HTTP_AUTH_TOKEN configured. ` +
        'Set a strong MCP_HTTP_AUTH_TOKEN or bind to 127.0.0.1.',
    );
  }

  const app = await createHttpServer(deps);
  await app.listen({ host, port });

  logger.info(
    {
      transport: deps.config.transport,
      host,
      port,
      authEnabled: authToken.trim().length > 0,
    },
    'Instagram MCP HTTP server listening',
  );

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    logger.info({ host, port }, 'Shutting down Instagram MCP HTTP server');
    await app.close();
  };

  return {
    app,
    close,
  };
}
