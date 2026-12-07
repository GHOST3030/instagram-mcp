import { describe, expect, it, vi } from 'vitest';
import {
  getAccountInsights,
  getComments,
  getConversations,
  getEngagementSummary,
  getMedia,
  getMediaDetails,
  getMediaInsights,
  getMessages,
  getProfile,
  hideComment,
  InstagramApiClient,
  publishCarousel,
  publishImage,
  replyToComment,
  sendMessage,
} from '../src/api/index.js';
import { loadConfig, type AppConfig } from '../src/config/env.js';
import {
  InstagramApiError,
  RateLimitError,
  SecurityError,
  TokenExpiredError,
  ValidationError,
} from '../src/utils/errors.js';
import { assertPublicHttpsUrl, assertSafeGraphId } from '../src/utils/security.js';

function createTestConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INSTAGRAM_API_TIMEOUT_MS: '1000',
    INSTAGRAM_API_MAX_RETRIES: '1',
    ...overrides,
  });
}

function makeJsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('InstagramApiClient', () => {
  it('sends Bearer token in Authorization header and never puts access_token in URL', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ id: '17841400001234567', username: 'brand_account' }),
    );
    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'IG_BEARER_SECRET_TOKEN',
      fetchFn: mockFetch,
    });

    const result = await client.get<{ id: string }>('/me', {
      fields: 'id,username',
      access_token: 'SHOULD_BE_STRIPPED',
    });

    expect(result.id).toBe('17841400001234567');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe('https://graph.instagram.com/v22.0/me?fields=id%2Cusername');
    expect(String(url)).not.toContain('access_token');
    expect(String(url)).not.toContain('IG_BEARER_SECRET_TOKEN');
    expect((init?.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer IG_BEARER_SECRET_TOKEN',
    );
  });

  it('maps Meta error code 190 to TokenExpiredError', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse(
        {
          error: {
            message: 'Error validating access token: Session has expired',
            type: 'OAuthException',
            code: 190,
            error_subcode: 463,
            fbtrace_id: 'trace-190',
          },
        },
        401,
      ),
    );
    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'EXPIRED_TOKEN',
      fetchFn: mockFetch,
    });

    await expect(client.get('/me')).rejects.toThrow(TokenExpiredError);
  });

  it('maps HTTP 429 and Meta code 4 to RateLimitError', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse(
          { error: { message: 'Application request limit reached', code: 4 } },
          400,
          { 'retry-after': '60' },
        ),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { message: 'Too many requests' } }, 429, {
          'retry-after': '30',
        }),
      );

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'VALID_TOKEN',
      fetchFn: mockFetch,
    });

    await expect(client.get('/me')).rejects.toThrow(RateLimitError);
    await expect(client.get('/me')).rejects.toThrow(RateLimitError);
  });

  it('maps non-retryable Meta 4xx errors to InstagramApiError with metadata', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse(
        {
          error: {
            message: 'Unsupported get request.',
            type: 'IGApiException',
            code: 100,
            error_subcode: 33,
            fbtrace_id: 'trace-100',
          },
        },
        400,
      ),
    );

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'VALID_TOKEN',
      fetchFn: mockFetch,
    });

    try {
      await client.get('/12345');
      expect.unreachable('Expected InstagramApiError to be thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(InstagramApiError);
      const apiErr = error as InstagramApiError;
      expect(apiErr.statusCode).toBe(400);
      expect(apiErr.metaCode).toBe(100);
      expect(apiErr.metaSubcode).toBe(33);
      expect(apiErr.fbtraceId).toBe('trace-100');
    }
  });

  it('retries transient 5xx responses and succeeds when subsequent attempt returns 200', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Internal Error' } }, 502))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'recovered-123' }, 200));

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '1' }),
      getAccessToken: async () => 'VALID_TOKEN',
      fetchFn: mockFetch,
    });

    const result = await client.get<{ id: string }>('/me');
    expect(result.id).toBe('recovered-123');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('handles request timeouts cleanly with InstagramApiError (504)', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';

    const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(abortError);
    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0', INSTAGRAM_API_TIMEOUT_MS: '1000' }),
      getAccessToken: async () => 'VALID_TOKEN',
      fetchFn: mockFetch,
    });

    await expect(client.get('/me')).rejects.toMatchObject({
      name: 'InstagramApiError',
      statusCode: 504,
    });
  });

  it('sanitizes access_token from paging.next and paging.previous URLs', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        data: [{ id: 'media_1' }],
        paging: {
          cursors: { before: 'CUR_BEFORE', after: 'CUR_AFTER' },
          next: 'https://graph.instagram.com/v22.0/me/media?limit=10&access_token=LEAKED_TOKEN&after=CUR_AFTER',
          previous:
            'https://graph.instagram.com/v22.0/me/media?limit=10&access_token=LEAKED_TOKEN&before=CUR_BEFORE',
        },
      }),
    );

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'VALID_TOKEN',
      fetchFn: mockFetch,
    });

    const page = await client.getPaginated<{ id: string }>('/me/media', {
      limit: 10,
      after: 'PREV_CURSOR',
    });

    expect(page.data).toEqual([{ id: 'media_1' }]);
    expect(page.paging?.cursors?.after).toBe('CUR_AFTER');
    expect(page.paging?.next).toBeDefined();
    expect(page.paging?.next).not.toContain('access_token');
    expect(page.paging?.next).not.toContain('LEAKED_TOKEN');
    expect(page.paging?.previous).not.toContain('access_token');
  });
});

describe('Domain API modules (account, media, publishing, comments, messaging, insights)', () => {
  it('supports getProfile, getMedia, and getMediaDetails', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ id: '17841', username: 'acme', followers_count: 500 }))
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ id: 'm1', like_count: 10 }] }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'm1', caption: 'Hello' }));

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'TOKEN',
      fetchFn: mockFetch,
    });

    const profile = await getProfile(client);
    expect(profile.username).toBe('acme');

    const media = await getMedia(client, { limit: 5 });
    expect(media.data).toHaveLength(1);

    const details = await getMediaDetails(client, 'm1');
    expect(details.caption).toBe('Hello');
  });

  it('supports publishImage and validates 2-10 items for publishCarousel', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      // publishImage: container + publish
      .mockResolvedValueOnce(makeJsonResponse({ id: 'container_img_1' }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'published_media_1' }))
      // publishCarousel: 2 items + parent + publish
      .mockResolvedValueOnce(makeJsonResponse({ id: 'child_1' }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'child_2' }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'carousel_parent_1' }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'published_carousel_1' }));

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'TOKEN',
      fetchFn: mockFetch,
    });

    const imgResult = await publishImage(client, '178414001', {
      imageUrl: 'https://cdn.example.com/photo.jpg',
      caption: 'Test image',
      waitForReady: false,
    });
    expect(imgResult).toEqual({
      creationId: 'container_img_1',
      mediaId: 'published_media_1',
    });

    // Carousel validation: < 2 items rejected
    await expect(
      publishCarousel(client, '178414001', {
        items: [{ imageUrl: 'https://cdn.example.com/1.jpg' }],
        waitForReady: false,
      }),
    ).rejects.toThrow(ValidationError);

    // Carousel validation: > 10 items rejected
    await expect(
      publishCarousel(client, '178414001', {
        items: Array.from({ length: 11 }, (_, i) => ({
          imageUrl: `https://cdn.example.com/${i}.jpg`,
        })),
        waitForReady: false,
      }),
    ).rejects.toThrow(ValidationError);

    // Valid 2-item carousel succeeds
    const carouselResult = await publishCarousel(client, '178414001', {
      items: [
        { imageUrl: 'https://cdn.example.com/1.jpg' },
        { imageUrl: 'https://cdn.example.com/2.jpg' },
      ],
      caption: 'Carousel caption',
      waitForReady: false,
    });
    expect(carouselResult.mediaId).toBe('published_carousel_1');
    expect(carouselResult.childrenIds).toEqual(['child_1', 'child_2']);
  });

  it('supports comments (getComments, replyToComment, hideComment)', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ id: 'c1', text: 'Nice!' }] }))
      .mockResolvedValueOnce(makeJsonResponse({ id: 'reply_1' }))
      .mockResolvedValueOnce(makeJsonResponse({ success: true }));

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'TOKEN',
      fetchFn: mockFetch,
    });

    const comments = await getComments(client, 'media_123');
    expect(comments.data[0]?.id).toBe('c1');

    const reply = await replyToComment(client, 'c1', 'Thank you!');
    expect(reply.id).toBe('reply_1');

    const hidden = await hideComment(client, 'c1', true);
    expect(hidden.success).toBe(true);
  });

  it('supports messaging (getConversations, getMessages, sendMessage)', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ id: 'conv_1' }] }))
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ id: 'msg_1', message: 'Hi' }] }))
      .mockResolvedValueOnce(makeJsonResponse({ recipient_id: 'igsid_1', message_id: 'msg_2' }));

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'TOKEN',
      fetchFn: mockFetch,
    });

    const convs = await getConversations(client, '178414001');
    expect(convs.data[0]?.id).toBe('conv_1');

    const msgs = await getMessages(client, 'conv_1');
    expect(msgs.data[0]?.message).toBe('Hi');

    const sent = await sendMessage(client, '178414001', {
      recipientId: 'igsid_1',
      text: 'Hello back!',
    });
    expect(sent.message_id).toBe('msg_2');
  });

  it('supports insights (getAccountInsights, getMediaInsights, getEngagementSummary)', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ name: 'reach', values: [{ value: 1200 }] }] }))
      .mockResolvedValueOnce(makeJsonResponse({ data: [{ name: 'views', values: [{ value: 3400 }] }] }))
      .mockResolvedValueOnce(
        makeJsonResponse({ id: '178414001', username: 'creator', followers_count: 1000 }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          data: [
            { id: 'p1', like_count: 80, comments_count: 20, caption: 'Post 1' },
            { id: 'p2', like_count: 40, comments_count: 10, caption: 'Post 2' },
          ],
        }),
      );

    const client = new InstagramApiClient({
      config: createTestConfig({ INSTAGRAM_API_MAX_RETRIES: '0' }),
      getAccessToken: async () => 'TOKEN',
      fetchFn: mockFetch,
    });

    const acct = await getAccountInsights(client, '178414001', {
      metrics: ['reach'],
      period: 'day',
    });
    expect(acct.data[0]?.name).toBe('reach');

    const mediaIns = await getMediaInsights(client, 'media_99');
    expect(mediaIns.data[0]?.name).toBe('views');

    const summary = await getEngagementSummary(client, '178414001', { mediaLimit: 10 });
    expect(summary.totalLikes).toBe(120);
    expect(summary.totalComments).toBe(30);
    expect(summary.totalEngagement).toBe(150);
    expect(summary.averageEngagementPerPost).toBe(75);
    expect(summary.engagementRatePercent).toBe(7.5);
    expect(summary.topPerformingPosts[0]?.id).toBe('p1');
  });
});

describe('Security utilities: SSRF protection & Graph ID validation', () => {
  it('assertPublicHttpsUrl accepts valid public HTTPS URLs and rejects insecure/internal/private targets', () => {
    expect(assertPublicHttpsUrl('https://cdn.example.com/media/photo.jpg').hostname).toBe(
      'cdn.example.com',
    );

    // Reject HTTP (non-HTTPS)
    expect(() => assertPublicHttpsUrl('http://cdn.example.com/photo.jpg')).toThrow(SecurityError);
    // Reject localhost
    expect(() => assertPublicHttpsUrl('https://localhost/secret.jpg')).toThrow(SecurityError);
    // Reject loopback IP
    expect(() => assertPublicHttpsUrl('https://127.0.0.1/secret.jpg')).toThrow(SecurityError);
    // Reject cloud metadata IP
    expect(() => assertPublicHttpsUrl('https://169.254.169.254/latest/meta-data/')).toThrow(
      SecurityError,
    );
    // Reject RFC1918 private IP
    expect(() => assertPublicHttpsUrl('https://10.0.0.1/internal.png')).toThrow(SecurityError);
    // Reject embedded credentials
    expect(() => assertPublicHttpsUrl('https://user:pass@cdn.example.com/a.jpg')).toThrow(
      SecurityError,
    );
  });

  it('assertSafeGraphId accepts valid Graph IDs and rejects path traversal / query injection', () => {
    expect(assertSafeGraphId('17841400001234567')).toBe('17841400001234567');
    expect(assertSafeGraphId('me')).toBe('me');

    expect(() => assertSafeGraphId('../me')).toThrow(ValidationError);
    expect(() => assertSafeGraphId('..')).toThrow(ValidationError);
    expect(() => assertSafeGraphId('123/comments')).toThrow(ValidationError);
    expect(() => assertSafeGraphId('123?access_token=abc')).toThrow(ValidationError);
    expect(() => assertSafeGraphId('')).toThrow(ValidationError);
  });
});
