import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  getContentPublishingLimit,
  getPublishingStatus,
  publishCarousel,
  publishImage,
  publishReel,
  publishVideo,
} from '../../api/index.js';
import { evaluateWriteApproval, writeApprovalFields } from '../../utils/approval.js';
import { assertPublicHttpsUrl } from '../../utils/security.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerPublishingTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_publish_image',
    'Publish an image post to Instagram from a public HTTPS image URL. WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      image_url: z
        .string()
        .url()
        .describe('Publicly reachable HTTPS URL of the image to publish.'),
      caption: z.string().max(2200).optional().describe('Optional post caption (max 2200 chars).'),
      alt_text: z.string().max(1000).optional().describe('Optional accessibility alt text.'),
      location_id: z.string().min(1).optional().describe('Optional Meta location page ID.'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account.'),
      wait_for_ready: z
        .boolean()
        .default(true)
        .describe('Whether to poll container status until FINISHED before publishing.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const validatedUrl = assertPublicHttpsUrl(args.image_url, 'image_url').toString();
        const decision = evaluateWriteApproval(
          'instagram_publish_image',
          args,
          {
            user_id: args.user_id ?? '(authenticated account)',
            image_url: validatedUrl,
            caption: args.caption ?? null,
            alt_text: args.alt_text ?? null,
            location_id: args.location_id ?? null,
            wait_for_ready: args.wait_for_ready,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await publishImage(deps.apiClient, userId, {
          imageUrl: validatedUrl,
          caption: args.caption,
          altText: args.alt_text,
          locationId: args.location_id,
          waitForReady: args.wait_for_ready,
        });
        return jsonToolResult({ status: 'published', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_publish_image');

  server.tool(
    'instagram_publish_video',
    'Publish a video to Instagram from a public HTTPS video URL (uses REELS media_type by default per Meta v22.0+). WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      video_url: z
        .string()
        .url()
        .describe('Publicly reachable HTTPS URL of the video to publish.'),
      caption: z.string().max(2200).optional().describe('Optional caption (max 2200 chars).'),
      thumb_offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Optional thumbnail offset in milliseconds.'),
      location_id: z.string().min(1).optional().describe('Optional Meta location page ID.'),
      media_type: z
        .enum(['REELS', 'VIDEO'])
        .default('REELS')
        .describe('Container media_type. Defaults to REELS (recommended by Meta).'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account.'),
      wait_for_ready: z
        .boolean()
        .default(true)
        .describe('Whether to poll container status until FINISHED before publishing.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const validatedUrl = assertPublicHttpsUrl(args.video_url, 'video_url').toString();
        const decision = evaluateWriteApproval(
          'instagram_publish_video',
          args,
          {
            user_id: args.user_id ?? '(authenticated account)',
            video_url: validatedUrl,
            media_type: args.media_type,
            caption: args.caption ?? null,
            thumb_offset: args.thumb_offset ?? null,
            location_id: args.location_id ?? null,
            wait_for_ready: args.wait_for_ready,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await publishVideo(deps.apiClient, userId, {
          videoUrl: validatedUrl,
          caption: args.caption,
          thumbOffset: args.thumb_offset,
          locationId: args.location_id,
          mediaType: args.media_type,
          waitForReady: args.wait_for_ready,
        });
        return jsonToolResult({ status: 'published', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_publish_video');

  server.tool(
    'instagram_publish_reel',
    'Publish an Instagram Reel from a public HTTPS video URL. WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      video_url: z
        .string()
        .url()
        .describe('Publicly reachable HTTPS URL of the Reel video.'),
      caption: z.string().max(2200).optional().describe('Optional Reel caption (max 2200 chars).'),
      cover_url: z
        .string()
        .url()
        .optional()
        .describe('Optional public HTTPS URL for a custom Reel cover image.'),
      share_to_feed: z
        .boolean()
        .default(true)
        .describe('Whether to also share the Reel to the main profile feed.'),
      thumb_offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Optional thumbnail offset in milliseconds.'),
      audio_name: z.string().max(200).optional().describe('Optional custom audio track name.'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account.'),
      wait_for_ready: z
        .boolean()
        .default(true)
        .describe('Whether to poll container status until FINISHED before publishing.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const validatedVideoUrl = assertPublicHttpsUrl(args.video_url, 'video_url').toString();
        const validatedCoverUrl = args.cover_url
          ? assertPublicHttpsUrl(args.cover_url, 'cover_url').toString()
          : undefined;

        const decision = evaluateWriteApproval(
          'instagram_publish_reel',
          args,
          {
            user_id: args.user_id ?? '(authenticated account)',
            video_url: validatedVideoUrl,
            cover_url: validatedCoverUrl ?? null,
            caption: args.caption ?? null,
            share_to_feed: args.share_to_feed,
            thumb_offset: args.thumb_offset ?? null,
            audio_name: args.audio_name ?? null,
            wait_for_ready: args.wait_for_ready,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await publishReel(deps.apiClient, userId, {
          videoUrl: validatedVideoUrl,
          caption: args.caption,
          coverUrl: validatedCoverUrl,
          shareToFeed: args.share_to_feed,
          thumbOffset: args.thumb_offset,
          audioName: args.audio_name,
          waitForReady: args.wait_for_ready,
        });
        return jsonToolResult({ status: 'published', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_publish_reel');

  server.tool(
    'instagram_publish_carousel',
    'Publish an Instagram carousel post (2 to 10 images/videos from public HTTPS URLs). WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      items: z
        .array(
          z.object({
            image_url: z.string().url().optional().describe('Public HTTPS image URL for this slide.'),
            video_url: z.string().url().optional().describe('Public HTTPS video URL for this slide.'),
            alt_text: z.string().max(1000).optional().describe('Optional alt text for image slides.'),
          }),
        )
        .min(2)
        .max(10)
        .describe('Between 2 and 10 carousel items, each with either image_url or video_url.'),
      caption: z
        .string()
        .max(2200)
        .optional()
        .describe('Optional carousel caption (max 2200 chars).'),
      location_id: z.string().min(1).optional().describe('Optional Meta location page ID.'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID. Defaults to the authenticated account.'),
      wait_for_ready: z
        .boolean()
        .default(true)
        .describe('Whether to poll container status until FINISHED before publishing.'),
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const validatedItems = args.items.map((item, idx) => ({
          ...(item.image_url
            ? { imageUrl: assertPublicHttpsUrl(item.image_url, `items[${idx}].image_url`).toString() }
            : {}),
          ...(item.video_url
            ? { videoUrl: assertPublicHttpsUrl(item.video_url, `items[${idx}].video_url`).toString() }
            : {}),
          ...(item.alt_text !== undefined ? { altText: item.alt_text } : {}),
        }));

        const decision = evaluateWriteApproval(
          'instagram_publish_carousel',
          args,
          {
            user_id: args.user_id ?? '(authenticated account)',
            item_count: validatedItems.length,
            items: validatedItems,
            caption: args.caption ?? null,
            location_id: args.location_id ?? null,
            wait_for_ready: args.wait_for_ready,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const userId = args.user_id ?? (await deps.tokenManager.getUserId());
        const result = await publishCarousel(deps.apiClient, userId, {
          items: validatedItems,
          caption: args.caption,
          locationId: args.location_id,
          waitForReady: args.wait_for_ready,
        });
        return jsonToolResult({ status: 'published', ...result });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_publish_carousel');

  server.tool(
    'instagram_get_publishing_status',
    'Check the processing status of a media container (by creation_id) and optionally inspect the account content publishing quota. Read-only.',
    {
      creation_id: z
        .string()
        .min(1)
        .optional()
        .describe('Media container creation ID to check processing status for.'),
      include_quota: z
        .boolean()
        .default(false)
        .describe('If true, also fetches the account content_publishing_limit quota usage.'),
      user_id: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Instagram user ID when include_quota=true.'),
    },
    async (args) => {
      try {
        if (!args.creation_id && !args.include_quota) {
          const userId = args.user_id ?? (await deps.tokenManager.getUserId());
          const quota = await getContentPublishingLimit(deps.apiClient, userId);
          return jsonToolResult({ publishing_limit: quota });
        }

        const payload: Record<string, unknown> = {};
        if (args.creation_id) {
          payload['container'] = await getPublishingStatus(deps.apiClient, args.creation_id);
        }
        if (args.include_quota) {
          const userId = args.user_id ?? (await deps.tokenManager.getUserId());
          payload['publishing_limit'] = await getContentPublishingLimit(deps.apiClient, userId);
        }
        return jsonToolResult(payload);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_publishing_status');

  return registered;
}
