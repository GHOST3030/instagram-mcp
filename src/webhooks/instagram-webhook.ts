import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { timingSafeCompare } from '../utils/security.js';

export interface WebhookStatus {
  configured: boolean;
  verifyTokenConfigured: boolean;
  appSecretConfigured: boolean;
  receivedEventsCount: number;
  lastEventAt: string | null;
  recentEventTypes: string[];
}

interface WebhookParsedBody {
  rawBody: Buffer;
  parsed: unknown;
}

interface HubVerifyQuery {
  'hub.mode'?: string;
  'hub.verify_token'?: string;
  'hub.challenge'?: string;
}

interface MetaWebhookEntry {
  changes?: Array<{ field?: string }>;
  messaging?: unknown[];
}

interface MetaWebhookPayload {
  object?: string;
  entry?: MetaWebhookEntry[];
}

const MAX_RECENT_EVENT_TYPES = 50;

/**
 * Verifies Meta's `X-Hub-Signature-256` header against the raw webhook request body
 * using HMAC-SHA256 and constant-time comparison (`crypto.timingSafeEqual`).
 */
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret) {
    return false;
  }

  const trimmedHeader = signatureHeader.trim();
  if (!trimmedHeader.startsWith('sha256=')) {
    return false;
  }

  const expectedSignature = `sha256=${crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex')}`;

  return timingSafeCompare(trimmedHeader, expectedSignature);
}

/**
 * Tracks Instagram webhook configuration and sanitized event metadata in memory.
 * Deliberately NEVER stores PII, sender IDs, usernames, or message/comment bodies.
 */
export class WebhookRegistry {
  private verifyTokenConfigured: boolean;
  private appSecretConfigured: boolean;
  private receivedEventsCount = 0;
  private lastEventAt: string | null = null;
  private readonly recentEventTypes: string[] = [];

  constructor(config?: AppConfig) {
    this.verifyTokenConfigured = Boolean(config?.webhooks.verifyToken.trim());
    this.appSecretConfigured = Boolean(config?.instagram.appSecret.trim());
  }

  public syncConfig(config: AppConfig): void {
    this.verifyTokenConfigured = config.webhooks.verifyToken.trim().length > 0;
    this.appSecretConfigured = config.instagram.appSecret.trim().length > 0;
  }

  public recordEvent(eventTypes: string[]): void {
    this.receivedEventsCount += 1;
    this.lastEventAt = new Date().toISOString();

    for (const rawType of eventTypes) {
      const sanitizedType = rawType.trim().slice(0, 64);
      if (sanitizedType.length === 0) {
        continue;
      }
      this.recentEventTypes.push(sanitizedType);
      if (this.recentEventTypes.length > MAX_RECENT_EVENT_TYPES) {
        this.recentEventTypes.shift();
      }
    }
  }

  public getStatus(): WebhookStatus {
    return {
      configured: this.verifyTokenConfigured && this.appSecretConfigured,
      verifyTokenConfigured: this.verifyTokenConfigured,
      appSecretConfigured: this.appSecretConfigured,
      receivedEventsCount: this.receivedEventsCount,
      lastEventAt: this.lastEventAt,
      recentEventTypes: [...this.recentEventTypes],
    };
  }
}

function extractSanitizedEventTypes(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) {
    return ['unknown'];
  }

  const webhookPayload = payload as MetaWebhookPayload;
  const eventTypes: string[] = [];

  if (Array.isArray(webhookPayload.entry)) {
    for (const entry of webhookPayload.entry) {
      if (Array.isArray(entry.changes)) {
        for (const change of entry.changes) {
          if (typeof change.field === 'string' && change.field.length > 0) {
            eventTypes.push(change.field);
          }
        }
      }
      if (Array.isArray(entry.messaging) && entry.messaging.length > 0) {
        eventTypes.push('messaging');
      }
    }
  }

  if (eventTypes.length === 0) {
    eventTypes.push(
      typeof webhookPayload.object === 'string' && webhookPayload.object.length > 0
        ? webhookPayload.object
        : 'unknown',
    );
  }

  return eventTypes;
}

export interface RegisterWebhookRoutesDeps {
  config: AppConfig;
  registry: WebhookRegistry;
}

/**
 * Registers official Meta Instagram webhook endpoints on a scoped Fastify instance:
 * - `GET /webhooks/instagram` for Meta hub subscription verification
 * - `POST /webhooks/instagram` for HMAC-SHA256 verified event ingestion
 */
export function registerWebhookRoutes(
  fastify: FastifyInstance,
  deps: RegisterWebhookRoutesDeps,
): void {
  const { config, registry } = deps;
  registry.syncConfig(config);

  fastify.register(async (scope) => {
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        const rawBuffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
        try {
          const parsed =
            rawBuffer.length > 0 ? JSON.parse(rawBuffer.toString('utf8')) : {};
          done(null, { rawBody: rawBuffer, parsed } satisfies WebhookParsedBody);
        } catch {
          done(new Error('Invalid JSON webhook payload'));
        }
      },
    );

    scope.get(
      '/webhooks/instagram',
      async (
        request: FastifyRequest<{ Querystring: HubVerifyQuery }>,
        reply: FastifyReply,
      ) => {
        const configuredVerifyToken = config.webhooks.verifyToken;
        if (!configuredVerifyToken) {
          logger.warn('Instagram webhook GET verification rejected: verify token not configured');
          return reply.code(503).send({
            error: 'Webhook verify token is not configured on this server.',
          });
        }

        const mode = request.query['hub.mode'];
        const token = request.query['hub.verify_token'];
        const challenge = request.query['hub.challenge'];

        if (
          mode === 'subscribe' &&
          typeof token === 'string' &&
          typeof challenge === 'string' &&
          timingSafeCompare(token, configuredVerifyToken)
        ) {
          logger.info('Instagram webhook subscription verified successfully');
          return reply.code(200).type('text/plain').send(challenge);
        }

        logger.warn('Instagram webhook verification failed: invalid mode or verify token');
        return reply.code(403).send({ error: 'Webhook verification failed.' });
      },
    );

    scope.post(
      '/webhooks/instagram',
      async (request: FastifyRequest, reply: FastifyReply) => {
        const appSecret = config.instagram.appSecret;
        if (!appSecret) {
          logger.warn('Instagram webhook POST rejected: app secret not configured');
          return reply.code(503).send({
            error: 'Instagram app secret is not configured for webhook signature verification.',
          });
        }

        const rawHeader = request.headers['x-hub-signature-256'];
        const signatureHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
        const body = request.body as WebhookParsedBody | undefined;

        if (!body || !Buffer.isBuffer(body.rawBody)) {
          return reply.code(400).send({ error: 'Expected JSON webhook body.' });
        }

        const isValid = verifyWebhookSignature(body.rawBody, signatureHeader, appSecret);
        if (!isValid) {
          logger.warn('Instagram webhook POST rejected: invalid X-Hub-Signature-256');
          return reply.code(401).send({ error: 'Invalid webhook signature.' });
        }

        const eventTypes = extractSanitizedEventTypes(body.parsed);
        registry.recordEvent(eventTypes);

        logger.info(
          { eventTypes, count: eventTypes.length },
          'Instagram webhook event verified and recorded',
        );

        return reply.code(200).send({ received: true });
      },
    );
  });
}
