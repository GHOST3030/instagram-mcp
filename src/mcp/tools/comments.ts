import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getComments, hideComment, replyToComment } from '../../api/index.js';
import { evaluateWriteApproval, writeApprovalFields } from '../../utils/approval.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerCommentTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_get_comments',
    'List comments and nested replies on an Instagram media item. Read-only.',
    {
      media_id: z.string().min(1).describe('The Instagram media ID to retrieve comments for.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of comments to return (1-100).'),
      after: z
        .string()
        .min(1)
        .optional()
        .describe('Pagination cursor returned from a previous instagram_get_comments call.'),
    },
    async (args) => {
      try {
        const result = await getComments(deps.apiClient, args.media_id, {
          limit: args.limit,
          after: args.after,
        });
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_comments');

  server.tool(
    'instagram_reply_to_comment',
    'Post a public reply to an existing Instagram comment. WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      comment_id: z.string().min(1).describe('The Instagram comment ID to reply to.'),
      message: z.string().min(1).max(2200).describe('The reply text to post.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const decision = evaluateWriteApproval(
          'instagram_reply_to_comment',
          args,
          {
            comment_id: args.comment_id,
            message: args.message,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const result = await replyToComment(deps.apiClient, args.comment_id, args.message);
        return jsonToolResult({ status: 'replied', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_reply_to_comment');

  server.tool(
    'instagram_hide_comment',
    'Hide or unhide an Instagram comment. WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      comment_id: z.string().min(1).describe('The Instagram comment ID to moderate.'),
      hide: z
        .boolean()
        .default(true)
        .describe('Set to true to hide the comment, or false to unhide it.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const decision = evaluateWriteApproval(
          'instagram_hide_comment',
          args,
          {
            comment_id: args.comment_id,
            hide: args.hide,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const result = await hideComment(deps.apiClient, args.comment_id, args.hide);
        return jsonToolResult({ status: args.hide ? 'hidden' : 'unhidden', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_hide_comment');

  return registered;
}
