import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerWebhookTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_get_webhook_status',
    'Inspect the Instagram webhook endpoint configuration status, received event count, and recent sanitized event types (never exposes PII or payloads). Read-only.',
    {},
    async () => {
      try {
        const status = deps.webhookRegistry.getStatus();
        return jsonToolResult(status);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_webhook_status');

  return registered;
}
