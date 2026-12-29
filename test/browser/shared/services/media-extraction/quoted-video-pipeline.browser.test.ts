// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import unavailableSequenceHtml from '../../../../e2e/fixtures/installed-unavailable-sequence-page.html?raw';
import { generateMediaFilename } from '@shared/core/filename/filename-utils';
import { getTweetMedias } from '@shared/services/media/twitter-api-client';
import type { TwitterMedia, TwitterTweet } from '@shared/services/media/types';
import { captureClickedMediaEvidence } from '@shared/services/media-extraction/determine-clicked-index';
import { TweetInfoExtractor } from '@shared/services/media-extraction/extractors/tweet-info-extractor';
import { MediaExtractionService } from '@shared/services/media-extraction/media-extraction-service';
import { isProcessableMedia } from '@shared/utils/media/media-click-detector';
import { handleMediaClick } from '@shared/utils/events/handlers/media-click';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const httpGet = vi.hoisted(() => vi.fn());
const settings = vi.hoisted(() => ({ mode: 'allow-all' }));
vi.mock('@shared/container/settings-registry', () => ({
  tryGetSettings: () => ({}),
  getTypedSettingOr: () => settings.mode,
}));
vi.mock('@shared/services/http-request-service', () => ({
  getHttpRequestService: () => ({ get: httpGet }),
}));
vi.mock('@shared/services/media/twitter-auth/twitter-auth', () => ({
  getCsrfTokenAsync: vi.fn(async () => 'fixture'),
  resolveBearerToken: vi.fn(() => 'Bearer fixture'),
}));

const poster = (id: string): string =>
  `https://pbs.twimg.com/amplify_video_thumb/${id}/img/poster.jpg`;
const source = (id: string): string => `https://video.twimg.com/amplify_video/${id}/vid/clip.mp4`;
function video(id: string): TwitterMedia {
  return {
    type: 'video',
    id_str: id,
    media_url_https: poster(id),
    original_info: { width: 320, height: 180 },
    video_info: { variants: [{ content_type: 'video/mp4', bitrate: 100, url: source(id) }] },
  };
}
function tweet(id: string, medias: TwitterMedia[] = [], quoted?: TwitterTweet): TwitterTweet {
  return {
    rest_id: id,
    core: { user_results: { result: { legacy: { screen_name: `author_${id}` } } } },
    legacy: { id_str: id, full_text: `Post ${id}`, extended_entities: { media: medias } },
    ...(quoted ? { quoted_status_result: { result: quoted } } : {}),
  };
}
function respond(value: TwitterTweet): void {
  httpGet.mockResolvedValue({
    ok: true,
    status: 200,
    data: { data: { tweetResult: { result: value } } },
  });
}
function target(scope = 'quote', link = false, kind = 'blob'): HTMLElement {
  const attributes =
    scope === 'quote'
      ? 'data-testid="quoteTweet" role="link"'
      : scope === 'unmarked'
        ? 'role="link" tabindex="0"'
        : '';
  const media =
    kind === 'preview'
      ? `<div data-testid="tweetPhoto"><div data-testid="previewInterstitial"><img id="target" src="${poster('700')}"><button data-testid="playButton">Play</button></div></div>`
      : `<div data-testid="videoPlayer"><video id="target" src="blob:https://x.com/fixture" poster="${poster('700')}"></video></div>`;
  document.body.innerHTML = `<article><a href="/author_222/status/222"><time>Now</time></a><div ${attributes}>${link ? '<a href="/author_111/status/111"><time>Quote</time></a>' : ''}${media}</div></article>`;
  return document.getElementById('target')!;
}

function deepOverlayTarget(commonAncestorHops: number, knownOwner = false): HTMLElement {
  const wrappers = '<div>'.repeat(commonAncestorHops - 1);
  const wrapperEnds = '</div>'.repeat(commonAncestorHops - 1);
  document.body.innerHTML = `<article><a href="/author_222/status/222"><time>Now</time></a>
    <div data-testid="quoteTweet" role="link">
      ${knownOwner ? '<a href="/author_111/status/111"><time>Quote</time></a>' : ''}
      <div data-testid="videoPlayer">
        <video id="video" src="blob:https://x.com/playing" poster="${poster('700')}"></video>
        ${wrappers}<div id="target"></div>${wrapperEnds}
      </div>
    </div></article>`;
  return document.getElementById('target')!;
}
function observedUnmarkedOverlay(
  posterUrl: string,
  roleLinkAncestor: number,
  articleAncestor: number
): HTMLElement {
  let branch = document.createElement('div');
  branch.id = 'observed-target';
  for (let ancestor = 1; ancestor < articleAncestor; ancestor++) {
    const wrapper = document.createElement('div');
    if (ancestor === 4) {
      wrapper.dataset.testid = 'videoComponent';
      const video = document.createElement('video');
      video.src = 'blob:https://x.com/observed';
      video.poster = posterUrl;
      const videoWrapper = document.createElement('div');
      const videoInner = document.createElement('div');
      videoInner.append(video);
      videoWrapper.append(videoInner);
      wrapper.append(videoWrapper);
    }
    if (ancestor === 7) {
      wrapper.dataset.testid = 'videoPlayer';
    }
    if (ancestor === 8) {
      wrapper.dataset.testid = 'placementTracking';
    }
    if (ancestor === 12) {
      wrapper.dataset.testid = 'tweetPhoto';
    }
    if (ancestor === roleLinkAncestor) {
      wrapper.setAttribute('role', 'link');
    }
    wrapper.append(branch);
    branch = wrapper;
  }
  const article = document.createElement('article');
  article.dataset.testid = 'tweet';
  article.innerHTML = `<a href="/dinko78169564/status/2112758636313534536"><time>Outer post</time></a>
    <a href="/dinko78169564/status/2112758636313534536/analytics">Analytics</a>`;
  article.append(branch);
  document.body.replaceChildren(article);
  return document.getElementById('observed-target')!;
}
function requestedId(): string {
  return JSON.parse(
    new URL(httpGet.mock.calls.at(-1)?.[0] as string).searchParams.get('variables')!
  ).tweetId;
}

function thumbnailButton(
  scope: 'quote' | 'unmarked',
  sourceKind: 'empty' | 'blob'
): HTMLButtonElement {
  document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
    <div ${scope === 'quote' ? 'data-testid="quoteTweet"' : 'role="link"'}><article>
      <div class="player"><video ${sourceKind === 'blob' ? 'src="blob:https://x.com/started"' : ''}></video>
        <img id="thumbnail" src="${poster('700')}">
        <button id="target">Native play</button>
      </div>
    </article></div></article>`;
  return document.querySelector<HTMLButtonElement>('#target')!;
}

function preplayButton(scope: 'quote' | 'unmarked'): HTMLButtonElement {
  document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
    <div ${scope === 'quote' ? 'data-testid="quoteTweet"' : 'role="link"'}><article>
      <div class="player"><img src="https://pbs.twimg.com/profile_images/avatar-one.jpg">
        <img src="https://pbs.twimg.com/media/ordinary-photo.jpg">
        <img id="thumbnail" src="${poster('700')}">
        <button id="target">Native play</button>
      </div>
    </article></div></article>`;
  return document.querySelector<HTMLButtonElement>('#target')!;
}

async function clickThroughProduction(button: HTMLButtonElement) {
  const service = new MediaExtractionService();
  let result: Awaited<ReturnType<typeof service.extractFromClickedElement>> | undefined;
  let pending: Promise<void> | undefined;
  button.addEventListener('click', (event) => {
    pending = handleMediaClick(
      event as MouseEvent,
      {
        onMediaClick: async (element, _event, clickContext) => {
          result = await service.extractFromClickedElement(element, { clickContext });
        },
        onGalleryClose: () => {
          throw new Error('Unexpected gallery close');
        },
      },
      {
        enableKeyboard: true,
        enableMediaDetection: true,
        debugMode: false,
        preventBubbling: true,
        context: 'sibling-thumbnail-regression',
      }
    );
  });
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  button.dispatchEvent(event);
  await pending;
  return { event, result };
}

describe('production quoted-video pipeline', () => {
  beforeEach(() => {
    settings.mode = 'allow-all';
    httpGet.mockReset();
    respond(tweet('222', [], tweet('111', [video('700')])));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function creditedSurface(extra = ''): HTMLButtonElement {
    settings.mode = 'block-controls-only';
    document.body.innerHTML = `<article>
      <a href="/original/status/111/video/1">Source</a>
      <div role="group" data-press-control><div>
        <video src="blob:https://x.com/current" poster="${poster('700').replace('.jpg', '?format=webp')}"></video>
        <div data-slot="xds-context-menu-trigger" data-press-control>
          <img src="https://pbs.twimg.com/profile_images/123/avatar.png">
          <div><button aria-hidden="true" tabindex="-1" aria-label="Pause"></button></div>
        </div>
      </div></div>
      <a href="/author/status/222">Post</a>
      <a href="/author/status/222/analytics">Views</a>
      <a href="/author/status/222/quotes">Quotes</a>
      ${extra}
    </article>`;
    return document.querySelector('button')!;
  }

  it.each(['before', 'after'] as const)(
    'keeps the credited video selectable when hover inserts its permalink %s the post link',
    async (position) => {
      respond(tweet('111', [video('700')]));
      const button = creditedSurface();
      const extractor = new TweetInfoExtractor();
      const initial = extractor.extractContext(button);
      expect(initial?.ownership).toEqual({
        scope: 'video-credit',
        requestTweetId: '111',
        ownerTweetId: null,
      });
      const hoverLink = document.createElement('a');
      hoverLink.href = '/original/status/111';
      const post = document.querySelector('a[href="/author/status/222"]')!;
      post[position](hoverLink);
      expect(extractor.extractContext(button)).toEqual(initial);
      const { event, result } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(true);
      expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
        tweetId: '111',
        url: source('700'),
      });
      expect(httpGet).toHaveBeenCalledOnce();
      hoverLink.remove();
      expect(extractor.extractContext(button)).toEqual(initial);
    }
  );

  it.each([
    '<a href="/original/status/111/photo/1">Photo</a>',
    '<a href="/original/status/111/video/1">Duplicate video</a>',
    '<a href="/original/status/111">Credit</a><a href="/other/status/444">Other post</a>',
  ])('rejects conflicting links alongside a credited player %s', (extra) => {
    expect(new TweetInfoExtractor().extractContext(creditedSurface(extra))).toBeNull();
  });

  function plainCreditSurface(): HTMLButtonElement {
    const button = creditedSurface();
    const credit = document.querySelector('a')!;
    credit.href = '/original/status/111';
    const avatar = document.querySelector('img')!;
    avatar.before(credit);
    credit.replaceChildren(avatar);
    return button;
  }

  it.each(['poster', 'playing'])(
    'queries the enclosing post for a plain avatar link during %s',
    async (phase) => {
      const button = plainCreditSurface();
      if (phase === 'poster') {
        const player = document.querySelector('video')!;
        player.removeAttribute('src');
        button.parentElement!.insertAdjacentHTML('afterend', `<img src="${player.poster}">`);
      }
      respond(tweet('222', [video('700')]));
      expect(new TweetInfoExtractor().extractContext(button)?.ownership).toEqual({
        scope: 'video-credit',
        requestTweetId: '222',
        ownerTweetId: null,
      });
      const { event, result } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(true);
      expect(requestedId()).toBe('222');
      expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
        tweetId: '222',
        url: source('700'),
      });
    }
  );

  it.each([
    tweet('222', [video('800')]),
    tweet('222', [], tweet('111', [video('700')])),
    tweet('222', [video('700'), video('700')]),
  ])('requires a unique direct match despite a plain avatar link %#', async (response) => {
    respond(response);
    const { result } = await clickThroughProduction(plainCreditSurface());
    expect(result?.success).toBe(false);
    expect(result?.metadata?.domRecovery).toBe('owner-unconfirmed');
  });

  it.each([
    '<a href="/other/status/444">Other post</a>',
    '<a href="/other/status/222/analytics">Wrong author</a>',
    '<a href="/author/status/222/photo/1">Photo</a>',
    '<video></video>',
  ])('rejects other ownership evidence alongside a plain credit %s', (extra) => {
    const button = plainCreditSurface();
    button.closest('article')!.insertAdjacentHTML('beforeend', extra);
    expect(new TweetInfoExtractor().extractContext(button)).toBeNull();
  });

  it('does not recover a plain credit from a blob on transport failure', async () => {
    httpGet.mockRejectedValue(new Error('offline'));
    const { result } = await clickThroughProduction(plainCreditSurface());
    expect(result?.success).toBe(false);
    expect(result?.mediaItems).toEqual([]);
    expect(result?.metadata?.domRecovery).toBe('owner-unconfirmed');
  });

  it('does not treat arbitrary player links or a status outside the trigger as a plain avatar credit', () => {
    const button = plainCreditSurface();
    const credit = document.querySelector('a')!;
    const avatar = document.querySelector('img')!;
    credit.after(avatar);
    expect(new TweetInfoExtractor().extractContext(button)).toBeNull();
    credit.append(avatar);
    button.closest('[role="group"]')!.after(credit);
    expect(new TweetInfoExtractor().extractContext(button)).toBeNull();
  });

  it('opens the exact credited video with a player avatar and untimed post links', async () => {
    respond(tweet('111', [video('700')]));
    const button = creditedSurface();
    const { event, result } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(true);
    expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: '111',
      url: source('700'),
    });
    expect(httpGet).toHaveBeenCalledOnce();
  });

  it.each([
    tweet('111', [video('800')]),
    tweet('111', [], tweet('333', [video('700')])),
    tweet('111', [video('700'), video('700')]),
  ])('rejects a credited source without a unique direct asset match %#', async (response) => {
    respond(response);
    const { result } = await clickThroughProduction(creditedSurface());
    expect(result?.success).toBe(false);
    expect(result?.mediaItems).toEqual([]);
    expect(result?.metadata?.domRecovery).toBe('owner-unconfirmed');
  });

  it.each([
    '<a href="/other/status/444/video/1">Second</a>',
    '<video></video>',
    '<a href="/other/status/444">Other</a>',
  ])('rejects ambiguous credit context %s', (extra) => {
    const button = creditedSurface(extra);
    expect(new TweetInfoExtractor().extractContext(button)).toBeNull();
  });

  it('does not confirm a credit just because it shares a wrapper with the player', async () => {
    const button = creditedSurface();
    const group = document.querySelector('[role="group"]')!;
    const wrapper = document.createElement('div');
    group.before(wrapper);
    wrapper.append(document.querySelector('a')!, group);
    expect(new TweetInfoExtractor().extractContext(button)?.ownership).toEqual({
      scope: 'video-credit',
      requestTweetId: '111',
      ownerTweetId: null,
    });
    respond(tweet('111', [video('800')]));
    const { result } = await clickThroughProduction(button);
    expect(result?.success).toBe(false);
    expect(result?.metadata?.domRecovery).toBe('owner-unconfirmed');
  });

  it('does not use the player blob when the credit request fails', async () => {
    httpGet.mockRejectedValue(new Error('offline'));
    const { result } = await clickThroughProduction(creditedSurface());
    expect(result?.success).toBe(false);
    expect(result?.metadata?.domRecovery).toBe('owner-unconfirmed');
    expect(result?.mediaItems).toEqual([]);
  });

  it('keeps a paused credit with a matching thumbnail selectable', async () => {
    respond(tweet('111', [video('700')]));
    const button = creditedSurface();
    button.setAttribute('aria-label', 'Play');
    button.parentElement!.insertAdjacentHTML('beforebegin', `<img src="${poster('700')}">`);
    const { result } = await clickThroughProduction(button);
    expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: '111',
      url: source('700'),
    });
  });

  it('does not ignore a competing photo in the credited player', () => {
    const button = creditedSurface();
    document.querySelector('img')!.src = 'https://pbs.twimg.com/media/photo.jpg';
    expect(isProcessableMedia(button)).toBe(false);
  });

  it('routes each installed unavailable fixture button through the production click handler', async () => {
    document.body.innerHTML = unavailableSequenceHtml;
    const service = new MediaExtractionService();
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      '[data-sequence-step="unavailable"] button, [data-sequence-step="tombstone"] button, [data-sequence-step="visibility"] button'
    );
    expect(buttons).toHaveLength(3);
    for (const [index, button] of Array.from(buttons).entries()) {
      respond(
        index === 2
          ? {
              __typename: 'TweetWithVisibilityResults',
              tweet: {
                __typename: 'TweetWithVisibilityResults',
                tweet: { __typename: 'TweetUnavailable' },
              },
            }
          : { __typename: index === 0 ? 'TweetUnavailable' : 'TweetTombstone' }
      );
      let result: Awaited<ReturnType<typeof service.extractFromClickedElement>> | undefined;
      let pending: Promise<void> | undefined;
      button.addEventListener('click', (event) => {
        pending = handleMediaClick(
          event as MouseEvent,
          {
            onMediaClick: async (element) => {
              result = await service.extractFromClickedElement(element);
            },
            onGalleryClose: () => {
              throw new Error('Unexpected gallery close');
            },
          },
          {
            enableKeyboard: true,
            enableMediaDetection: true,
            debugMode: false,
            preventBubbling: true,
            context: 'installed-unavailable-sequence',
          }
        );
      });
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      await pending;
      expect(event.defaultPrevented).toBe(true);
      expect(result).toMatchObject({
        success: false,
        mediaItems: [],
        apiRequestOutcome: 'healthy',
        metadata: { strategy: 'api-media-unavailable', domRecovery: 'owner-unconfirmed' },
      });
    }
    expect(httpGet).toHaveBeenCalledTimes(3);
    expect(
      httpGet.mock.calls.map(
        ([url]) => JSON.parse(new URL(url).searchParams.get('variables')!).tweetId
      )
    ).toEqual(['8666666666666666661', '8666666666666666662', '8666666666666666663']);
  });

  it.each([
    ['quote', 'empty'],
    ['quote', 'blob'],
    ['unmarked', 'empty'],
    ['unmarked', 'blob'],
  ] as const)(
    'opens the %s quote from a %s video with one sibling thumbnail',
    async (scope, sourceKind) => {
      respond(
        tweet(
          '222',
          [video('800')],
          tweet('111', [
            {
              type: 'photo',
              id_str: '600',
              media_url_https: 'https://pbs.twimg.com/media/b-photo.jpg',
            },
            video('700'),
          ])
        )
      );
      const button = thumbnailButton(scope, sourceKind);
      const { event, result } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(true);
      expect(requestedId()).toBe('222');
      expect(result?.success).toBe(true);
      expect(result?.clickedIndex).toBe(1);
      expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
        tweetId: '111',
        tweetUsername: 'author_111',
        type: 'video',
        url: source('700'),
        metadata: { apiData: { tweet_id: '111', sourceLocation: 'quoted' } },
      });
    }
  );

  it.each([
    ['quote', 'allow-all'],
    ['unmarked', 'allow-all'],
    ['quote', 'block-controls-only'],
    ['quote', 'block-all'],
  ] as const)('routes a %s pre-player with avatars under %s', async (scope, mode) => {
    settings.mode = mode;
    respond(
      tweet(
        '222',
        [video('800')],
        tweet('111', [
          {
            type: 'photo',
            id_str: '600',
            media_url_https: 'https://pbs.twimg.com/media/b-photo.jpg',
          },
          video('700'),
        ])
      )
    );
    const button = preplayButton(scope);
    const evidence = captureClickedMediaEvidence(button);
    if (mode === 'allow-all') {
      expect(evidence).toMatchObject({
        mediaType: 'video',
        sourceKey: null,
        identityKeys: ['pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg'],
      });
      expect(Object.isFrozen(evidence)).toBe(true);
      expect(Object.isFrozen(evidence.identityKeys)).toBe(true);
    }
    const { event, result } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(mode === 'allow-all');
    if (mode === 'allow-all') {
      expect(requestedId()).toBe('222');
      expect(result?.success).toBe(true);
      expect(result?.clickedIndex).toBe(1);
      expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
        type: 'video',
        tweetId: '111',
        tweetUsername: 'author_111',
        url: source('700'),
        metadata: { apiData: { tweet_id: '111' } },
      });
    } else {
      expect(httpGet).not.toHaveBeenCalled();
    }
  });

  it('keeps video selection when the sibling thumbnail precedes the VIDEO in DOM order', async () => {
    const button = thumbnailButton('unmarked', 'empty');
    const thumbnail = document.querySelector('#thumbnail')!;
    thumbnail.parentElement!.insertBefore(thumbnail, document.querySelector('video')!);
    expect(captureClickedMediaEvidence(button)).toMatchObject({
      mediaType: 'video',
      sourceKey: null,
    });
    const { result } = await clickThroughProduction(button);
    expect(result?.success).toBe(true);
    expect(result?.mediaItems[result.clickedIndex!]?.url).toBe(source('700'));
  });

  it('keeps the sibling thumbnail as an immutable hint, separate from a playable source', async () => {
    let finish!: (value: unknown) => void;
    httpGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const button = thumbnailButton('quote', 'empty');
    const evidence = captureClickedMediaEvidence(button);
    expect(evidence.mediaType).toBe('video');
    expect(evidence.sourceKey).toBeNull();
    expect(evidence.identityKeys).toEqual(['pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg']);
    const pending = clickThroughProduction(button);
    await vi.waitFor(() => expect(httpGet).toHaveBeenCalledTimes(1));
    document.querySelector<HTMLImageElement>('#thumbnail')!.src = poster('800');
    expect(evidence.identityKeys).toEqual(['pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg']);
    finish({
      ok: true,
      status: 200,
      data: {
        data: {
          tweetResult: { result: tweet('222', [video('800')], tweet('111', [video('700')])) },
        },
      },
    });
    const { result } = await pending;
    expect(result?.success).toBe(true);
    expect(result?.mediaItems[result.clickedIndex!]?.url).toBe(source('700'));
  });

  it('rejects a sibling hint that conflicts with the direct video source', async () => {
    respond(tweet('222', [video('800')], tweet('111', [video('700')])));
    const button = thumbnailButton('quote', 'empty');
    document.querySelector('video')!.src = source('800');
    const { event, result } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(false);
    expect(result?.mediaItems).toEqual([]);
  });

  it('keeps both a conflicting video poster and selected thumbnail in immutable evidence', async () => {
    respond(tweet('222', [video('800')], tweet('111', [video('700')])));
    const button = thumbnailButton('quote', 'blob');
    document.querySelector('video')!.poster = poster('800');
    const evidence = captureClickedMediaEvidence(button);
    expect(evidence.mediaType).toBe('video');
    expect(evidence.identityKeys).toEqual([
      'pbs.twimg.com/amplify_video_thumb/800/img/poster.jpg',
      'pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg',
    ]);
    const { event, result } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(false);
  });

  it('does not choose between A and B videos sharing the pre-player thumbnail', async () => {
    respond(
      tweet(
        '222',
        [{ ...video('800'), media_url_https: poster('700') }],
        tweet('111', [video('700')])
      )
    );
    const { event, result } = await clickThroughProduction(preplayButton('quote'));
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(false);
    expect(result?.metadata?.strategy).toBe('api-media-ambiguous');
  });

  it('rejects a sibling hint that matches more than one B video', async () => {
    respond(
      tweet(
        '222',
        [],
        tweet('111', [video('700'), { ...video('701'), media_url_https: poster('700') }])
      )
    );
    const { event, result } = await clickThroughProduction(thumbnailButton('quote', 'empty'));
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(false);
    expect(result?.metadata?.strategy).toBe('api-media-ambiguous');
  });

  it('refuses conflicting currentSrc and src on the sibling thumbnail', async () => {
    const button = thumbnailButton('quote', 'empty');
    const image = document.querySelector<HTMLImageElement>('#thumbnail')!;
    Object.defineProperty(image, 'currentSrc', { get: () => poster('800') });
    expect(captureClickedMediaEvidence(button).identityKeys).toEqual([]);
    const { event } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(false);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it('ignores an extra ordinary image when one video thumbnail identifies the player', async () => {
    const button = thumbnailButton('quote', 'empty');
    document
      .querySelector('#thumbnail')!
      .insertAdjacentHTML('afterend', '<img src="https://pbs.twimg.com/media/outer-photo.jpg">');
    const { event, result } = await clickThroughProduction(button);
    expect(event.defaultPrevented).toBe(true);
    expect(result?.success).toBe(true);
    expect(result?.mediaItems[result.clickedIndex!]?.url).toBe(source('700'));
  });

  it.each(['poster', 'source'] as const)(
    'keeps an IMG-first ordinary photo native despite a valid video %s',
    async (kind) => {
      const button = thumbnailButton('unmarked', 'empty');
      const image = document.querySelector<HTMLImageElement>('#thumbnail')!;
      image.src = 'https://pbs.twimg.com/media/outer-photo.jpg';
      image.parentElement!.insertBefore(image, document.querySelector('video')!);
      const player = document.querySelector('video')!;
      if (kind === 'poster') {
        player.poster = poster('700');
      } else {
        player.src = source('700');
      }
      respond(
        tweet(
          '222',
          [{ type: 'photo', id_str: '500', media_url_https: image.src }],
          tweet('111', [video('700')])
        )
      );
      const { event } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(false);
      expect(httpGet).not.toHaveBeenCalled();
    }
  );

  it.each(['foreign', 'ambiguous', 'nested-article'] as const)(
    'refuses %s sibling hints before an API query',
    async (kind) => {
      const button = thumbnailButton('quote', 'empty');
      const thumbnail = document.querySelector<HTMLImageElement>('#thumbnail')!;
      if (kind === 'foreign') {
        thumbnail.src = 'https://evil.example/amplify_video_thumb/700/img/poster.jpg';
      }
      if (kind === 'ambiguous') {
        thumbnail.insertAdjacentHTML('afterend', `<img src="${poster('800')}">`);
      }
      if (kind === 'nested-article') {
        const nested = document.createElement('article');
        thumbnail.parentElement!.insertBefore(nested, thumbnail);
        nested.append(thumbnail, document.querySelector('video')!);
      }
      const { event } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(false);
      expect(httpGet).not.toHaveBeenCalled();
    }
  );

  it.each(['duplicate-thumb', 'split-thumb', 'two-videos'] as const)(
    'leaves the %s pre-player button native',
    async (kind) => {
      const button = preplayButton('quote');
      const thumbnail = document.querySelector<HTMLImageElement>('#thumbnail')!;
      if (kind === 'duplicate-thumb') {
        thumbnail.insertAdjacentHTML('afterend', `<img src="${poster('700')}">`);
      }
      if (kind === 'split-thumb') {
        Object.defineProperty(thumbnail, 'currentSrc', { get: () => poster('800') });
      }
      if (kind === 'two-videos') {
        thumbnail.insertAdjacentHTML('beforebegin', '<video></video><video></video>');
      }
      const { event } = await clickThroughProduction(button);
      expect(event.defaultPrevented).toBe(false);
      expect(httpGet).not.toHaveBeenCalled();
    }
  );

  it.each(['card.wrapper', 'reply'] as const)(
    'leaves a native control beside %s-owned media untouched',
    async (boundary) => {
      for (const candidate of ['thumbnail', 'video'] as const) {
        const button =
          candidate === 'thumbnail' ? preplayButton('quote') : thumbnailButton('quote', 'empty');
        const media =
          candidate === 'thumbnail'
            ? document.querySelector('#thumbnail')!
            : document.querySelector('video')!;
        const owner = document.createElement('div');
        owner.setAttribute('data-testid', boundary);
        media.replaceWith(owner);
        owner.append(media);
        const { event } = await clickThroughProduction(button);
        expect(event.defaultPrevented).toBe(false);
        expect(httpGet).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['quote', 'unmarked'])(
    'recovers a linkless %s video only from the queried direct quote and exact source',
    async (scope) => {
      const result = await new MediaExtractionService().extractFromClickedElement(target(scope));
      expect(requestedId()).toBe('222');
      expect(result.success).toBe(true);
      expect(result.clickedIndex).toBe(0);
      expect(result.tweetInfo?.tweetId).toBe('222');
      expect(result.mediaItems[0]).toMatchObject({
        url: source('700'),
        type: 'video',
        tweetId: '111',
        tweetUsername: 'author_111',
        tweetText: 'Post 111',
        sourceLocation: 'quoted',
        quotedTweetId: '111',
        metadata: { apiData: { tweet_id: '111', sourceLocation: 'quoted' } },
      });
      expect(generateMediaFilename(result.mediaItems[0]!)).toMatch(/^author_111_111_\d+\.mp4$/u);
    }
  );

  it.each([4, 5, 6])(
    'selects the exact linkless quoted video with a common ancestor %i hops above its overlay',
    async (hops) => {
      respond(tweet('222', [video('800')], tweet('111', [video('700')])));
      const overlay = deepOverlayTarget(hops);
      const evidence = captureClickedMediaEvidence(overlay);
      const result = await new MediaExtractionService().extractFromClickedElement(overlay);
      expect({
        mediaType: evidence.mediaType,
        sourceKey: evidence.sourceKey,
        identityKeys: evidence.identityKeys,
        invalidSource: evidence.invalidSource,
        success: result.success,
        strategy: result.metadata?.strategy,
        failureKind: result.failureKind,
      }).toEqual({
        mediaType: 'video',
        sourceKey: null,
        identityKeys: ['pbs.twimg.com/amplify_video_thumb/700/img/poster.jpg'],
        invalidSource: false,
        success: true,
        strategy: 'api-extraction',
        failureKind: undefined,
      });
      expect(requestedId()).toBe('222');
      expect(result.success).toBe(true);
      expect(result.clickedIndex).toBe(0);
      expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
        tweetId: '111',
        tweetUsername: 'author_111',
        tweetText: 'Post 111',
        url: source('700'),
        sourceLocation: 'quoted',
        metadata: {
          apiData: { tweet_id: '111', quoteParentTweetId: '222', quotedTweetId: '111' },
        },
      });
      expect(generateMediaFilename(result.mediaItems[result.clickedIndex!]!)).toMatch(
        /^author_111_111_\d+\.mp4$/u
      );
    }
  );

  it.each([4, 5, 6])('keeps explicit quote ownership at overlay depth %i', async (hops) => {
    respond(tweet('111', [video('700')]));
    const overlay = deepOverlayTarget(hops, true);
    const result = await new MediaExtractionService().extractFromClickedElement(overlay);
    expect(requestedId()).toBe('111');
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(0);
    expect(result.mediaItems[0]).toMatchObject({
      tweetId: '111',
      tweetUsername: 'author_111',
      url: source('700'),
      metadata: { apiData: { tweet_id: '111' } },
    });
  });

  it('keeps a direct VIDEO click matched in the depth-six linkless quote', async () => {
    respond(tweet('222', [video('800')], tweet('111', [video('700')])));
    deepOverlayTarget(6);
    const clicked = document.querySelector<HTMLVideoElement>('#video')!;
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(requestedId()).toBe('222');
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(0);
    expect(result.mediaItems[0]).toMatchObject({
      tweetId: '111',
      tweetUsername: 'author_111',
      url: source('700'),
      metadata: { apiData: { tweet_id: '111', sourceLocation: 'quoted' } },
    });
  });

  it.each([
    ['before playback', 0, true],
    ['during playback', 10, false],
    ['paused after playback', 10, true],
  ] as const)('keeps a depth-six overlay matched %s', async (_phase, currentTime, paused) => {
    respond(tweet('222', [video('800')], tweet('111', [video('700')])));
    const overlay = deepOverlayTarget(6);
    const player = document.querySelector<HTMLVideoElement>('#video')!;
    player.currentTime = currentTime;
    Object.defineProperty(player, 'paused', { value: paused });
    const result = await new MediaExtractionService().extractFromClickedElement(overlay);
    expect(requestedId()).toBe('222');
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(0);
    expect(result.mediaItems[0]).toMatchObject({
      tweetId: '111',
      tweetUsername: 'author_111',
      url: source('700'),
      metadata: { apiData: { tweet_id: '111', sourceLocation: 'quoted' } },
    });
  });

  it.each(['adjacent', 'nested'] as const)(
    'keeps a depth-six overlay with a %s player on its own video',
    async (placement) => {
      respond(tweet('222', [video('800')], tweet('111', [video('700')])));
      const overlay = deepOverlayTarget(6);
      const player = overlay.closest('[data-testid="videoPlayer"]')!;
      const other = document.createElement('div');
      other.dataset.testid = 'videoPlayer';
      other.innerHTML = `<video src="blob:https://x.com/other" poster="${poster('800')}"></video>`;
      if (placement === 'adjacent') {
        player.after(other);
      } else {
        player.append(other);
      }
      const result = await new MediaExtractionService().extractFromClickedElement(overlay);
      expect(requestedId()).toBe('222');
      expect(result.success).toBe(true);
      expect(result.clickedIndex).toBe(0);
      expect(result.mediaItems[0]).toMatchObject({
        tweetId: '111',
        tweetUsername: 'author_111',
        url: source('700'),
        metadata: { apiData: { tweet_id: '111', sourceLocation: 'quoted' } },
      });
    }
  );

  it.each(['two-videos', 'nested-empty', 'card', 'conflicting-source', 'shared-poster'] as const)(
    'refuses %s evidence around a depth-six linkless quote',
    async (kind) => {
      respond(
        tweet(
          '222',
          [
            kind === 'shared-poster'
              ? { ...video('800'), media_url_https: poster('700') }
              : video('800'),
          ],
          tweet('111', [video('700')])
        )
      );
      const overlay = deepOverlayTarget(6);
      const player = overlay.closest('[data-testid="videoPlayer"]')!;
      if (kind === 'two-videos') {
        player.insertAdjacentHTML(
          'beforeend',
          `<video src="blob:https://x.com/other" poster="${poster('800')}"></video>`
        );
      }
      if (kind === 'nested-empty' || kind === 'card') {
        const boundary = document.createElement('div');
        boundary.dataset.testid = kind === 'card' ? 'card.wrapper' : 'videoPlayer';
        overlay.replaceWith(boundary);
        boundary.append(overlay);
      }
      if (kind === 'conflicting-source') {
        document.querySelector<HTMLVideoElement>('#video')!.src = source('800');
      }
      const result = await new MediaExtractionService().extractFromClickedElement(overlay);
      if (kind === 'card') {
        expect(httpGet).not.toHaveBeenCalled();
        expect(result.success).toBe(false);
        expect(result.mediaItems).toEqual([]);
        return;
      }
      expect(requestedId()).toBe('222');
      expect(result.success).toBe(false);
      expect(result.mediaItems).toEqual([]);
      expect(result.apiRequestOutcome).toBe('healthy');
      expect(result.failureKind).toBe(
        kind === 'conflicting-source' ? 'mismatch' : 'owner-unconfirmed'
      );
    }
  );

  it('does not grant deep player identity outside a post article', () => {
    const overlay = deepOverlayTarget(6);
    const quote = document.querySelector<HTMLElement>('[data-testid="quoteTweet"]')!;
    document.querySelector('article')!.replaceWith(quote);
    expect(captureClickedMediaEvidence(overlay).identityKeys).toEqual([]);
  });

  it('retains explicit B lookup and its own metadata', async () => {
    respond(tweet('111', [video('700')]));
    const result = await new MediaExtractionService().extractFromClickedElement(
      target('quote', true)
    );
    expect(requestedId()).toBe('111');
    expect(result.success).toBe(true);
    expect(result.mediaItems[0]).toMatchObject({
      tweetId: '111',
      tweetText: 'Post 111',
      url: source('700'),
    });
  });

  it('opens the quoted preview before playback through the same production pipeline', async () => {
    const result = await new MediaExtractionService().extractFromClickedElement(
      target('quote', false, 'preview')
    );
    expect(result.success).toBe(true);
    expect(result.mediaItems[0]?.url).toBe(source('700'));
  });

  it.each(['legacy', 'visibility', 'deleted', 'media'])(
    'extracts supplied B once when C is %s, retaining B author/text/source',
    async (shape) => {
      const c =
        shape === 'deleted'
          ? { __typename: 'TweetUnavailable' }
          : shape === 'visibility'
            ? { __typename: 'TweetWithVisibilityResults', tweet: tweet('333', [video('900')]) }
            : tweet('333', shape === 'media' ? [video('900')] : []);
      respond(tweet('222', [], tweet('111', [video('700')], c)));
      const entries = await getTweetMedias('222');
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        tweet_id: '111',
        screen_name: 'author_111',
        tweet_text: 'Post 111',
        sourceLocation: 'quoted',
        download_url: source('700'),
      });
      const result = await new MediaExtractionService().extractFromClickedElement(target());
      expect(result.success).toBe(true);
      expect(result.mediaItems[0]?.url).toBe(source('700'));
    }
  );

  it('preserves quote-first ordering for direct B lookup, without mixing B/C provenance', async () => {
    respond(
      tweet('111', [video('700')], {
        __typename: 'TweetWithVisibilityResults',
        tweet: tweet('333', [video('900')]),
      })
    );
    const result = await new MediaExtractionService().extractFromClickedElement(
      target('quote', true)
    );
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(1);
    expect(
      result.mediaItems.map((item) => [item.tweetId, item.tweetUsername, item.tweetText, item.url])
    ).toEqual([
      ['333', 'author_333', 'Post 333', source('900')],
      ['111', 'author_111', 'Post 111', source('700')],
    ]);
  });

  it('selects exact non-first B video and outer A independently in a mixed collection', async () => {
    respond(
      tweet(
        '222',
        [video('800')],
        tweet('111', [
          {
            type: 'photo',
            id_str: '600',
            media_url_https: 'https://pbs.twimg.com/media/photo.jpg',
          },
          video('700'),
        ])
      )
    );
    const service = new MediaExtractionService();
    const b = await service.extractFromClickedElement(target('unmarked'));
    expect(b.success).toBe(true);
    expect(b.clickedIndex).toBe(1);
    expect(b.mediaItems.map((item) => [item.type, item.metadata?.apiData])).toMatchObject([
      ['image', { tweet_id: '111' }],
      ['video', { tweet_id: '111' }],
      ['video', { tweet_id: '222' }],
    ]);
    const aTarget = target('ordinary');
    aTarget.setAttribute('poster', poster('800'));
    const a = await service.extractFromClickedElement(aTarget);
    expect(a.success).toBe(true);
    expect(a.clickedIndex).toBe(2);
    expect(a.mediaItems[2]?.url).toBe(source('800'));
  });

  it('keeps an animated GIF in direct B ahead of A while selecting each non-first owner exactly', async () => {
    respond(
      tweet(
        '222',
        [video('799'), video('800')],
        tweet('111', [
          {
            type: 'photo',
            id_str: '600',
            media_url_https: 'https://pbs.twimg.com/media/quote-photo.jpg',
          },
          { ...video('701'), type: 'animated_gif' },
          video('700'),
        ])
      )
    );
    const service = new MediaExtractionService();
    const gifTarget = target('unmarked');
    gifTarget.setAttribute('poster', poster('701'));
    const gif = await service.extractFromClickedElement(gifTarget);
    expect(requestedId()).toBe('222');
    expect(gif.success).toBe(true);
    expect(gif.clickedIndex).toBe(1);
    expect(gif.mediaItems.map((item) => [item.tweetId, item.url])).toEqual([
      ['111', 'https://pbs.twimg.com/media/quote-photo.jpg?format=jpg&name=orig'],
      ['111', source('701')],
      ['111', source('700')],
      ['222', source('799')],
      ['222', source('800')],
    ]);
    expect(gif.mediaItems[1]).toMatchObject({
      tweetId: '111',
      tweetUsername: 'author_111',
      tweetText: 'Post 111',
      tweetUrl: 'https://x.com/author_111/status/111',
      metadata: { apiData: { typeOriginal: 'animated_gif', tweet_id: '111' } },
    });

    const rootTarget = target('ordinary');
    rootTarget.setAttribute('poster', poster('800'));
    const root = await service.extractFromClickedElement(rootTarget);
    expect(root.success).toBe(true);
    expect(root.clickedIndex).toBe(4);
    expect(root.mediaItems.map((item) => [item.tweetId, item.url])).toEqual(
      gif.mediaItems.map((item) => [item.tweetId, item.url])
    );
    expect(root.mediaItems[4]).toMatchObject({
      tweetId: '222',
      tweetUsername: 'author_222',
      tweetText: 'Post 222',
      tweetUrl: 'https://x.com/author_222/status/222',
      url: source('800'),
    });
  });

  it('remaps an exact root photo past an unsafe entry, distinct source-reusing entities and an inserted quote', async () => {
    const photo = (id: string, url: string): TwitterMedia => ({
      type: 'photo',
      id_str: id,
      media_url_https: url,
    });
    respond(
      tweet(
        '222',
        [
          photo('500', 'https://evil.invalid/media/unsafe.jpg'),
          photo('600', 'https://pbs.twimg.com/media/duplicate.jpg?name=small'),
          photo('601', 'https://pbs.twimg.com/media/duplicate.jpg?name=large'),
          photo('700', 'https://pbs.twimg.com/media/selected.jpg?name=large'),
        ],
        tweet('111', [photo('900', 'https://pbs.twimg.com/media/quoted.jpg')])
      )
    );
    document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
      <a href="/author_222/status/222/photo/4"><img id="target" src="https://pbs.twimg.com/media/selected.jpg?name=large"></a></article>`;

    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('target')!
    );

    expect(requestedId()).toBe('222');
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(3);
    expect(result.mediaItems.map((item) => [item.tweetId, item.url])).toEqual([
      ['111', 'https://pbs.twimg.com/media/quoted.jpg?format=jpg&name=orig'],
      ['222', 'https://pbs.twimg.com/media/duplicate.jpg?format=jpg&name=orig'],
      ['222', 'https://pbs.twimg.com/media/duplicate.jpg?format=jpg&name=orig'],
      ['222', 'https://pbs.twimg.com/media/selected.jpg?format=jpg&name=orig'],
    ]);
    expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: '222',
      tweetUsername: 'author_222',
      tweetText: 'Post 222',
      tweetUrl: 'https://x.com/author_222/status/222',
    });
  });

  it.each([
    'missing',
    'foreign',
    'same-filename',
    'different-extension',
    'conflicting-source',
    'ambiguous',
    'shared-owner-source',
    'unrelated-root',
    'root-legacy-conflict',
    'quote-legacy-conflict',
    'deeper-quote',
  ])('fails closed for %s recovery evidence', async (kind) => {
    const clicked = target();
    if (kind === 'missing') {
      clicked.removeAttribute('poster');
    }
    if (kind === 'foreign') {
      clicked.setAttribute('poster', 'https://evil.example/amplify_video_thumb/700/img/poster.jpg');
    }
    if (kind === 'same-filename') {
      clicked.setAttribute('poster', poster('777'));
    }
    if (kind === 'different-extension') {
      clicked.setAttribute('poster', poster('700').replace('.jpg', '.png'));
    }
    if (kind === 'conflicting-source') {
      clicked.setAttribute('src', source('999'));
    }
    if (kind === 'ambiguous') {
      respond(
        tweet(
          '222',
          [],
          tweet('111', [video('700'), { ...video('701'), media_url_https: poster('700') }])
        )
      );
    }
    if (kind === 'shared-owner-source') {
      respond(
        tweet(
          '222',
          [{ ...video('800'), media_url_https: poster('700') }],
          tweet('111', [video('700')])
        )
      );
    }
    if (kind === 'unrelated-root') {
      respond(tweet('444', [], tweet('111', [video('700')])));
    }
    if (kind === 'root-legacy-conflict') {
      respond({ ...tweet('222', [], tweet('111', [video('700')])), legacy: { id_str: '333' } });
    }
    if (kind === 'quote-legacy-conflict') {
      respond(
        tweet('222', [], {
          ...tweet('111', [video('700')]),
          legacy: { id_str: '333', extended_entities: { media: [video('700')] } },
        })
      );
    }
    if (kind === 'deeper-quote') {
      respond(tweet('222', [], tweet('111', [], tweet('333', [video('700')]))));
    }
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
    expect(result.metadata?.error).toBeTruthy();
  });

  it('does not relabel a linkless playable quote as A during provider failure', async () => {
    httpGet.mockResolvedValue({ ok: false, status: 503, data: {} });
    const clicked = target('unmarked');
    clicked.setAttribute('src', source('700'));
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
  });

  it.each(['TweetUnavailable', 'TweetTombstone'])(
    'keeps the linkless quote owner unknown after a healthy %s response',
    async (__typename) => {
      respond({ __typename });
      const result = await new MediaExtractionService().extractFromClickedElement(target());
      expect(requestedId()).toBe('222');
      expect(result).toMatchObject({
        success: false,
        mediaItems: [],
        apiRequestOutcome: 'healthy',
        metadata: { strategy: 'api-media-unavailable', domRecovery: 'owner-unconfirmed' },
      });
    }
  );

  it('rejects conflicting attribute and permalink owners', async () => {
    const clicked = target('quote', true);
    clicked.dataset.tweetId = '222';
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
  });

  it('matches a lower-bitrate playable source only when the same B variant is returned', async () => {
    const high = video('700');
    const lowUrl = 'https://video.twimg.com/amplify_video/700/vid/low.mp4';
    respond(
      tweet(
        '222',
        [],
        tweet('111', [
          {
            ...high,
            video_info: {
              variants: [
                ...high.video_info!.variants,
                { content_type: 'video/mp4', bitrate: 10, url: lowUrl },
              ],
            },
          },
        ])
      )
    );
    const clicked = target('unmarked');
    clicked.setAttribute('src', lowUrl);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]?.url).toBe(source('700'));
  });

  it('honors cancellation after a successful delayed quote response', async () => {
    const controller = new AbortController();
    httpGet.mockImplementationOnce(async () => {
      controller.abort();
      return {
        ok: true,
        status: 200,
        data: { data: { tweetResult: { result: tweet('222', [], tweet('111', [video('700')])) } } },
      };
    });
    const result = await new MediaExtractionService().extractFromClickedElement(target(), {
      signal: controller.signal,
    });
    expect(result.success).toBe(false);
    expect(result.metadata?.error).toBe('Extraction cancelled');
  });

  it.each(['foreign-link', 'card', 'reply', 'adjacent'])(
    'does not borrow a quote owner across %s boundaries',
    async (kind) => {
      const clicked = target('unmarked');
      if (kind === 'foreign-link') {
        clicked.parentElement!.insertAdjacentHTML(
          'beforebegin',
          '<a href="https://evil.example/author/status/111">Foreign</a>'
        );
      }
      if (kind === 'card') {
        clicked.parentElement!.setAttribute('data-testid', 'card.wrapper');
      }
      if (kind === 'reply') {
        clicked.closest('article')!.outerHTML =
          `<article><a href="/author_222/status/222"><time>A</time></a></article><article><video id="target" poster="${poster('700')}"></video></article>`;
      }
      if (kind === 'adjacent') {
        clicked.closest('article')!.outerHTML =
          `<article><a href="/author_222/status/222"><time>A</time></a></article><video id="target" poster="${poster('700')}"></video>`;
      }
      const result = await new MediaExtractionService().extractFromClickedElement(
        document.getElementById('target')!
      );
      expect(result.success).toBe(false);
    }
  );

  it('retains click-time quote source/scope if DOM is replaced while transport is pending', async () => {
    let finish!: (value: unknown) => void;
    httpGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const clicked = target();
    const pending = new MediaExtractionService().extractFromClickedElement(clicked);
    await vi.waitFor(() => expect(httpGet).toHaveBeenCalledTimes(1));
    clicked.setAttribute('poster', poster('800'));
    clicked.setAttribute('src', source('800'));
    target('ordinary').setAttribute('poster', poster('800'));
    finish({
      ok: true,
      status: 200,
      data: {
        data: {
          tweetResult: { result: tweet('222', [video('800')], tweet('111', [video('700')])) },
        },
      },
    });
    const result = await pending;
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]?.url).toBe(source('700'));
  });

  it('keeps an exact A attachment in a generic clickable wrapper', async () => {
    respond(tweet('222', [video('700')], tweet('111', [video('800')])));
    const result = await new MediaExtractionService().extractFromClickedElement(target('unmarked'));
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(1);
    expect(result.mediaItems[1]).toMatchObject({ tweetId: '222', url: source('700') });
  });

  it('does not recover B through an ordinary non-clickable A wrapper', async () => {
    const result = await new MediaExtractionService().extractFromClickedElement(target('ordinary'));
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
  });

  it('recovers the exact direct-quote video behind the observed depth-18 role link', async () => {
    const outerId = '2112758636313534536';
    const quoteId = '2112518095336321079';
    const mediaId = '2112518058816552960';
    const livePoster = `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/s1WeGFt7GoIVbDHP.jpg`;
    const liveMp4 = `https://video.twimg.com/amplify_video/${mediaId}/vid/avc1/804x720/p5etOR4LqmkyEEXT.mp4`;
    const quoted: TwitterTweet = {
      ...tweet(quoteId, [
        {
          ...video(mediaId),
          media_url_https: livePoster,
          video_info: { variants: [{ content_type: 'video/mp4', bitrate: 100, url: liveMp4 }] },
        },
      ]),
      core: { user_results: { result: { legacy: { screen_name: 'quote_owner' } } } },
    };
    respond(tweet(outerId, [], quoted));
    const clicked = observedUnmarkedOverlay(livePoster, 18, 24);
    expect(document.querySelector('[data-testid="quoteTweet"]')).toBeNull();
    expect(clicked.closest('[role="link"]')).toBeTruthy();
    expect(document.querySelector(`a[href*="/status/${quoteId}"]`)).toBeNull();

    const context = new TweetInfoExtractor().extractContext(clicked);
    const evidence = captureClickedMediaEvidence(clicked);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(context?.tweetInfo.tweetId).toBe(outerId);
    expect(context?.ownership).toMatchObject({
      requestTweetId: outerId,
      ownerTweetId: null,
      scope: 'clickable',
    });
    expect(evidence).toMatchObject({
      mediaType: 'video',
      sourceKey: null,
      identityKeys: [`pbs.twimg.com/amplify_video_thumb/${mediaId}/img/s1WeGFt7GoIVbDHP.jpg`],
      invalidSource: false,
    });
    expect(requestedId()).toBe(outerId);
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: quoteId,
      tweetUsername: 'quote_owner',
      tweetText: `Post ${quoteId}`,
      tweetUrl: `https://x.com/quote_owner/status/${quoteId}`,
      url: liveMp4,
      sourceLocation: 'quoted',
      quotedTweetId: quoteId,
      quotedTweetUrl: `https://x.com/quote_owner/status/${quoteId}`,
      metadata: { apiData: { tweet_id: quoteId, quoteParentTweetId: outerId } },
    });
    expect(generateMediaFilename(result.mediaItems[result.clickedIndex!]!)).toMatch(
      /^quote_owner_2112518095336321079_\d+\.mp4$/u
    );
  });

  it.each([
    [16, true],
    [17, true],
    [18, true],
    [24, true],
    [25, false],
  ] as const)('bounds unmarked role-link ownership at ancestor %i', (depth, withinLimit) => {
    const clicked = observedUnmarkedOverlay(poster('700'), depth, 27);
    const context = new TweetInfoExtractor().extractContext(clicked);
    expect(context?.ownership.requestTweetId).toBe('2112758636313534536');
    expect(context?.ownership.ownerTweetId === null).toBe(withinLimit);
  });

  it('keeps an exact outer attachment inside a depth-18 generic role link', async () => {
    const outerId = '2112758636313534536';
    respond(tweet(outerId, [video('700')], tweet('111', [video('800')])));
    const clicked = observedUnmarkedOverlay(poster('700'), 18, 24);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(requestedId()).toBe(outerId);
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: outerId,
      url: source('700'),
    });
  });

  it('keeps an explicit quote permalink with a direct source and no poster', async () => {
    respond(tweet('111', [video('700')]));
    const clicked = observedUnmarkedOverlay(poster('700'), 18, 24);
    const player = clicked.closest<HTMLElement>('[data-testid="videoPlayer"]')!;
    const videoElement = player.querySelector('video')!;
    videoElement.removeAttribute('poster');
    videoElement.src = source('700');
    clicked
      .closest<HTMLElement>('[role="link"]')!
      .insertAdjacentHTML('afterbegin', '<a href="/author_111/status/111"><time>Quote</time></a>');
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(requestedId()).toBe('111');
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
      tweetId: '111',
      url: source('700'),
    });
  });

  it('does not promote a generic deep role link without a direct media identity', async () => {
    const clicked = observedUnmarkedOverlay(poster('700'), 18, 24);
    clicked
      .closest('[data-testid="videoPlayer"]')!
      .querySelector('video')!
      .removeAttribute('poster');
    const evidence = captureClickedMediaEvidence(clicked);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(evidence.identityKeys).toEqual([]);
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
  });

  it.each([true, false])(
    'bounds ambiguous nested-article recovery to a clickable parent=%s',
    async (clickable) => {
      document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
      <div ${clickable ? 'role="link"' : ''}><article>
        <a href="/author_111/status/111">B</a><a href="/author_333/status/333">Attribution</a>
        <video id="target" src="blob:https://x.com/nested" poster="${poster('700')}"></video>
      </article></div></article>`;
      const result = await new MediaExtractionService().extractFromClickedElement(
        document.getElementById('target')!
      );
      expect(result.success).toBe(clickable);
      if (clickable) {
        expect(requestedId()).toBe('222');
        expect(result.mediaItems[result.clickedIndex!]).toMatchObject({
          tweetId: '111',
          url: source('700'),
        });
      } else {
        expect(httpGet).not.toHaveBeenCalled();
      }
    }
  );

  it('does not use an ancestor CSS background to establish an unknown owner', async () => {
    const clicked = target();
    clicked.removeAttribute('poster');
    clicked
      .closest('[data-testid="quoteTweet"]')!
      .setAttribute('style', `background-image: url('${poster('700')}')`);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
  });

  it('does not promote a nested attribution timestamp over the direct quote owner', async () => {
    document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
      <div role="link"><article><a href="/author_111/status/111">B</a>
        <a href="/author_333/status/333"><time>Attribution</time></a>
        <video id="target" src="blob:https://x.com/nested" poster="${poster('700')}"></video>
      </article></div></article>`;
    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('target')!
    );
    expect(requestedId()).toBe('222');
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]?.tweetId).toBe('111');
  });

  it('refuses an unknown overlay containing multiple unmarked players', async () => {
    const clicked = target('unmarked');
    clicked.parentElement!.removeAttribute('data-testid');
    clicked.insertAdjacentHTML(
      'afterend',
      `<video poster="${poster('800')}"></video><span id="overlay">Overlay</span>`
    );
    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('overlay')!
    );
    expect(result.success).toBe(false);
  });

  it('does not expose a poster when the direct quote has no playable MP4 variant', async () => {
    respond(
      tweet(
        '222',
        [],
        tweet('111', [
          {
            ...video('700'),
            video_info: {
              variants: [
                {
                  content_type: 'application/x-mpegURL',
                  url: 'https://video.twimg.com/amplify_video/700/playlist.m3u8',
                },
              ],
            },
          },
        ])
      )
    );
    const result = await new MediaExtractionService().extractFromClickedElement(target());
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
  });

  it('keeps provider outage accounting and cooldown for unknown quote recovery', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const service = new MediaExtractionService();
    httpGet.mockResolvedValue({ ok: false, status: 503, data: {} });
    for (let attempt = 0; attempt < 3; attempt++) {
      await service.extractFromClickedElement(target());
    }
    expect(httpGet).toHaveBeenCalledTimes(3);
    respond(tweet('222', [], tweet('111', [video('700')])));
    expect((await service.extractFromClickedElement(target())).success).toBe(false);
    expect(httpGet).toHaveBeenCalledTimes(3);
    now += 60_000;
    const recovered = await service.extractFromClickedElement(target());
    expect(recovered.success).toBe(true);
    expect(recovered.mediaItems[recovered.clickedIndex!]?.tweetId).toBe('111');
    expect(httpGet).toHaveBeenCalledTimes(4);
  });

  it('rejects a blob player with contradictory direct src evidence', async () => {
    const clicked = target();
    Object.defineProperty(clicked, 'currentSrc', { get: () => 'blob:https://x.com/current' });
    clicked.setAttribute('src', source('800'));
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
  });

  it('rejects same-owner B attachments with an indistinguishable poster', async () => {
    respond(tweet('111', [video('700'), { ...video('701'), media_url_https: poster('700') }]));
    const result = await new MediaExtractionService().extractFromClickedElement(
      target('quote', true)
    );
    expect(result.success).toBe(false);
    expect(result.metadata?.strategy).toBe('api-media-ambiguous');
  });

  it('retains marked quote scope through an inner generic clickable wrapper', async () => {
    respond(tweet('222', [video('700')]));
    const clicked = target();
    const wrapper = document.createElement('div');
    wrapper.setAttribute('role', 'link');
    clicked.parentElement!.replaceWith(wrapper);
    wrapper.append(clicked);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
  });

  it.each(['card.wrapper', 'reply'])('does not promote article A inside %s', async (boundary) => {
    respond(tweet('222', [video('700')]));
    const clicked = target('unmarked');
    clicked.parentElement!.setAttribute('data-testid', boundary);
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it('does not use an unrelated untimed A status link as a quote request context', async () => {
    const clicked = target();
    document.querySelector('time')!.replaceWith('Unrelated link');
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it('keeps unconfirmed B out of A DOM recovery after provider failure', async () => {
    httpGet.mockResolvedValue({ ok: false, status: 503, data: {} });
    const b = target('unmarked');
    b.setAttribute('src', source('700'));
    const article = b.closest('article')!;
    article.insertAdjacentHTML('beforeend', `<video id="outer" src="${source('800')}"></video>`);
    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('outer')!
    );
    expect(result.success).toBe(true);
    expect(result.mediaItems.map((item) => [item.tweetId, item.url])).toEqual([
      ['222', source('800')],
    ]);
  });

  it.each([
    ['700', 'format=webp&name=small', true],
    ['777', 'format=webp&name=small', false],
    ['700', 'format=webp&format=png', false],
  ] as const)('checks X Web poster %s with %s against the quote', async (id, query, expected) => {
    const clicked = target();
    clicked.setAttribute('poster', poster(id).replace('.jpg', '?' + query));
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(expected);
    if (expected) {
      expect(result.mediaItems[result.clickedIndex!]?.tweetId).toBe('111');
    }
  });

  it.each([
    ['Asset_1', true],
    ['Other_2', false],
  ] as const)('checks the standalone GIF poster %s alongside its MP4', async (asset, expected) => {
    settings.mode = 'block-controls-only';
    const mp4 = 'https://video.twimg.com/tweet_video/Asset_1.mp4';
    const thumb = 'https://pbs.twimg.com/tweet_video_thumb/';
    respond(
      tweet('222', [
        {
          ...video('700'),
          type: 'animated_gif',
          media_url_https: thumb + 'Asset_1.jpg',
          video_info: { variants: [{ content_type: 'video/mp4', url: mp4 }] },
        },
      ])
    );
    document.body.innerHTML = `<article><a href="/author_222/status/222"><time>Now</time></a>
      <div><video src="${mp4}" poster="${thumb}${asset}?format=webp&name=large"></video>
        <div data-slot="xds-context-menu-trigger" data-press-control>
          <button aria-hidden="true" tabindex="-1"></button>
        </div>
      </div></article>`;
    const button = document.querySelector('button')!;
    const result = await new MediaExtractionService().extractFromClickedElement(button);
    expect(httpGet).toHaveBeenCalledOnce();
    // A mismatched API thumbnail still permits recovery of the exact DOM MP4.
    expect(result.success).toBe(true);
    const selected = result.mediaItems[result.clickedIndex!];
    expect(selected).toMatchObject({ tweetId: '222', url: mp4 });
    if (expected) {
      expect(selected?.metadata?.apiData).toMatchObject({
        tweet_id: '222',
        typeOriginal: 'animated_gif',
      });
    } else {
      expect(selected?.metadata?.apiData).toBeUndefined();
    }
  });

  it('recovers the adjacent GIF MP4 on a 403 while its loading poster is still visible', async () => {
    settings.mode = 'block-controls-only';
    httpGet.mockResolvedValue({ ok: false, status: 403, data: {} });
    const mp4 = 'https://video.twimg.com/tweet_video/Asset_1.mp4';
    const poster = 'https://pbs.twimg.com/tweet_video_thumb/Asset_1?format=webp&name=large';
    document.body.innerHTML = `<article><a href="/author_222/status/222"><time>Now</time></a>
      <div><video src="${mp4}" poster="${poster}"></video>
        <div data-slot="xds-context-menu-trigger" data-press-control>
          <button aria-hidden="true" tabindex="-1"></button>
          <div><img src="${poster}"></div>
        </div>
      </div></article>`;
    const button = document.querySelector('button')!;
    const result = await new MediaExtractionService().extractFromClickedElement(button);
    expect(httpGet).toHaveBeenCalledOnce();
    expect(result.success).toBe(true);
    expect(result.mediaItems).toMatchObject([{ tweetId: '222', url: mp4, type: 'video' }]);
    expect(result.clickedIndex).toBe(0);
  });

  it('rejects a rendered WebP shared by distinct JPEG and WebP originals', async () => {
    respond(
      tweet(
        '222',
        [],
        tweet('111', [
          video('700'),
          { ...video('701'), media_url_https: poster('700').replace('.jpg', '.webp') },
        ])
      )
    );
    const clicked = target();
    clicked.setAttribute('poster', poster('700').replace('.jpg', '?format=webp'));
    const result = await new MediaExtractionService().extractFromClickedElement(clicked);
    expect(result.success).toBe(false);
  });

  it('accepts a resolved protocol-relative B poster and an explicit format spelling', async () => {
    const base = document.createElement('base');
    base.href = 'https://x.com';
    document.head.append(base);
    try {
      const clicked = target();
      clicked.setAttribute(
        'poster',
        '//pbs.twimg.com/amplify_video_thumb/700/img/poster?format=jpg&name=small'
      );
      const result = await new MediaExtractionService().extractFromClickedElement(clicked);
      expect(result.success).toBe(true);
      expect(result.mediaItems[result.clickedIndex!]?.tweetId).toBe('111');
    } finally {
      base.remove();
    }
  });

  it.each(['allow-all', 'block-controls-only', 'block-all'])(
    'routes the observed unmarked native button through production extraction only in %s',
    async (mode) => {
      settings.mode = mode;
      document.body.innerHTML = `<article><a href="/author_222/status/222"><time>A</time></a>
        <div role="link"><article><a href="/author_111/status/111">B</a>
          <a href="/author_333/status/333">Attribution</a><div><div>
            <video poster="${poster('700')}"></video><button id="target">Native play</button>
          </div></div></article></div></article>`;
      const service = new MediaExtractionService();
      let result: Awaited<ReturnType<typeof service.extractFromClickedElement>> | undefined;
      let pending: Promise<void> | undefined;
      const button = document.getElementById('target')!;
      button.addEventListener('click', (event) => {
        pending = handleMediaClick(
          event as MouseEvent,
          {
            onMediaClick: async (element) => {
              result = await service.extractFromClickedElement(element);
            },
            onGalleryClose: () => {
              throw new Error('Unexpected gallery close');
            },
          },
          {
            enableKeyboard: true,
            enableMediaDetection: true,
            debugMode: false,
            preventBubbling: true,
            context: 'native-quote-regression',
          }
        );
      });
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      await pending;
      if (mode === 'allow-all') {
        expect(event.defaultPrevented).toBe(true);
        expect(requestedId()).toBe('222');
        expect(result?.success).toBe(true);
        expect(result?.mediaItems[result.clickedIndex!]).toMatchObject({
          tweetId: '111',
          url: source('700'),
        });
      } else {
        expect(event.defaultPrevented).toBe(false);
        expect(httpGet).not.toHaveBeenCalled();
      }
    }
  );
});
