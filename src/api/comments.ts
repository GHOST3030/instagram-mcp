import { ValidationError } from '../utils/errors.js';
import { assertSafeGraphId } from '../utils/security.js';
import type { InstagramApiClient, PaginatedResponse } from './client.js';

export interface InstagramCommentReply {
  id: string;
  text?: string;
  username?: string;
  timestamp?: string;
}

export interface InstagramComment {
  id: string;
  text?: string;
  username?: string;
  timestamp?: string;
  like_count?: number;
  hidden?: boolean;
  replies?: {
    data: InstagramCommentReply[];
  };
}

export interface GetCommentsOptions {
  limit?: number;
  after?: string;
}

export interface ReplyCommentResult {
  id: string;
}

export interface HideCommentResult {
  success: boolean;
}

const DEFAULT_COMMENT_FIELDS =
  'id,text,username,timestamp,like_count,hidden,replies{id,text,username,timestamp}';

/**
 * Lists comments (and nested replies) on a media object via `GET /{mediaId}/comments`.
 * Requires `instagram_business_basic` and `instagram_business_manage_comments`.
 */
export async function getComments(
  client: InstagramApiClient,
  mediaId: string,
  options: GetCommentsOptions = {},
): Promise<PaginatedResponse<InstagramComment>> {
  const safeMediaId = assertSafeGraphId(mediaId, 'mediaId');

  return client.getPaginated<InstagramComment>(`/${safeMediaId}/comments`, {
    query: {
      fields: DEFAULT_COMMENT_FIELDS,
    },
    limit: options.limit,
    after: options.after,
  });
}

/**
 * Posts a reply to an existing Instagram comment via `POST /{commentId}/replies`.
 * Requires `instagram_business_manage_comments`.
 */
export async function replyToComment(
  client: InstagramApiClient,
  commentId: string,
  message: string,
): Promise<ReplyCommentResult> {
  const safeCommentId = assertSafeGraphId(commentId, 'commentId');
  const trimmedMessage = message.trim();
  if (trimmedMessage.length === 0) {
    throw new ValidationError('Comment reply message must not be empty.');
  }

  return client.post<ReplyCommentResult>(`/${safeCommentId}/replies`, {
    message: trimmedMessage,
  });
}

/**
 * Hides or unhides a comment via `POST /{commentId}` with `{ hide }`.
 * Requires `instagram_business_manage_comments`.
 */
export async function hideComment(
  client: InstagramApiClient,
  commentId: string,
  hide: boolean,
): Promise<HideCommentResult> {
  const safeCommentId = assertSafeGraphId(commentId, 'commentId');

  return client.post<HideCommentResult>(`/${safeCommentId}`, {
    hide,
  });
}
