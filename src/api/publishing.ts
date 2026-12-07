import { InstagramApiError, ValidationError } from '../utils/errors.js';
import { assertPublicHttpsUrl, assertSafeGraphId } from '../utils/security.js';
import type { InstagramApiClient } from './client.js';

export interface ContainerCreationResult {
  id: string;
}

export interface PublishResult {
  id: string;
}

export type PublishingStatusCode =
  | 'EXPIRED'
  | 'ERROR'
  | 'FINISHED'
  | 'IN_PROGRESS'
  | 'PUBLISHED'
  | string;

export interface PublishingStatusResult {
  id: string;
  status?: string;
  status_code?: PublishingStatusCode;
}

export interface ContentPublishingLimitEntry {
  config?: {
    quota_total?: number;
    quota_duration?: number;
  };
  quota_usage?: number;
}

export interface ContentPublishingLimitResult {
  data: ContentPublishingLimitEntry[];
}

export interface CreateImageContainerInput {
  imageUrl: string;
  caption?: string;
  altText?: string;
  locationId?: string;
}

export interface CreateVideoContainerInput {
  videoUrl: string;
  caption?: string;
  thumbOffset?: number;
  locationId?: string;
  /**
   * Instagram Graph API deprecated standalone Feed `VIDEO` publishing in favor of `REELS`.
   * Defaults to `'REELS'`. Specify `'VIDEO'` only when explicitly required for legacy compatibility.
   */
  mediaType?: 'REELS' | 'VIDEO';
}

export interface CreateReelContainerInput {
  videoUrl: string;
  caption?: string;
  coverUrl?: string;
  shareToFeed?: boolean;
  thumbOffset?: number;
  audioName?: string;
}

export interface CreateCarouselItemInput {
  imageUrl?: string;
  videoUrl?: string;
  altText?: string;
}

export interface CreateCarouselContainerInput {
  childrenIds: string[];
  caption?: string;
  locationId?: string;
}

export interface WaitForReadyOptions {
  maxAttempts?: number;
  pollIntervalMs?: number;
}

export interface PublishWithPollingOptions {
  waitForReady?: boolean;
  pollOptions?: WaitForReadyOptions;
}

export interface FullPublishResult {
  creationId: string;
  mediaId: string;
  status?: PublishingStatusResult;
}

const DEFAULT_POLL_ATTEMPTS = 15;
const MAX_POLL_ATTEMPTS = 30;
const DEFAULT_POLL_INTERVAL_MS = 2000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Step 1: Creates an image media container via `POST /{userId}/media`.
 */
export async function createImageContainer(
  client: InstagramApiClient,
  userId: string,
  input: CreateImageContainerInput,
): Promise<ContainerCreationResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const validatedUrl = assertPublicHttpsUrl(input.imageUrl, 'imageUrl');

  const body: Record<string, unknown> = {
    image_url: validatedUrl.toString(),
  };

  if (input.caption !== undefined) {
    body['caption'] = input.caption;
  }
  if (input.altText !== undefined) {
    body['alt_text'] = input.altText;
  }
  if (input.locationId !== undefined) {
    body['location_id'] = assertSafeGraphId(input.locationId, 'locationId');
  }

  return client.post<ContainerCreationResult>(`/${safeUserId}/media`, body);
}

/**
 * Step 1: Creates a video media container via `POST /{userId}/media`.
 *
 * NOTE: Meta deprecated standalone Feed `VIDEO` publishing on the Instagram Graph API
 * in favor of `REELS`. This function defaults `media_type` to `'REELS'` so video
 * uploads succeed on current Graph API versions (v22.0+), while allowing `'VIDEO'`
 * if explicitly requested.
 */
export async function createVideoContainer(
  client: InstagramApiClient,
  userId: string,
  input: CreateVideoContainerInput,
): Promise<ContainerCreationResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const validatedUrl = assertPublicHttpsUrl(input.videoUrl, 'videoUrl');

  const body: Record<string, unknown> = {
    media_type: input.mediaType ?? 'REELS',
    video_url: validatedUrl.toString(),
  };

  if (input.caption !== undefined) {
    body['caption'] = input.caption;
  }
  if (input.thumbOffset !== undefined) {
    body['thumb_offset'] = input.thumbOffset;
  }
  if (input.locationId !== undefined) {
    body['location_id'] = assertSafeGraphId(input.locationId, 'locationId');
  }

  return client.post<ContainerCreationResult>(`/${safeUserId}/media`, body);
}

/**
 * Step 1: Creates a Reel media container (`media_type: 'REELS'`) via `POST /{userId}/media`.
 */
export async function createReelContainer(
  client: InstagramApiClient,
  userId: string,
  input: CreateReelContainerInput,
): Promise<ContainerCreationResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const validatedVideoUrl = assertPublicHttpsUrl(input.videoUrl, 'videoUrl');

  const body: Record<string, unknown> = {
    media_type: 'REELS',
    video_url: validatedVideoUrl.toString(),
  };

  if (input.caption !== undefined) {
    body['caption'] = input.caption;
  }
  if (input.coverUrl !== undefined) {
    body['cover_url'] = assertPublicHttpsUrl(input.coverUrl, 'coverUrl').toString();
  }
  if (input.shareToFeed !== undefined) {
    body['share_to_feed'] = input.shareToFeed;
  }
  if (input.thumbOffset !== undefined) {
    body['thumb_offset'] = input.thumbOffset;
  }
  if (input.audioName !== undefined) {
    body['audio_name'] = input.audioName;
  }

  return client.post<ContainerCreationResult>(`/${safeUserId}/media`, body);
}

/**
 * Step 1a (Carousel): Creates an individual carousel item container (`is_carousel_item: true`).
 * Exactly one of `imageUrl` or `videoUrl` must be provided.
 */
export async function createCarouselItemContainer(
  client: InstagramApiClient,
  userId: string,
  input: CreateCarouselItemInput,
): Promise<ContainerCreationResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const hasImage = typeof input.imageUrl === 'string' && input.imageUrl.length > 0;
  const hasVideo = typeof input.videoUrl === 'string' && input.videoUrl.length > 0;

  if (hasImage === hasVideo) {
    throw new ValidationError(
      'Carousel item must specify exactly one of imageUrl or videoUrl.',
    );
  }

  const body: Record<string, unknown> = {
    is_carousel_item: true,
  };

  if (hasImage && input.imageUrl) {
    body['image_url'] = assertPublicHttpsUrl(input.imageUrl, 'imageUrl').toString();
    if (input.altText !== undefined) {
      body['alt_text'] = input.altText;
    }
  } else if (hasVideo && input.videoUrl) {
    body['media_type'] = 'VIDEO';
    body['video_url'] = assertPublicHttpsUrl(input.videoUrl, 'videoUrl').toString();
  }

  return client.post<ContainerCreationResult>(`/${safeUserId}/media`, body);
}

/**
 * Step 1b (Carousel): Creates a parent carousel container (`media_type: 'CAROUSEL'`)
 * referencing 2 to 10 child container IDs.
 */
export async function createCarouselContainer(
  client: InstagramApiClient,
  userId: string,
  input: CreateCarouselContainerInput,
): Promise<ContainerCreationResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');

  if (input.childrenIds.length < 2 || input.childrenIds.length > 10) {
    throw new ValidationError(
      'Instagram carousels require between 2 and 10 child media containers.',
      { count: input.childrenIds.length },
    );
  }

  const safeChildren = input.childrenIds.map((childId, index) =>
    assertSafeGraphId(childId, `childrenIds[${index}]`),
  );

  const body: Record<string, unknown> = {
    media_type: 'CAROUSEL',
    children: safeChildren.join(','),
  };

  if (input.caption !== undefined) {
    body['caption'] = input.caption;
  }
  if (input.locationId !== undefined) {
    body['location_id'] = assertSafeGraphId(input.locationId, 'locationId');
  }

  return client.post<ContainerCreationResult>(`/${safeUserId}/media`, body);
}

/**
 * Step 2: Publishes a previously created media container via `POST /{userId}/media_publish`.
 */
export async function publishContainer(
  client: InstagramApiClient,
  userId: string,
  creationId: string,
): Promise<PublishResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');
  const safeCreationId = assertSafeGraphId(creationId, 'creationId');

  return client.post<PublishResult>(`/${safeUserId}/media_publish`, {
    creation_id: safeCreationId,
  });
}

/**
 * Checks container processing status (`GET /{creationId}?fields=id,status,status_code`).
 */
export async function getPublishingStatus(
  client: InstagramApiClient,
  creationId: string,
): Promise<PublishingStatusResult> {
  const safeCreationId = assertSafeGraphId(creationId, 'creationId');

  return client.get<PublishingStatusResult>(`/${safeCreationId}`, {
    fields: 'id,status,status_code',
  });
}

/**
 * Retrieves the account's current API content publishing quota (`GET /{userId}/content_publishing_limit`).
 */
export async function getContentPublishingLimit(
  client: InstagramApiClient,
  userId: string,
): Promise<ContentPublishingLimitResult> {
  const safeUserId = assertSafeGraphId(userId, 'userId');

  return client.get<ContentPublishingLimitResult>(
    `/${safeUserId}/content_publishing_limit`,
    {
      fields: 'config,quota_usage',
    },
  );
}

/**
 * Polls container processing status with bounded attempts until `FINISHED` or `PUBLISHED`.
 */
export async function waitForContainerReady(
  client: InstagramApiClient,
  creationId: string,
  options: WaitForReadyOptions = {},
): Promise<PublishingStatusResult> {
  const maxAttempts = Math.min(
    Math.max(options.maxAttempts ?? DEFAULT_POLL_ATTEMPTS, 1),
    MAX_POLL_ATTEMPTS,
  );
  const pollIntervalMs = Math.max(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, 250);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const status = await getPublishingStatus(client, creationId);
    const code = status.status_code?.toUpperCase();

    if (code === 'FINISHED' || code === 'PUBLISHED') {
      return status;
    }

    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new InstagramApiError(
        `Media container ${creationId} failed processing with status_code=${code}${status.status ? ` (${status.status})` : ''}.`,
        422,
      );
    }

    if (attempt < maxAttempts) {
      await sleep(pollIntervalMs);
    }
  }

  throw new InstagramApiError(
    `Media container ${creationId} did not finish processing after ${maxAttempts} polling attempts.`,
    504,
  );
}

/**
 * High-level helper: creates an image container, optionally waits until ready, and publishes it.
 */
export async function publishImage(
  client: InstagramApiClient,
  userId: string,
  input: CreateImageContainerInput & PublishWithPollingOptions,
): Promise<FullPublishResult> {
  const container = await createImageContainer(client, userId, input);
  let status: PublishingStatusResult | undefined;

  if (input.waitForReady) {
    status = await waitForContainerReady(client, container.id, input.pollOptions);
  }

  const published = await publishContainer(client, userId, container.id);
  return {
    creationId: container.id,
    mediaId: published.id,
    ...(status ? { status } : {}),
  };
}

/**
 * High-level helper: creates a video container (defaults to `REELS`), waits until ready by default, and publishes it.
 */
export async function publishVideo(
  client: InstagramApiClient,
  userId: string,
  input: CreateVideoContainerInput & PublishWithPollingOptions,
): Promise<FullPublishResult> {
  const container = await createVideoContainer(client, userId, input);
  const shouldWait = input.waitForReady ?? true;
  let status: PublishingStatusResult | undefined;

  if (shouldWait) {
    status = await waitForContainerReady(client, container.id, input.pollOptions);
  }

  const published = await publishContainer(client, userId, container.id);
  return {
    creationId: container.id,
    mediaId: published.id,
    ...(status ? { status } : {}),
  };
}

/**
 * High-level helper: creates a Reel container, waits until ready by default, and publishes it.
 */
export async function publishReel(
  client: InstagramApiClient,
  userId: string,
  input: CreateReelContainerInput & PublishWithPollingOptions,
): Promise<FullPublishResult> {
  const container = await createReelContainer(client, userId, input);
  const shouldWait = input.waitForReady ?? true;
  let status: PublishingStatusResult | undefined;

  if (shouldWait) {
    status = await waitForContainerReady(client, container.id, input.pollOptions);
  }

  const published = await publishContainer(client, userId, container.id);
  return {
    creationId: container.id,
    mediaId: published.id,
    ...(status ? { status } : {}),
  };
}

export interface PublishCarouselInput extends PublishWithPollingOptions {
  items: CreateCarouselItemInput[];
  caption?: string;
  locationId?: string;
}

/**
 * High-level helper: creates 2-10 carousel item containers, creates the parent carousel container,
 * optionally waits until ready, and publishes it.
 */
export async function publishCarousel(
  client: InstagramApiClient,
  userId: string,
  input: PublishCarouselInput,
): Promise<FullPublishResult & { childrenIds: string[] }> {
  if (input.items.length < 2 || input.items.length > 10) {
    throw new ValidationError(
      'Instagram carousels require between 2 and 10 items.',
      { count: input.items.length },
    );
  }

  const shouldWait = input.waitForReady ?? true;
  const childrenIds: string[] = [];

  for (const item of input.items) {
    const child = await createCarouselItemContainer(client, userId, item);
    if (shouldWait && item.videoUrl) {
      await waitForContainerReady(client, child.id, input.pollOptions);
    }
    childrenIds.push(child.id);
  }

  const carousel = await createCarouselContainer(client, userId, {
    childrenIds,
    caption: input.caption,
    locationId: input.locationId,
  });

  let status: PublishingStatusResult | undefined;
  if (shouldWait) {
    status = await waitForContainerReady(client, carousel.id, input.pollOptions);
  }

  const published = await publishContainer(client, userId, carousel.id);
  return {
    creationId: carousel.id,
    mediaId: published.id,
    childrenIds,
    ...(status ? { status } : {}),
  };
}
