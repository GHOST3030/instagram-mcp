import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getConversations, getMessages, sendMessage } from '../../api/index.js';
import { evaluateWriteApproval, writeApprovalFields } from '../../utils/approval.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerMessagingTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_get_conversations',
    'List Instagram Direct Message (DM) conversations for the authenticated professional account. Read-only.',
    {
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of conversations to return (1-100).'),
      after: z
        .string()
        .min(1)
        .optional()
        .describe('Pagination cursor returned from a previous instagram_get_conversations call.'),
    },
    async (args) => {
      try {
        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await getConversations(deps.apiClient, userId, {
          limit: args.limit,
          after: args.after,
        });
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_conversations');

  server.tool(
    'instagram_get_messages',
    'List messages inside an Instagram DM conversation by conversation ID. Read-only.',
    {
      conversation_id: z.string().min(1).describe('The Instagram conversation ID to read.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of messages to return (1-100).'),
      after: z
        .string()
        .min(1)
        .optional()
        .describe('Pagination cursor returned from a previous instagram_get_messages call.'),
    },
    async (args) => {
      try {
        const result = await getMessages(deps.apiClient, args.conversation_id, {
          limit: args.limit,
          after: args.after,
        });
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_messages');

  server.tool(
    'instagram_send_message',
    'Send a Direct Message (DM) to an Instagram-scoped recipient ID (subject to Meta 24-hour messaging window). WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      recipient_id: z
        .string()
        .min(1)
        .describe('Instagram-scoped recipient ID (IGSID) from an existing conversation.'),
      text: z.string().min(1).max(1000).describe('Text message content to send.'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional sender Instagram user ID. Defaults to the authenticated account.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const decision = evaluateWriteApproval(
          'instagram_send_message',
          args,
          {
            user_id: args.user_id ?? '(authenticated account)',
            recipient_id: args.recipient_id,
            text: args.text,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await sendMessage(deps.apiClient, userId, {
          recipientId: args.recipient_id,
          text: args.text,
        });
        return jsonToolResult({ status: 'sent', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_send_message');

  return registered;
}
