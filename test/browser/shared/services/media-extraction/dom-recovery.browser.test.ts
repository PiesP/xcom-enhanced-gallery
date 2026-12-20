// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import type { HttpRequestDetails } from '@platform/types';
import deepOverlayHtml from '../../../../fixtures/authenticated-x-layouts/video-deep-overlay.html?raw';
import { planBulkDownload } from '@shared/core/download/download-plan';
import { generateMediaFilename } from '@shared/core/filename/filename-utils';
import { captureClickedMediaEvidence } from '@shared/services/media-extraction/determine-clicked-index';
import { DOMFallbackExtractor } from '@shared/services/media-extraction/extractors/dom-fallback-extractor';
import { TweetInfoExtractor } from '@shared/services/media-extraction/extractors/tweet-info-extractor';
import { MediaExtractionService } from '@shared/services/media-extraction/media-extraction-service';
import {
  adjustClickedIndexAfterDeduplication,
  removeDuplicateMediaItems,
} from '@shared/utils/media/media-dimensions';
import {
  findMediaElementInDOM,
  selectMediaSourceUrl,
} from '@shared/utils/media/media-element-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const httpGet = vi.hoisted(() => vi.fn());
const originalHead = vi.hoisted(() => vi.fn<(details: HttpRequestDetails) => { abort(): void }>());
vi.mock('@platform/index', () => ({ getHttpRequestAdapter: () => ({ request: originalHead }) }));
vi.mock('@shared/services/http-request-service', () => ({
  getHttpRequestService: () => ({ get: httpGet }),
}));
vi.mock('@shared/services/media/twitter-auth/twitter-auth', () => ({
  getCsrfTokenAsync: vi.fn(async () => 'fixture'),
  resolveBearerToken: vi.fn(() => 'Bearer fixture'),
}));

// Source-derived synthetic markup; not an authenticated X DOM capture.
const photo = (id: string): string =>
  `<img id="${id}" src="https://pbs.twimg.com/media/${id}.jpg">`;
const video = (id: string): string =>
  `<video id="${id}" src="https://video.twimg.com/ext_tw_video/900/pu/vid/${id}.mp4"></video>`;

async function recover(id: string) {
  const target = document.getElementById(id)!;
  const owner = new TweetInfoExtractor().extract(target)!;
  expect(owner?.tweetId).toBe('222');
  return new DOMFallbackExtractor().extract(owner, target, {}, 'dom-regression');
}

describe('scoped DOM recovery', () => {
  beforeEach(() => {
    httpGet.mockReset();
    originalHead.mockReset().mockImplementation((details) => {
      if (details.method !== 'HEAD') {
        throw new Error('Only original-source HEAD requests are supported by this fixture');
      }
      queueMicrotask(() =>
        details.onload?.({
          finalUrl: details.url,
          readyState: 4,
          status: 200,
          statusText: '',
          responseHeaders: 'Content-Type: image/webp',
          response: '',
          responseText: '',
          readable: true,
        })
      );
      return { abort: vi.fn() };
    });
  });
  afterEach(() => document.body.replaceChildren());

  it('does not request a marked parent for a linkless nested article', async () => {
    document.body.innerHTML = `<article data-testid="tweet">
      <a href="/outer/status/111"><time>Outer</time></a>${photo('outer')}
      <article><div data-testid="tweetPhoto">${photo('orphan')}</div></article>
    </article>`;
    httpGet.mockResolvedValue({ ok: false, status: 403, data: {} });
    const target = document.getElementById('orphan')!;
    const result = await new MediaExtractionService().extractFromClickedElement(target);
    expect(httpGet).not.toHaveBeenCalled();
    expect(originalHead).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.mediaItems).toHaveLength(0);
  });

  it.each([
    {
      target: 'selected',
      expected: ['first', 'selected'],
      caption: 'Selected rendering',
      requests: ['selected', 'first'],
    },
    {
      target: 'outside',
      expected: ['outside'],
      caption: 'Other rendering',
      requests: ['outside'],
    },
  ])(
    'keeps the $target preview within its nearest rendering of a repeated post',
    async ({ target, expected, caption, requests }) => {
      const preview = (id: string) =>
        `<img id="${id}" src="https://pbs.twimg.com/media/${id}?format=webp&name=medium">`;
      document.body.innerHTML = `<article data-testid="tweet">
      <a href="/author/status/222"><time>Outer</time></a>
      <div data-testid="tweetText">Other rendering</div>${preview('outside')}
      <article>
        <a href="/author/status/222"><time>Inner</time></a>
        <div data-testid="tweetText">Selected rendering</div>${preview('first')}${preview('selected')}
      </article>
    </article>`;
      const result = await recover(target);
      expect(result.success).toBe(true);
      expect
        .soft(originalHead.mock.calls.map(([request]) => request.url))
        .toEqual(requests.map((id) => `https://pbs.twimg.com/media/${id}?format=webp&name=orig`));
      expect.soft(result.clickedIndex).toBe(expected.indexOf(target));
      expect(result.mediaItems).toMatchObject(
        expected.map((id) => ({
          tweetId: '222',
          tweetTextContent: caption,
          url: expect.stringContaining(`/media/${id}?`),
        }))
      );
    }
  );

  it('preserves interleaved document order and the clicked item', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><div>${video('v1')}${photo('p1')}${video('v2')}${photo('p2')}</div></article>`;
    const result = await recover('v2');
    expect(result.success).toBe(true);
    expect(result.mediaItems.map((item) => item.type)).toEqual([
      'video',
      'image',
      'video',
      'image',
    ]);
    expect(result.clickedIndex).toBe(2);
    expect(result.mediaItems[result.clickedIndex!]?.url).toContain('v2.mp4');
  });

  it('does not borrow a photo ordinal from a link wrapping a different article', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222/photo/8">
      <article><img id="selected" data-tweet-id="222" data-user="author"
        src="https://pbs.twimg.com/media/selected.jpg"></article>
    </a></article>`;
    const result = await recover('selected');
    expect(result.success).toBe(true);
    expect(result.mediaItems[0]?.attachmentOrdinal).toBeUndefined();
    expect(generateMediaFilename(result.mediaItems[0]!)).toMatch(
      /^author_222_source-[0-9a-f]{16}\.jpg$/u
    );
  });

  it('recovers only the trusted article-less tile with explicit partial scope', async () => {
    document.body.innerHTML = `<div><a href="/author/status/222/photo/2">${photo('selected')}</a><a href="/other/status/333/photo/1">${photo('neighbor')}</a></div>`;
    const result = await recover('selected');
    expect(result.success).toBe(true);
    expect(result.mediaItems).toHaveLength(1);
    expect(result.mediaItems[0]?.url).toContain('selected.jpg');
    expect(generateMediaFilename(result.mediaItems[0]!)).toBe('author_222_1.jpg');
    expect(result.metadata?.recoveryScope).toBe('visible-tile');
  });

  it('preserves the second photo in plain articles with sibling overlays', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><div>${photo('first')}<a href="/author/status/222/photo/1"></a></div><div>${photo('second')}<a href="/author/status/222/photo/2"></a></div></article>`;
    const result = await recover('second');
    expect(result.success).toBe(true);
    expect(result.clickedIndex).toBe(1);
    expect(result.mediaItems[1]?.attachmentOrdinal).toBeUndefined();
    expect(generateMediaFilename(result.mediaItems[1]!)).toMatch(
      /^author_222_source-[0-9a-f]{16}\.jpg$/u
    );
  });

  it('does not derive a filename from an excluded candidate or a partial DOM position', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><img src="https://pbs.twimg.com/profile_images/222/avatar.jpg"><img id="target" src="https://pbs.twimg.com/media/second.jpg?name=small"></article>`;
    const first = await recover('target');
    expect(first.success).toBe(true);
    expect(first.mediaItems).toHaveLength(1);
    expect(first.mediaItems[0]?.id).toBe('222_dom_1');
    const filename = generateMediaFilename(first.mediaItems[0]!);
    expect(filename).toMatch(/^author_222_source-[0-9a-f]{16}\.jpg$/u);

    document.querySelector('img[src*="profile_images"]')!.remove();
    const partial = await recover('target');
    expect(partial.mediaItems[0]?.id).toBe('222_dom_0');
    expect(generateMediaFilename(partial.mediaItems[0]!)).toBe(filename);

    document
      .getElementById('target')!
      .setAttribute('src', 'https://pbs.twimg.com/media/second?format=jpg&name=orig');
    const variant = await recover('target');
    expect(generateMediaFilename(variant.mediaItems[0]!)).toBe(filename);
    document
      .getElementById('target')!
      .setAttribute('src', 'https://pbs.twimg.com/media/second:small');
    const legacySize = await recover('target');
    expect(generateMediaFilename(legacySize.mediaItems[0]!)).toBe(filename);
  });

  it('uses the installed compact quote source key for an unpositioned DOM photo', async () => {
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222"><img id="target" src="https://pbs.twimg.com/media/CompactQuoteSelected?format=webp&name=medium"></a></article>';
    const result = await recover('target');
    expect(result.success).toBe(true);
    expect(result.mediaItems[0]?.attachmentOrdinal).toBeUndefined();
    expect(generateMediaFilename(result.mediaItems[0]!)).toBe(
      'author_222_source-2c5997cbd4186b55.webp'
    );
  });

  it('does not assign one photo link ordinal to multiple enclosed sources', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222/photo/2">${photo('first')}${photo('second')}</a></article>`;
    const result = await recover('second');
    expect(result.success).toBe(true);
    expect(result.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([undefined, undefined]);
    expect(generateMediaFilename(result.mediaItems[1]!)).toMatch(
      /^author_222_source-[0-9a-f]{16}\.jpg$/u
    );
  });

  it('downgrades repeated hints on separate distinct sources without changing the clicked item', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222/photo/1">${photo('first')}</a><a href="/author/status/222/photo/1">${photo('second')}</a></article>`;
    const result = await recover('second');
    expect(result.success).toBe(true);
    expect(result.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([undefined, undefined]);
    expect(result.clickedIndex).toBe(1);
    expect(result.mediaItems[1]?.url).toBe('https://pbs.twimg.com/media/second.jpg');
  });

  it('compares mixed photo/video hints in one observed owner collection', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222/photo/1">${photo('first')}</a><a href="/author/status/222/video/1">${video('second')}</a></article>`;
    const result = await recover('second');
    expect(result.success).toBe(true);
    expect(result.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([undefined, undefined]);
    document
      .querySelector('a[href$="video/1"]')!
      .setAttribute('href', '/author/status/222/video/2');
    const unambiguous = await recover('second');
    expect(unambiguous.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([0, 1]);
    expect(generateMediaFilename(unambiguous.mediaItems[1]!)).toBe('author_222_1.mp4');
  });

  it('does not pick an ordinal when duplicate representations have conflicting position links', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222/photo/1">${photo('same')}</a><a href="/author/status/222/photo/2"><img id="selected" src="https://pbs.twimg.com/media/same?format=jpg&name=small"></a></article>`;
    const result = await recover('selected');
    expect(result.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([undefined, undefined]);
    const unique = removeDuplicateMediaItems(result.mediaItems);
    expect(unique).toHaveLength(1);
    expect(
      adjustClickedIndexAfterDeduplication(result.mediaItems, unique, result.clickedIndex!)
    ).toBe(0);
    expect(generateMediaFilename(unique[0]!)).toBe(generateMediaFilename(result.mediaItems[1]!));
  });

  it('recovers one validated source ordinal across duplicate DOM representations', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/222/photo/2">${photo('same')}</a><img id="selected" src="https://pbs.twimg.com/media/same?format=jpg&name=small"></article>`;
    const result = await recover('selected');
    expect(result.mediaItems.map((item) => item.attachmentOrdinal)).toEqual([1, 1]);
    const unique = removeDuplicateMediaItems(result.mediaItems);
    expect(unique).toHaveLength(1);
    expect(generateMediaFilename(unique[0]!)).toBe('author_222_1.jpg');
    expect(
      adjustClickedIndexAfterDeduplication(result.mediaItems, unique, result.clickedIndex!)
    ).toBe(0);
  });

  it.each(['thumb', 'small', 'medium', 'large', 'orig', '900x900', '4096x4096'])(
    'preserves the ordinary fallback hash for supported legacy size %s',
    async (size) => {
      document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><img id="target" src="https://pbs.twimg.com/media/ABC:${size}?format=jpg"></article>`;
      const result = await recover('target');
      expect(generateMediaFilename(result.mediaItems[0]!)).toBe(
        'author_222_source-8658d42135ba67f1.jpg'
      );
      expect(result.mediaItems[0]?.downloadSource?.url).toBe(
        'https://pbs.twimg.com/media/ABC?format=jpg&name=orig'
      );
    }
  );

  it.each([
    'https://evil.invalid/author/status/222/photo/8',
    'http://x.com/author/status/222/photo/8',
    '/other/status/222/photo/8',
    '/author/status/222/photo/8/extra',
  ])('does not borrow an ordinal from a conflicting image link: %s', async (href) => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="${href}">${photo('target')}</a></article>`;
    const result = await new DOMFallbackExtractor().extract(
      {
        tweetId: '222',
        username: 'author',
        tweetUrl: 'https://x.com/author/status/222',
        extractionMethod: 'fixture',
        confidence: 1,
      },
      document.getElementById('target')!,
      {},
      'conflicting-link'
    );
    expect(result.success).toBe(true);
    expect(result.mediaItems[0]?.attachmentOrdinal).toBeUndefined();
    expect(generateMediaFilename(result.mediaItems[0]!)).toMatch(
      /^author_222_source-[0-9a-f]{16}\.jpg$/u
    );
  });

  it('rejects a different post link instead of borrowing its position', async () => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><a href="/author/status/333/photo/8">${photo('target')}</a></article>`;
    const result = await new DOMFallbackExtractor().extract(
      {
        tweetId: '222',
        username: 'author',
        tweetUrl: 'https://x.com/author/status/222',
        extractionMethod: 'fixture',
        confidence: 1,
      },
      document.getElementById('target')!,
      {},
      'other-post'
    );
    expect(result.success).toBe(false);
  });

  it.each(['https://x.com.evil.invalid/a/status/222/photo/1', '/author/status/333/photo/1'])(
    'rejects absent or conflicting ownership for %s',
    async (href) => {
      document.body.innerHTML = `<a href="${href}">${photo('target')}</a>`;
      const result = await new DOMFallbackExtractor().extract(
        {
          tweetId: '222',
          username: 'author',
          tweetUrl: 'https://x.com/author/status/222',
          extractionMethod: 'test',
          confidence: 1,
        },
        document.getElementById('target')!,
        {},
        'guard'
      );
      expect(result.success).toBe(false);
    }
  );

  it('never turns a blob-only video into another photo', async () => {
    document.body.innerHTML = `<a href="/author/status/222/video/1"><video id="target" src="blob:https://x.com/playback" poster="https://pbs.twimg.com/ext_tw_video_thumb/900/pu/img/poster.jpg"></video>${photo('other')}</a>`;
    const result = await recover('target');
    expect(result.success).toBe(false);
  });

  it.each([
    ['direct MP4', 'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4', true],
    [
      'matching format',
      'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?format=mp4',
      true,
    ],
    ['playlist', 'https://video.twimg.com/ext_tw_video/900/pu/vid/playlist.m3u8', false],
    ['unknown path', 'https://video.twimg.com/ext_tw_video/900/pu/vid/clip', false],
    ['image path', 'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.jpg', false],
    [
      'query conflict',
      'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?format=jpg',
      false,
    ],
    [
      'ambiguous format',
      'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?format=mp4&format=jpg',
      false,
    ],
    [
      'case-varied conflicting format',
      'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?FORMAT=jpg',
      false,
    ],
    [
      'case-varied duplicate format',
      'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?format=mp4&FORMAT=mp4',
      false,
    ],
    ['misleading query', 'https://video.twimg.com/ext_tw_video/900/pu/vid/clip?format=mp4', false],
  ])(
    'admits only a direct owned video save source after API denial: %s',
    async (_label, url, supported) => {
      httpGet.mockResolvedValue({ ok: false, status: 403, data: {} });
      document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><video id="target" src="${url}"></video></article>`;

      const result = await new MediaExtractionService().extractFromClickedElement(
        document.getElementById('target')!
      );

      expect(httpGet).toHaveBeenCalled();
      if (!supported) {
        expect(result.success).toBe(false);
        expect(result.mediaItems).toEqual([]);
        expect(planBulkDownload({ mediaItems: result.mediaItems }).items).toEqual([]);
        return;
      }
      expect(result.success).toBe(true);
      expect(result.metadata?.sourceType).toBe('dom-fallback');
      const selected = result.mediaItems[result.clickedIndex ?? -1];
      expect(selected?.downloadSource?.url).toBe(url);
      expect(generateMediaFilename(selected!)).toMatch(/\.mp4$/);
      expect(planBulkDownload({ mediaItems: result.mediaItems }).items).toEqual([
        expect.objectContaining({ url, desiredName: expect.stringMatching(/\.mp4$/) }),
      ]);
    }
  );

  it('keeps extensionless image query formats after API denial', async () => {
    httpGet.mockResolvedValue({ ok: false, status: 403, data: {} });
    const url = 'https://pbs.twimg.com/media/known-image?format=webp&name=large';
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><img id="target"></article>';
    const target = document.getElementById('target') as HTMLImageElement;
    target.src = url;
    const result = await new MediaExtractionService().extractFromClickedElement(target);
    expect(result.success).toBe(true);
    const selected = result.mediaItems[result.clickedIndex ?? -1];
    expect(selected?.type).toBe('image');
    expect(generateMediaFilename(selected!)).toMatch(/\.webp$/);
    expect(planBulkDownload({ mediaItems: result.mediaItems }).items[0]?.desiredName).toMatch(
      /\.webp$/
    );
  });

  it('does not borrow a valid API sibling photo for a selected contradictory video', async () => {
    const selectedSource = 'https://video.twimg.com/ext_tw_video/900/pu/vid/clip.mp4?format=jpg';
    const siblingSource = 'https://pbs.twimg.com/media/sibling?format=jpg&name=small';
    httpGet.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        data: {
          tweetResult: {
            result: {
              __typename: 'Tweet',
              rest_id: '222',
              core: {
                user_results: {
                  result: { legacy: { screen_name: 'author', name: 'author' } },
                },
              },
              legacy: {
                id_str: '222',
                full_text: 'Video and sibling photo',
                extended_entities: {
                  media: [
                    { type: 'photo', id_str: '901', media_url_https: siblingSource },
                    {
                      type: 'video',
                      id_str: '900',
                      media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/900/poster.jpg',
                      video_info: {
                        variants: [{ content_type: 'video/mp4', url: selectedSource }],
                      },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    });
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><img id="sibling"><video id="target"></video></article>';
    (document.getElementById('sibling') as HTMLImageElement).src = siblingSource;
    (document.getElementById('target') as HTMLVideoElement).src = selectedSource;
    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('target')!
    );
    expect(httpGet).toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
    expect(planBulkDownload({ mediaItems: result.mediaItems }).items).toEqual([]);
  });

  it('resolves the uniquely owned video from the actual deep X overlay click', () => {
    document.body.innerHTML = deepOverlayHtml;
    const target = document.querySelector<HTMLElement>('[data-capture-event-target="true"]');
    const player = target?.closest('[data-testid="videoPlayer"]');
    const video = player?.querySelector('video');
    expect(target).not.toBeNull();
    expect(player).not.toBeNull();
    expect(video).not.toBeNull();
    expect(findMediaElementInDOM(target!)).toBe(video);
    const evidence = captureClickedMediaEvidence(target!);
    expect(evidence.mediaType).toBe('video');
    expect(evidence.urls).toContain('media-901');
    expect(evidence.sourceKey).toBeNull();
  });

  it('does not choose between two videos in the captured click player', () => {
    document.body.innerHTML = deepOverlayHtml;
    const target = document.querySelector<HTMLElement>('[data-capture-event-target="true"]')!;
    const player = target.closest<HTMLElement>('[data-testid="videoPlayer"]')!;
    const second = document.createElement('video');
    second.src = 'blob:https://x.com/another-video';
    player.append(second);
    expect(findMediaElementInDOM(target)).toBeNull();
    expect(captureClickedMediaEvidence(target).mediaType).toBeNull();
  });

  it('keeps adjacent and nested players outside the clicked player ownership', () => {
    document.body.innerHTML = deepOverlayHtml;
    const target = document.querySelector<HTMLElement>('[data-capture-event-target="true"]')!;
    const player = target.closest<HTMLElement>('[data-testid="videoPlayer"]')!;
    const ownedVideo = player.querySelector('video')!;

    const adjacent = document.createElement('div');
    adjacent.dataset.testid = 'videoPlayer';
    adjacent.innerHTML = '<video src="blob:https://x.com/adjacent-video"></video>';
    player.after(adjacent);

    const nested = document.createElement('div');
    nested.dataset.testid = 'videoPlayer';
    nested.innerHTML =
      '<div data-nested-click></div><video src="blob:https://x.com/nested-video"></video>';
    player.append(nested);

    expect(findMediaElementInDOM(target)).toBe(ownedVideo);
    expect(findMediaElementInDOM(nested.querySelector<HTMLElement>('[data-nested-click]')!)).toBe(
      nested.querySelector('video')
    );
    expect(findMediaElementInDOM(adjacent)).toBe(adjacent.querySelector('video'));
  });

  it('keeps the explicit player video lookup within the descendant depth bound', () => {
    document.body.innerHTML = deepOverlayHtml;
    const target = document.querySelector<HTMLElement>('[data-capture-event-target="true"]')!;
    expect(findMediaElementInDOM(target, { maxAncestorHops: 0 })).toBeNull();
    expect(findMediaElementInDOM(target, { maxAncestorHops: 7 })).toBe(
      target.closest('[data-testid="videoPlayer"]')?.querySelector('video')
    );
    expect(findMediaElementInDOM(target, { maxDescendantDepth: 5 })).toBeNull();
    expect(findMediaElementInDOM(target, { maxDescendantDepth: 6 })).toBe(
      target.closest('[data-testid="videoPlayer"]')?.querySelector('video')
    );
  });

  it('does not search more than twelve ancestors for an explicit player', () => {
    const player = document.createElement('div');
    player.dataset.testid = 'videoPlayer';
    const video = document.createElement('video');
    player.append(video);
    let branch: HTMLElement = player;
    for (let i = 0; i < 13; i++) {
      const wrapper = document.createElement('div');
      branch.append(wrapper);
      branch = wrapper;
    }
    const target = document.createElement('div');
    branch.append(target);
    document.body.append(player);
    expect(target.closest('[data-testid="videoPlayer"]')).toBe(player);
    expect(findMediaElementInDOM(target)).toBeNull();
  });

  it.each([true, false])(
    'does not accept image replacement through a retained background (background: %s)',
    async (background) => {
      document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><div data-testid="tweetPhoto" ${background ? 'style="background-image: url(https://pbs.twimg.com/media/review-A.jpg)"' : ''}><img id="target" src="https://pbs.twimg.com/media/review-A.jpg"></div></article>`;
      const target = document.getElementById('target')!;
      const owner = new TweetInfoExtractor().extract(target)!;
      const clickedMediaEvidence = captureClickedMediaEvidence(target);
      target.setAttribute('src', 'https://pbs.twimg.com/media/review-B.jpg');
      const result = await new DOMFallbackExtractor().extract(
        owner,
        target,
        { clickedMediaEvidence },
        'replaced'
      );
      expect(result.success).toBe(false);
    }
  );

  it('recovers an unchanged image with a matching background', async () => {
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><div style="background-image: url(https://pbs.twimg.com/media/review-A.jpg)"><img id="target" src="https://pbs.twimg.com/media/review-A.jpg"></div></article>';
    const target = document.getElementById('target')!;
    const owner = new TweetInfoExtractor().extract(target)!;
    const result = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence: captureClickedMediaEvidence(target) },
      'unchanged'
    );
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]?.url).toBe(
      'https://pbs.twimg.com/media/review-A.jpg'
    );
  });

  it.each([false, true])(
    'recovers only an unchanged single child source (mutated: %s)',
    async (mutated) => {
      document.body.innerHTML =
        '<article><a href="/author/status/222"><time>Now</time></a><video id="target" preload="none"><source src="https://video.twimg.com/ext_tw_video/222/pu/vid/review-A.mp4" type="video/mp4"></video></article>';
      const target = document.getElementById('target')!;
      expect((target as HTMLVideoElement).currentSrc).toBe('');
      const owner = new TweetInfoExtractor().extract(target)!;
      const clickedMediaEvidence = captureClickedMediaEvidence(target);
      if (mutated) {
        target.querySelector('source')!.src =
          'https://video.twimg.com/ext_tw_video/222/pu/vid/review-B.mp4';
      }
      const result = await new DOMFallbackExtractor().extract(
        owner,
        target,
        { clickedMediaEvidence },
        'child-source'
      );
      expect(result.success).toBe(!mutated);
      if (!mutated) {
        expect(result.mediaItems[result.clickedIndex!]?.url).toContain('review-A.mp4');
      }
    }
  );

  it.each([
    'https://video.twimg.com/ext_tw_video/222/pu/vid/review-B.mp4',
    'https://evil.invalid/review-B.mp4',
  ])('rejects multiple unresolved child video sources, including %s', async (secondSource) => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><video id="target" preload="none"><source src="https://video.twimg.com/ext_tw_video/222/pu/vid/review-A.mp4"><source src="${secondSource}"></video></article>`;
    const target = document.getElementById('target')!;
    const owner = new TweetInfoExtractor().extract(target)!;
    const result = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence: captureClickedMediaEvidence(target) },
      'ambiguous-sources'
    );
    expect(result.success).toBe(false);
  });

  it('keeps video currentSrc precedence and rejects replacement despite a retained poster', async () => {
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><video id="target" src="https://video.twimg.com/ext_tw_video/222/pu/vid/review-B.mp4" poster="https://pbs.twimg.com/ext_tw_video_thumb/222/pu/img/poster-A.jpg"></video></article>';
    const target = document.getElementById('target') as HTMLVideoElement;
    let current = 'https://video.twimg.com/ext_tw_video/222/pu/vid/review-A.mp4';
    Object.defineProperty(target, 'currentSrc', { get: () => current });
    const owner = new TweetInfoExtractor().extract(target)!;
    const clickedMediaEvidence = captureClickedMediaEvidence(target);
    const unchanged = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence },
      'video-primary-source'
    );
    expect(unchanged.success).toBe(true);
    expect(unchanged.mediaItems[unchanged.clickedIndex!]?.url).toBe(current);
    current = target.src;
    const changed = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence },
      'video-replaced-source'
    );
    expect(changed.success).toBe(false);
  });

  it('keeps video identity when currentSrc initializes to its unchanged child source', async () => {
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><video id="target" preload="none"><source src="https://video.twimg.com/ext_tw_video/222/pu/vid/review-A.mp4"></video></article>';
    const target = document.getElementById('target') as HTMLVideoElement;
    const owner = new TweetInfoExtractor().extract(target)!;
    const clickedMediaEvidence = captureClickedMediaEvidence(target);
    Object.defineProperty(target, 'currentSrc', {
      configurable: true,
      get: () => 'https://video.twimg.com/ext_tw_video/222/pu/vid/review-A.mp4',
    });
    const result = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence },
      'initialized-current-source'
    );
    expect(result.success).toBe(true);
    expect(result.mediaItems[result.clickedIndex!]?.url).toContain('review-A.mp4');
  });

  it('uses currentSrc ahead of a conflicting src and refuses a different selected source', async () => {
    document.body.innerHTML =
      '<article><a href="/author/status/222"><time>Now</time></a><img id="target" src="https://pbs.twimg.com/media/review-B.jpg"></article>';
    const target = document.getElementById('target') as HTMLImageElement;
    let current = 'https://pbs.twimg.com/media/review-A.jpg?name=small';
    Object.defineProperty(target, 'currentSrc', { configurable: true, get: () => current });
    const owner = new TweetInfoExtractor().extract(target)!;
    const clickedMediaEvidence = captureClickedMediaEvidence(target);
    expect(selectMediaSourceUrl(target)).toBe(current);
    current = 'https://pbs.twimg.com/media/review-A?format=jpg&name=orig';
    const variant = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence },
      'variant'
    );
    expect(variant.success).toBe(true);
    expect(variant.mediaItems[variant.clickedIndex!]?.url).toBe(current);
    current = 'https://pbs.twimg.com/media/review-B.jpg';
    const changed = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence },
      'different-current'
    );
    expect(changed.success).toBe(false);
  });

  it.each([
    '<source src="https://evil.invalid/review-A.mp4">',
    '<source src="blob:https://x.com/review-A">',
    '',
  ])('rejects child-source video without a trusted original: %s', async (source) => {
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a><video id="target" poster="https://pbs.twimg.com/ext_tw_video_thumb/222/pu/img/poster.jpg">${source}</video></article>`;
    const target = document.getElementById('target')!;
    const owner = new TweetInfoExtractor().extract(target)!;
    const result = await new DOMFallbackExtractor().extract(
      owner,
      target,
      { clickedMediaEvidence: captureClickedMediaEvidence(target) },
      'untrusted-source'
    );
    expect(result.success).toBe(false);
  });

  it.each([
    ['foreign host', '<img id="target" src="https://evil.invalid/media/bad.jpg">'],
    ['lookalike host', '<img id="target" src="https://pbs.twimg.com.evil.invalid/media/bad.jpg">'],
    ['unsupported path', '<img id="target" src="https://pbs.twimg.com/profile_images/bad.jpg">'],
    ['credentials', '<img id="target" src="https://user@pbs.twimg.com/media/bad.jpg">'],
    ['unsafe scheme', '<img id="target" src="javascript:https://pbs.twimg.com/media/bad.jpg">'],
    [
      'poster-only video',
      '<video id="target" src="blob:https://x.com/bad" poster="https://pbs.twimg.com/ext_tw_video_thumb/222/pu/img/poster.jpg"></video>',
    ],
  ])('refuses %s after API denial without selecting a healthy neighbor', async (_label, target) => {
    httpGet.mockResolvedValue({ ok: false, status: 403, data: {} });
    document.body.innerHTML = `<article><a href="/author/status/222"><time>Now</time></a>
      ${target}<img src="https://pbs.twimg.com/media/neighbor.jpg"></article>`;

    const result = await new MediaExtractionService().extractFromClickedElement(
      document.getElementById('target')!
    );

    expect(httpGet).toHaveBeenCalledOnce();
    expect(result.success).toBe(false);
    expect(result.mediaItems).toEqual([]);
  });
});
