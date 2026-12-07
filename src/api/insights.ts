import { ValidationError } from '../utils/errors.js';
import { assertSafeGraphId } from '../utils/security.js';
import { getProfile } from './account.js';
import type { InstagramApiClient, QueryParams } from './client.js';
import { getMedia, type InstagramMediaItem } from './media.js';

export type InsightPeriod = 'day' | 'week' | 'days_28' | 'lifetime';
export type InsightMetricType = 'total_value' | 'time_series';

export interface InsightValueEntry {
  value: number | Record<string, number>;
  end_time?: string;
}

export interface InstagramInsightItem {
  id?: string;
  name: string;
  period?: string;
  title?: string;
  description?: string;
  values?: InsightValueEntry[];
  total_value?: {
    value?: number;
    breakdowns?: unknown[];
  };
}

export interface InstagramInsightsResponse {
  data: InstagramInsightItem[];
}

export interface GetAccountInsightsOptions {
  metrics: string[];
  period: InsightPeriod;
  metricType?: InsightMetricType;
  since?: number;
  until?: number;
}

export interface GetEngagementSummaryOptions {
  mediaLimit?: number;
}

export interface TopPerformingPost {
  id: string;
  mediaType?: string;
  timestamp?: string;
  permalink?: string;
  captionPreview?: string;
  likes: number;
  comments: number;
  engagement: number;
}

export interface EngagementSummary {
  userId: string;
  username?: string;
  followersCount: number | null;
  mediaCountAnalyzed: number;
  totalLikes: number;
  totalComments: number;
  totalEngagement: number;
  averageLikesPerPost: number;
  averageCommentsPerPost: number;
  averageEngagementPerPost: number;
  engagementRatePercent: number | null;
  topPerformingPosts: TopPerformingPost[];
}

export const DEFAULT_MEDIA_INSIGHT_METRICS = [
  'views',
  'reach',
  'likes',
  'comments',
  'saved',
  'shares',
  'total_interactions',
] as const;

/**
 * Fetches account-level insights via `GET /{userId}/insights`.
 * Requires `instagram_business_manage_insights`.
 */
export async function getAccountInsights(
  client: InstagramApiClient,
  userId: string,
  options: GetAccountInsightsOptions,
): Promise<InstagramInsightsResponse> {
  const safeUserId = assertSafeGraphId(userId, 'userId');

  const cleanedMetrics = options.metrics
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
  if (cleanedMetrics.length === 0) {
    throw new ValidationError('At least one insight metric must be specified.');
  }

  const query: QueryParams = {
    metric: cleanedMetrics.join(','),
    period: options.period,
  };

  if (options.metricType !== undefined) {
    query['metric_type'] = options.metricType;
  }
  if (options.since !== undefined) {
    query['since'] = options.since;
  }
  if (options.until !== undefined) {
    query['until'] = options.until;
  }

  return client.get<InstagramInsightsResponse>(`/${safeUserId}/insights`, query);
}

/**
 * Fetches media-level insights via `GET /{mediaId}/insights`.
 * Defaults to `views,reach,likes,comments,saved,shares,total_interactions` (v22.0+ unified metrics).
 * Requires `instagram_business_manage_insights`.
 */
export async function getMediaInsights(
  client: InstagramApiClient,
  mediaId: string,
  metrics?: string[],
): Promise<InstagramInsightsResponse> {
  const safeMediaId = assertSafeGraphId(mediaId, 'mediaId');
  const requestedMetrics =
    metrics && metrics.length > 0
      ? metrics.map((m) => m.trim()).filter((m) => m.length > 0)
      : [...DEFAULT_MEDIA_INSIGHT_METRICS];

  if (requestedMetrics.length === 0) {
    throw new ValidationError('At least one media insight metric must be specified.');
  }

  return client.get<InstagramInsightsResponse>(`/${safeMediaId}/insights`, {
    metric: requestedMetrics.join(','),
  });
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function toTopPost(item: InstagramMediaItem): TopPerformingPost {
  const likes = item.like_count ?? 0;
  const comments = item.comments_count ?? 0;
  const captionPreview = item.caption
    ? item.caption.length > 100
      ? `${item.caption.slice(0, 97)}...`
      : item.caption
    : undefined;

  return {
    id: item.id,
    ...(item.media_type ? { mediaType: item.media_type } : {}),
    ...(item.timestamp ? { timestamp: item.timestamp } : {}),
    ...(item.permalink ? { permalink: item.permalink } : {}),
    ...(captionPreview ? { captionPreview } : {}),
    likes,
    comments,
    engagement: likes + comments,
  };
}

/**
 * Computes an aggregate engagement summary across recent media combined with the account's
 * current follower count.
 */
export async function getEngagementSummary(
  client: InstagramApiClient,
  userId: string,
  options: GetEngagementSummaryOptions = {},
): Promise<EngagementSummary> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const limit = Math.min(Math.max(options.mediaLimit ?? 25, 1), 100);

  const [profile, mediaResponse] = await Promise.all([
    getProfile(client, ['id', 'username', 'followers_count']),
    getMedia(client, { userId: safeUserId, limit }),
  ]);

  const posts = mediaResponse.data;
  const mediaCountAnalyzed = posts.length;

  let totalLikes = 0;
  let totalComments = 0;

  for (const post of posts) {
    totalLikes += post.like_count ?? 0;
    totalComments += post.comments_count ?? 0;
  }

  const totalEngagement = totalLikes + totalComments;
  const averageLikesPerPost =
    mediaCountAnalyzed > 0 ? roundTwo(totalLikes / mediaCountAnalyzed) : 0;
  const averageCommentsPerPost =
    mediaCountAnalyzed > 0 ? roundTwo(totalComments / mediaCountAnalyzed) : 0;
  const averageEngagementPerPost =
    mediaCountAnalyzed > 0 ? roundTwo(totalEngagement / mediaCountAnalyzed) : 0;

  const followersCount =
    typeof profile.followers_count === 'number' ? profile.followers_count : null;

  const engagementRatePercent =
    followersCount !== null && followersCount > 0 && mediaCountAnalyzed > 0
      ? roundTwo((averageEngagementPerPost / followersCount) * 100)
      : null;

  const topPerformingPosts = posts
    .map(toTopPost)
    .sort((a, b) => b.engagement - a.engagement)
    .slice(0, 5);

  return {
    userId: safeUserId === 'me' ? profile.id : safeUserId,
    ...(profile.username ? { username: profile.username } : {}),
    followersCount,
    mediaCountAnalyzed,
    totalLikes,
    totalComments,
    totalEngagement,
    averageLikesPerPost,
    averageCommentsPerPost,
    averageEngagementPerPost,
    engagementRatePercent,
    topPerformingPosts,
  };
}
