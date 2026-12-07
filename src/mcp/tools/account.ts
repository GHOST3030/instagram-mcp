import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  getAccountInsights,
  getMedia,
  getMediaDetails,
  getProfile,
} from '../../api/index.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerAccountTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_get_profile',
    'Fetch the authenticated Instagram Professional account profile (username, bio, followers, media count, etc.). Read-only.',
    {
      fields: z
        .array(z.string().min(1))
        .optional()
        .describe('Optional list of Instagram profile fields to request.'),
    },
    async (args) => {
      try {
        const profile = await getProfile(deps.apiClient, args.fields);
        return jsonToolResult(profile);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_profile');

  server.tool(
    'instagram_get_media',
    'List recent Instagram media items (posts, reels, carousels) with cursor pagination. Read-only.',
    {
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account ("me").'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of media items to return (1-100).'),
      after: z
        .string()
        .min(1)
        .optional()
        .describe('Pagination cursor returned from a previous instagram_get_media call.'),
      fields: z
        .array(z.string().min(1))
        .optional()
        .describe('Optional list of media fields to request.'),
    },
    async (args) => {
      try {
        const result = await getMedia(deps.apiClient, {
          userId: args.user_id,
          limit: args.limit,
          after: args.after,
          fields: args.fields,
        });
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_media');

  server.tool(
    'instagram_get_media_details',
    'Fetch detailed metadata for a single Instagram media item by ID. Read-only.',
    {
      media_id: z.string().min(1).describe('The Instagram media ID to inspect.'),
      fields: z
        .array(z.string().min(1))
        .optional()
        .describe('Optional list of media fields to request.'),
    },
    async (args) => {
      try {
        const details = await getMediaDetails(deps.apiClient, args.media_id, args.fields);
        return jsonToolResult(details);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_media_details');

  server.tool(
    'instagram_get_account_insights',
    'Fetch account-level Instagram insights metrics (e.g. reach, views, accounts_engaged, total_interactions). Read-only.',
    {
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated user ID.'),
      metrics: z
        .array(z.string().min(1))
        .min(1)
        .default(['reach', 'views', 'accounts_engaged', 'total_interactions'])
        .describe('List of Instagram account insight metric names.'),
      period: z
        .enum(['day', 'week', 'days_28', 'lifetime'])
        .default('day')
        .describe('Aggregation period for the requested metrics.'),
      metric_type: z
        .enum(['total_value', 'time_series'])
        .optional()
        .describe('Optional Graph API metric_type ("total_value" or "time_series").'),
      since: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Optional Unix timestamp (seconds) for the start of the date range.'),
      until: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Optional Unix timestamp (seconds) for the end of the date range.'),
    },
    async (args) => {
      try {
        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const insights = await getAccountInsights(deps.apiClient, userId, {
          metrics: args.metrics,
          period: args.period,
          metricType: args.metric_type,
          since: args.since,
          until: args.until,
        });
        return jsonToolResult(insights);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_account_insights');

  return registered;
}
