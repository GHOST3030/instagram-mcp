import { assertSafeGraphId } from '../utils/security.js';
import type { InstagramApiClient, PaginatedResponse } from './client.js';

export interface InstagramMediaChild {
  id: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
}

export interface InstagramMediaItem {
  id: string;
  caption?: string;
  media_type?: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | string;
  media_product_type?: 'AD' | 'FEED' | 'STORY' | 'REELS' | string;
  media_url?: string;
  permalink?: string;
  thumbnail_url?: string;
  timestamp?: string;
  username?: string;
  like_count?: number;
  comments_count?: number;
  is_comment_enabled?: boolean;
  children?: {
    data: InstagramMediaChild[];
  };
}

export interface GetMediaOptions {
  userId?: string;
  limit?: number;
  after?: string;
  fields?: string[];
}

export const DEFAULT_MEDIA_FIELDS = [
  'id',
  'caption',
  'media_type',
  'media_product_type',
  'media_url',
  'permalink',
  'thumbnail_url',
  'timestamp',
  'username',
  'like_count',
  'comments_count',
] as const;

/**
 * Lists recent media objects for the authenticated account (`me`) or a specific IG user ID.
 * Requires `instagram_business_basic` permission.
 */
export async function getMedia(
  client: InstagramApiClient,
  options: GetMediaOptions = {},
): Promise<PaginatedResponse<InstagramMediaItem>> {
  const targetUser = options.userId
    ? assertSafeGraphId(options.userId, 'userId')
    : 'me';
  const requestedFields =
    options.fields && options.fields.length > 0
      ? options.fields
      : [...DEFAULT_MEDIA_FIELDS];

  return client.getPaginated<InstagramMediaItem>(`/${targetUser}/media`, {
    query: {
      fields: requestedFields.join(','),
    },
    limit: options.limit,
    after: options.after,
  });
}

/**
 * Fetches detailed metadata for a single Instagram media object by ID.
 * Validates `mediaId` against path traversal/injection via `assertSafeGraphId`.
 */
export async function getMediaDetails(
  client: InstagramApiClient,
  mediaId: string,
  fields?: string[],
): Promise<InstagramMediaItem> {
  const safeMediaId = assertSafeGraphId(mediaId, 'mediaId');
  const requestedFields =
    fields && fields.length > 0 ? fields : [...DEFAULT_MEDIA_FIELDS];

  return client.get<InstagramMediaItem>(`/${safeMediaId}`, {
    fields: requestedFields.join(','),
  });
}
