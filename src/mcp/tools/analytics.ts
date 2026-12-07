import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getEngagementSummary, getMediaInsights } from '../../api/index.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerAnalyticsTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_get_media_insights',
    'Fetch media-level Instagram insights (defaults to v22.0+ unified metrics: views, reach, likes, comments, saved, shares, total_interactions). Read-only.',
    {
      media_id: z.string().min(1).describe('The Instagram media ID to retrieve insights for.'),
      metrics: z
        .array(z.string().min(1))
        .optional()
        .describe(
          'Optional list of metric names. Defaults to views, reach, likes, comments, saved, shares, total_interactions.',
        ),
    },
    async (args) => {
      try {
        const result = await getMediaInsights(deps.apiClient, args.media_id, args.metrics);
        return jsonToolResult(result);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_media_insights');

  server.tool(
    'instagram_get_engagement_summary',
    'Compute an aggregate engagement summary (likes, comments, averages, engagement rate %, and top performing posts) across recent media. Read-only.',
    {
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account ("me").'),
      media_limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .default(25)
        .describe('Number of recent media posts to analyze (1-100, default 25).'),
    },
    async (args) => {
      try {
        const userId = args.user_id ?? 'me';
        const summary = await getEngagementSummary(deps.apiClient, userId, {
          mediaLimit: args.media_limit,
        });
        return jsonToolResult(summary);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_engagement_summary');

  return registered;
}
