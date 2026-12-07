import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { InstagramApiClient } from '../../api/client.js';
import type { InstagramOAuthService, TokenManager } from '../../auth/index.js';
import type { AppConfig } from '../../config/env.js';
import { formatErrorForMcp } from '../../utils/errors.js';
import type { WebhookRegistry } from '../../webhooks/instagram-webhook.js';
import { registerAccountTools } from './account.js';
import { registerAnalyticsTools } from './analytics.js';
import { registerAuthTools } from './auth.js';
import { registerCommentTools } from './comments.js';
import { registerMessagingTools } from './messaging.js';
import { registerPublishingTools } from './publishing.js';
import { registerWebhookTools } from './webhooks.js';

export interface McpToolDependencies {
  config: AppConfig;
  apiClient: InstagramApiClient;
  oauthService: InstagramOAuthService;
  tokenManager: TokenManager;
  webhookRegistry: WebhookRegistry;
}

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpToolResult {
  [key: string]: unknown;
  content: McpTextContent[];
  isError?: boolean;
}

export function jsonToolResult(data: unknown): McpToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errorToolResult(error: unknown): McpToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(formatErrorForMcp(error), null, 2),
      },
    ],
  };
}

export function registerAllTools(server: McpServer, deps: McpToolDependencies): string[] {
  return [
    ...registerAccountTools(server, deps),
    ...registerPublishingTools(server, deps),
    ...registerCommentTools(server, deps),
    ...registerMessagingTools(server, deps),
    ...registerAnalyticsTools(server, deps),
    ...registerAuthTools(server, deps),
    ...registerWebhookTools(server, deps),
  ];
}
