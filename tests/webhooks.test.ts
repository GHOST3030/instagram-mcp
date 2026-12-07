import crypto from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import {
  registerWebhookRoutes,
  verifyWebhookSignature,
  WebhookRegistry,
} from '../src/webhooks/instagram-webhook.js';

const APP_SECRET = 'test-webhook-app-secret-123456';
const VERIFY_TOKEN = 'test-webhook-verify-token-abcdef';

function signPayload(rawBody: string, secret = APP_SECRET): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

describe('Instagram Webhooks (HMAC-SHA256 & Challenge Verification)', () => {
  describe('verifyWebhookSignature', () => {
    it('accepts a valid sha256 HMAC signature', () => {
      const payload = JSON.stringify({ object: 'instagram', entry: [] });
      const signature = signPayload(payload);
      expect(verifyWebhookSignature(Buffer.from(payload, 'utf8'), signature, APP_SECRET)).toBe(
        true,
      );
    });

    it('rejects invalid signature, wrong secret, missing prefix, or missing header', () => {
      const payload = JSON.stringify({ object: 'instagram', entry: [] });
      const validSig = signPayload(payload);
      const wrongSecretSig = signPayload(payload, 'wrong-secret');

      expect(verifyWebhookSignature(payload, wrongSecretSig, APP_SECRET)).toBe(false);
      expect(verifyWebhookSignature(payload, validSig.replace('sha256=', ''), APP_SECRET)).toBe(
        false,
      );
      expect(verifyWebhookSignature(payload, undefined, APP_SECRET)).toBe(false);
      expect(verifyWebhookSignature(payload, '', APP_SECRET)).toBe(false);
      expect(verifyWebhookSignature(payload, validSig, '')).toBe(false);
    });
  });

  describe('Fastify routes: GET & POST /webhooks/instagram', () => {
    it('verifies hub.challenge when hub.mode=subscribe and hub.verify_token matches, and rejects mismatch', async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        INSTAGRAM_APP_SECRET: APP_SECRET,
        INSTAGRAM_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
      });
      const registry = new WebhookRegistry(config);
      const app = Fastify({ logger: false });
      registerWebhookRoutes(app, { config, registry });

      const okRes = await app.inject({
        method: 'GET',
        url: `/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=CHALLENGE_9988`,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.body).toBe('CHALLENGE_9988');

      const badTokenRes = await app.inject({
        method: 'GET',
        url: '/webhooks/instagram?hub.mode=subscribe&hub.verify_token=WRONG&hub.challenge=CHALLENGE_9988',
      });
      expect(badTokenRes.statusCode).toBe(403);

      const badModeRes = await app.inject({
        method: 'GET',
        url: `/webhooks/instagram?hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=CHALLENGE_9988`,
      });
      expect(badModeRes.statusCode).toBe(403);

      await app.close();
    });

    it('accepts signed POST payloads, records sanitized event types without PII, and rejects unsigned/invalid payloads', async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        INSTAGRAM_APP_SECRET: APP_SECRET,
        INSTAGRAM_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
      });
      const registry = new WebhookRegistry(config);
      const app = Fastify({ logger: false });
      registerWebhookRoutes(app, { config, registry });

      const payload = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: '17841400001234567',
            changes: [{ field: 'comments', value: { text: 'Private PII comment text' } }],
            messaging: [{ sender: { id: 'sender_123' }, message: { text: 'Secret DM' } }],
          },
        ],
      });

      // Unsigned request rejected with 401
      const unsignedRes = await app.inject({
        method: 'POST',
        url: '/webhooks/instagram',
        headers: { 'Content-Type': 'application/json' },
        payload,
      });
      expect(unsignedRes.statusCode).toBe(401);

      // Invalid signature rejected with 401
      const invalidSigRes = await app.inject({
        method: 'POST',
        url: '/webhooks/instagram',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': signPayload(payload, 'wrong-secret'),
        },
        payload,
      });
      expect(invalidSigRes.statusCode).toBe(401);

      // Valid signed request accepted with 200
      const validRes = await app.inject({
        method: 'POST',
        url: '/webhooks/instagram',
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': signPayload(payload),
        },
        payload,
      });
      expect(validRes.statusCode).toBe(200);
      expect(validRes.json<{ received: boolean }>().received).toBe(true);

      const status = registry.getStatus();
      expect(status.configured).toBe(true);
      expect(status.receivedEventsCount).toBe(1);
      expect(status.lastEventAt).toBeTruthy();
      expect(status.recentEventTypes).toEqual(['comments', 'messaging']);
      expect(JSON.stringify(status)).not.toContain('Private PII');
      expect(JSON.stringify(status)).not.toContain('Secret DM');

      await app.close();
    });
  });
});
