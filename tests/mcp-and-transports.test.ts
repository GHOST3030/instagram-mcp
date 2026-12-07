import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstagramApiClient } from '../src/api/index.js';
import { InstagramOAuthService, TokenManager, TokenStorage } from '../src/auth/index.js';
import { loadConfig } from '../src/config/env.js';
import { createInstagramMcpServer } from '../src/mcp/server.js';
import type { McpToolDependencies } from '../src/mcp/tools/index.js';
import { createHttpServer, startHttpServer } from '../src/mcp/transports/http.js';
import { ConfigurationError } from '../src/utils/errors.js';
import { WebhookRegistry } from '../src/webhooks/instagram-webhook.js';

function createDeps(
  tempDir: string,
  envOverrides: Record<string, string> = {},
  mockFetch: typeof fetch = vi.fn<typeof fetch>(),
): { deps: McpToolDependencies; mockFetch: typeof fetch } {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MCP_TRANSPORT: 'http',
    HTTP_HOST: '127.0.0.1',
    HTTP_PORT: '8000',
    MCP_ALLOWED_HOSTS: '127.0.0.1,localhost',
    MCP_HTTP_AUTH_TOKEN: 'test-mcp-bearer-token-999',
    INSTAGRAM_APP_ID: 'app-id-test',
    INSTAGRAM_APP_SECRET: 'app-secret-test',
    TOKEN_STORAGE_PATH: path.join(tempDir, 'tokens.enc.json'),
    TOKEN_ENCRYPTION_KEY: 'b'.repeat(64),
    DRY_RUN_DEFAULT: 'true',
    ...envOverrides,
  });

  const tokenStorage = new TokenStorage({
    filePath: config.tokenStorage.filePath,
    encryptionKey: config.tokenStorage.encryptionKey,
  });
  const oauthService = new InstagramOAuthService(config, { fetchFn: mockFetch });
  const tokenManager = new TokenManager(tokenStorage, oauthService, config);
  const apiClient = new InstagramApiClient({
    config,
    getAccessToken: () => tokenManager.getValidAccessToken(),
    fetchFn: mockFetch,
  });
  const webhookRegistry = new WebhookRegistry(config);

  return {
    deps: {
      config,
      apiClient,
      oauthService,
      tokenManager,
      webhookRegistry,
    },
    mockFetch,
  };
}

describe('MCP Server, Dry-Run Approval Gates, and Streamable HTTP Transport', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ig-mcp-transport-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('registers all 22 expected Instagram MCP tools', () => {
    const { deps } = createDeps(tempDir);
    const { registeredTools } = createInstagramMcpServer(deps);

    expect(registeredTools.length).toBeGreaterThanOrEqual(18);
    expect(registeredTools).toEqual(
      expect.arrayContaining([
        'instagram_get_profile',
        'instagram_get_media',
        'instagram_get_media_details',
        'instagram_get_account_insights',
        'instagram_publish_image',
        'instagram_publish_video',
        'instagram_publish_reel',
        'instagram_publish_carousel',
        'instagram_get_publishing_status',
        'instagram_get_comments',
        'instagram_reply_to_comment',
        'instagram_hide_comment',
        'instagram_get_conversations',
        'instagram_get_messages',
        'instagram_send_message',
        'instagram_get_media_insights',
        'instagram_get_engagement_summary',
        'instagram_auth_status',
        'instagram_get_auth_url',
        'instagram_refresh_token',
        'instagram_disconnect',
        'instagram_get_webhook_status',
      ]),
    );
  });

  it('enforces dry-run by default on write tools without calling Meta API', async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const { deps } = createDeps(tempDir, {}, mockFetch);
    const { server } = createInstagramMcpServer(deps);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'vitest-client', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    // 1. Default invocation (execute=false, approval_confirmed=false)
    const publishDryRun = await client.callTool({
      name: 'instagram_publish_image',
      arguments: {
        image_url: 'https://cdn.example.com/post.jpg',
        caption: 'Dry run test',
      },
    });
    const publishText = (publishDryRun.content as Array<{ type: string; text: string }>)[0]!.text;
    const publishJson = JSON.parse(publishText) as { status: string; action: string };
    expect(publishJson.status).toBe('dry_run');
    expect(publishJson.action).toBe('instagram_publish_image');

    // 2. execute=true but approval_confirmed=false -> still dry_run
    const replyDryRun = await client.callTool({
      name: 'instagram_reply_to_comment',
      arguments: {
        comment_id: '1790000001',
        message: 'Thanks!',
        execute: true,
        approval_confirmed: false,
      },
    });
    const replyText = (replyDryRun.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(replyText)).toMatchObject({
      status: 'dry_run',
      action: 'instagram_reply_to_comment',
    });

    // 3. instagram_send_message dry-run
    const dmDryRun = await client.callTool({
      name: 'instagram_send_message',
      arguments: {
        recipient_id: 'igsid_999',
        text: 'Hello',
      },
    });
    const dmText = (dmDryRun.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(dmText)).toMatchObject({
      status: 'dry_run',
      action: 'instagram_send_message',
    });

    // Meta API must NEVER have been called
    expect(mockFetch).not.toHaveBeenCalled();

    await client.close();
    await server.close();
  });

  it('refuses non-loopback HTTP binding when MCP_HTTP_AUTH_TOKEN is empty', async () => {
    const { deps } = createDeps(tempDir, {
      HTTP_HOST: '0.0.0.0',
      MCP_HTTP_AUTH_TOKEN: '',
    });

    await expect(startHttpServer(deps)).rejects.toThrow(ConfigurationError);
  });

  it('enforces /health 200, Host header DNS-rebinding rejection (403), and Bearer auth (401) on /mcp', async () => {
    const { deps } = createDeps(tempDir);
    const app = await createHttpServer(deps);

    // /health with allowed Host returns 200
    const healthRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { host: '127.0.0.1:8000' },
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json<{ status: string; service: string }>()).toMatchObject({
      status: 'ok',
      service: 'instagram-mcp',
    });

    // Disallowed Host header rejected with 403 (DNS rebinding protection)
    const rebindRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { host: 'evil.attacker.example:8000' },
    });
    expect(rebindRes.statusCode).toBe(403);

    // Disallowed Origin header rejected with 403 (strict CORS)
    const badOriginRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        host: '127.0.0.1:8000',
        origin: 'https://evil.attacker.example',
      },
    });
    expect(badOriginRes.statusCode).toBe(403);

    // Missing Bearer token on /mcp rejected with 401
    const noAuthRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { host: '127.0.0.1:8000', 'content-type': 'application/json' },
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(noAuthRes.statusCode).toBe(401);

    // Wrong Bearer token on /mcp rejected with 401
    const wrongAuthRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        host: '127.0.0.1:8000',
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token',
      },
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(wrongAuthRes.statusCode).toBe(401);

    await app.close();
  });

  it('handles a valid MCP initialize POST over Streamable HTTP /mcp', async () => {
    const { deps } = createDeps(tempDir);
    deps.config.http.port = 0; // Ephemeral loopback port for isolated test
    const running = await startHttpServer(deps);

    try {
      const address = running.app.server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer test-mcp-bearer-token-999',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'vitest-http-client', version: '1.0.0' },
          },
        }),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('mcp-session-id')).toBeTruthy();

      const bodyText = await response.text();
      expect(bodyText).toContain('instagram-mcp');
    } finally {
      await running.close();
    }
  });
});
