import { ValidationError } from '../utils/errors.js';
import { assertSafeGraphId } from '../utils/security.js';
import type { InstagramApiClient, PaginatedResponse } from './client.js';

export interface InstagramParticipant {
  id: string;
  username?: string;
  name?: string;
}

export interface InstagramConversation {
  id: string;
  updated_time?: string;
  participants?: {
    data: InstagramParticipant[];
  };
}

export interface InstagramMessageAttachment {
  id?: string;
  mime_type?: string;
  name?: string;
  size?: number;
  image_data?: {
    url?: string;
    width?: number;
    height?: number;
  };
  video_data?: {
    url?: string;
    width?: number;
    height?: number;
  };
}

export interface InstagramMessage {
  id: string;
  created_time?: string;
  from?: InstagramParticipant;
  to?: {
    data: InstagramParticipant[];
  };
  message?: string;
  attachments?: {
    data: InstagramMessageAttachment[];
  };
}

export interface GetConversationsOptions {
  limit?: number;
  after?: string;
  platform?: string;
}

export interface GetMessagesOptions {
  limit?: number;
  after?: string;
}

export interface SendMessageInput {
  recipientId: string;
  text: string;
}

export interface SendMessageResult {
  recipient_id?: string;
  message_id?: string;
}

/**
 * Lists Instagram DM conversations via `GET /{userId}/conversations?platform=instagram`.
 * Requires `instagram_business_manage_messages`.
 */
export async function getConversations(
  client: InstagramApiClient,
  userId: string,
  options: GetConversationsOptions = {},
): Promise<PaginatedResponse<InstagramConversation>> {
  const safeUserId = assertSafeGraphId(userId, 'userId');

  return client.getPaginated<InstagramConversation>(`/${safeUserId}/conversations`, {
    query: {
      platform: options.platform ?? 'instagram',
      fields: 'id,updated_time,participants',
    },
    limit: options.limit,
    after: options.after,
  });
}

/**
 * Lists messages within an Instagram DM conversation via `GET /{conversationId}/messages`.
 * Requires `instagram_business_manage_messages`.
 */
export async function getMessages(
  client: InstagramApiClient,
  conversationId: string,
  options: GetMessagesOptions = {},
): Promise<PaginatedResponse<InstagramMessage>> {
  const safeConversationId = assertSafeGraphId(conversationId, 'conversationId');

  return client.getPaginated<InstagramMessage>(`/${safeConversationId}/messages`, {
    query: {
      fields: 'id,created_time,from,to,message,attachments',
    },
    limit: options.limit,
    after: options.after,
  });
}

/**
 * Sends a text direct message to an Instagram-scoped recipient ID via `POST /{userId}/messages`.
 * Subject to Meta's 24-hour standard messaging window after the user's last inbound message.
 * Requires `instagram_business_manage_messages`.
 */
export async function sendMessage(
  client: InstagramApiClient,
  userId: string,
  input: SendMessageInput,
): Promise<SendMessageResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const safeRecipientId = assertSafeGraphId(input.recipientId, 'recipientId');
  const trimmedText = input.text.trim();

  if (trimmedText.length === 0) {
    throw new ValidationError('Message text must not be empty.');
  }

  return client.post<SendMessageResult>(`/${safeUserId}/messages`, {
    recipient: { id: safeRecipientId },
    message: { text: trimmedText },
  });
}
