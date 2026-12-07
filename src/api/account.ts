import type { InstagramApiClient } from './client.js';

export interface InstagramProfile {
  id: string;
  user_id?: string;
  username?: string;
  name?: string;
  account_type?: string;
  profile_picture_url?: string;
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
  biography?: string;
  website?: string;
}

export const DEFAULT_PROFILE_FIELDS = [
  'id',
  'user_id',
  'username',
  'name',
  'account_type',
  'profile_picture_url',
  'followers_count',
  'follows_count',
  'media_count',
  'biography',
  'website',
] as const;

/**
 * Fetches the authenticated Instagram professional account profile via `GET /me`.
 * Requires `instagram_business_basic` permission.
 */
export async function getProfile(
  client: InstagramApiClient,
  fields?: string[],
): Promise<InstagramProfile> {
  const requestedFields =
    fields && fields.length > 0 ? fields : [...DEFAULT_PROFILE_FIELDS];

  return client.get<InstagramProfile>('/me', {
    fields: requestedFields.join(','),
  });
}
