#!/usr/bin/env node
import { loadConfig } from './config/env.js';
import { createLogger } from './utils/logger.js';
import { InstagramOAuthService, TokenManager, TokenStorage } from './auth/index.js';
import { InstagramApiClient } from './api/index.js';
import { WebhookRegistry } from './webhooks/instagram-webhook.js';
import { startStdioServer } from './mcp/transports/stdio.js';
import { startHttpServer } from './mcp/transports/http.js';
import type { McpToolDependencies } from './mcp/tools/index.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  const tokenStorage = new TokenStorage({
    filePath: config.tokenStorage.filePath,
    encryptionKey: config.tokenStorage.encryptionKey,
  });
  const oauthService = new InstagramOAuthService(config);
  const tokenManager = new TokenManager(tokenStorage, oauthService, config);
  const apiClient = new InstagramApiClient({
    config,
    getAccessToken: () => tokenManager.getValidAccessToken(),
  });
  const webhookRegistry = new WebhookRegistry(config);

  const deps: McpToolDependencies = {
    config,
    apiClient,
    oauthService,
    tokenManager,
    webhookRegistry,
  };

  let shutdownHandler: (() => Promise<void>) | undefined;

  if (config.transport === 'stdio') {
    const instance = await startStdioServer(deps);
    shutdownHandler = instance.close;
  } else if (config.transport === 'http' || config.transport === 'oauth') {
    const instance = await startHttpServer(deps);
    shutdownHandler = instance.close;
    logger.info(
      {
        transport: config.transport,
        host: config.http.host,
        port: config.http.port,
      },
      'Instagram MCP HTTP/OAuth server listening',
    );
  } else {
    throw new Error(`Unsupported MCP_TRANSPORT: ${String(config.transport)}`);
  }

  let shuttingDown = false;
  const handleSignal = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Received shutdown signal, closing Instagram MCP server');
    try {
      if (shutdownHandler) {
        await shutdownHandler();
      }
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void handleSignal('SIGINT');
  });
  process.on('SIGTERM', () => {
    void handleSignal('SIGTERM');
  });
}

main().catch((error: unknown) => {
  const logger = createLogger();
  logger.fatal({ err: error }, 'Fatal error starting Instagram MCP server');
  process.exit(1);
});
