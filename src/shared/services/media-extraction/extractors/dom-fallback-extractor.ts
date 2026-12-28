// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview DOM Fallback Media Extractor
 * @description Extracts media directly from DOM when API extraction fails.
 * Primary use case: card images and other media not available via API.
 */

import { MEDIA } from '@constants/media';
import { TWEET_TEXT_SELECTOR, X_WEB_GIF_TRIGGER } from '@constants/selectors';
import { normalizeErrorMessage } from '@shared/error/app-error-reporter';
import { logger } from '@shared/logging/logger';
import {
  captureClickedMediaEvidence,
  getMediaSourceKey,
} from '@shared/services/media-extraction/determine-clicked-index';
import {
  getDomImageOriginalProbeUrl,
  markDomImageOriginalProbeLimit,
  resolveDomImageOriginal,
} from '@shared/services/media-extraction/extractors/dom-image-original';
import {
  closestLocalStatusLink,
  extractClickContext,
  extractTweetInfo,
} from '@shared/services/media-extraction/extractors/tweet-info-extractor';
import type {
  MediaExtractionOptions,
  MediaExtractionResult,
  MediaExtractorStrategy,
  MediaInfo,
  TweetInfo,
} from '@shared/types/media.types';
import { createFailureResult } from '@shared/types/media.types';
import { isDirectMp4Source } from '@shared/utils/media/direct-mp4-source';
import {
  extractMediaUrlFromElement,
  findMediaElementInDOM,
  isMediaElement,
  type MediaElement,
  selectMediaSourceUrl,
} from '@shared/utils/media/media-element-utils';
import {
  getCanonicalPhotoIdentity,
  getImageDownloadSource,
} from '@shared/utils/media/media-source';
import { getOwnedNavigationOrdinal } from '@shared/utils/media/media-url-utils';
import { findNativeVideoControlMedia } from '@shared/utils/media/native-video-control';
import { isVideoPreview, isVideoThumbnailUrl } from '@shared/utils/media/video-preview';
import { isValidMediaUrl } from '@shared/utils/url/validator';

function findClickedMedia(target: HTMLElement): MediaElement | null {
  // Generic traversal reaches the loading image before the adjacent GIF video.
  if (target.parentElement?.matches(X_WEB_GIF_TRIGGER)) {
    return findNativeVideoControlMedia(target)?.video ?? null;
  }
  return findMediaElementInDOM(target);
}

// A single selector list retains document order across images and videos.
const DOM_MEDIA_SELECTOR = [
  ...MEDIA.HOSTS.MEDIA_CDN.map((host) => `img[src*="${host}"]`),
  'video',
].join(', ');

function getOwnedAttachmentOrdinal(element: MediaElement, tweetInfo: TweetInfo): number | null {
  const link = closestLocalStatusLink(element);
  if (!link || link.querySelectorAll('img, video').length !== 1) {
    return null;
  }
  return getOwnedNavigationOrdinal(
    link.getAttribute('href') ?? '',
    tweetInfo.tweetId,
    tweetInfo.username,
    element instanceof HTMLImageElement ? 'photo' : 'video'
  );
}

/** An owned element stays in the map even when the DOM supplies no unique ordinal. */
function getOwnedObservedOrdinals(
  elements: readonly MediaElement[],
  tweetInfo: TweetInfo
): ReadonlyMap<MediaElement, number | null> {
  const observations = elements.flatMap((element) => {
    if (extractClickContext(element)?.ownership.ownerTweetId !== tweetInfo.tweetId) {
      return [];
    }
    const ordinal = getOwnedAttachmentOrdinal(element, tweetInfo);
    const source =
      element instanceof HTMLVideoElement
        ? selectMediaSourceUrl(element)
        : extractMediaUrlFromElement(element);
    const key = source ? (getCanonicalPhotoIdentity(source) ?? getMediaSourceKey(source)) : null;
    return [{ element, ordinal, key }];
  });
  const sourcesAtOrdinal = new Map<number, Set<string>>();
  const ordinalsForSource = new Map<string, Set<number>>();
  for (const { ordinal, key } of observations) {
    if (!key || ordinal === null) {
      continue;
    }
    const sources = sourcesAtOrdinal.get(ordinal) ?? new Set<string>();
    sources.add(key);
    sourcesAtOrdinal.set(ordinal, sources);
    const ordinals = ordinalsForSource.get(key) ?? new Set<number>();
    ordinals.add(ordinal);
    ordinalsForSource.set(key, ordinals);
  }
  return new Map(
    observations.map(({ element, key }) => {
      const ordinals = key ? ordinalsForSource.get(key) : undefined;
      const ordinal = ordinals?.size === 1 ? ordinals.values().next().value : undefined;
      const uniqueOrdinal = ordinal !== undefined && sourcesAtOrdinal.get(ordinal)?.size === 1;
      return [element, uniqueOrdinal ? ordinal : null] as const;
    })
  );
}

function getSourceFilenameKey(url: string): string | null {
  const source =
    getMediaSourceKey(url)?.replace(
      /:(?:thumb|small|medium|large|orig|900x900|4096x4096)$/iu,
      ''
    ) ?? null;
  if (!source) {
    return null;
  }
  // Hash the canonical CDN path; display size and query variants retain one identity.
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < source.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(source.charCodeAt(i))) * 0x100000001b3n);
  }
  return `source-${hash.toString(16).padStart(16, '0')}`;
}

/**
 * Create MediaInfo from DOM media element
 * @param element - Media element (img or video)
 * @param tweetInfo - Tweet metadata
 * @param index - Media index in array
 * @param tweetTextContent - Tweet text content
 */
function createMediaInfoFromDOM(
  element: MediaElement,
  tweetInfo: TweetInfo,
  index: number,
  tweetTextContent?: string,
  attachmentOrdinal?: number
): MediaInfo | null {
  try {
    // A video's poster is a matching hint, not a playable fallback source.
    const mediaUrl =
      element instanceof HTMLVideoElement
        ? selectMediaSourceUrl(element)
        : extractMediaUrlFromElement(element);
    if (!mediaUrl || !isValidMediaUrl(mediaUrl)) {
      return null;
    }
    if (element instanceof HTMLVideoElement) {
      const videoUrl = new URL(mediaUrl);
      // A DOM video can play a playlist or an unknown source, but neither is a
      // verified direct download. The filename code trusts ?format first, so a
      // conflicting or ambiguous query must not relabel a selected MP4 path.
      if (!isDirectMp4Source(videoUrl)) {
        return null;
      }
    }

    if (
      isVideoThumbnailUrl(mediaUrl) ||
      (element instanceof HTMLImageElement && isVideoPreview(element))
    ) {
      return null;
    }
    const mediaType = element.tagName.toLowerCase() === 'video' ? 'video' : 'image';
    const downloadSource =
      mediaType === 'image'
        ? getImageDownloadSource(mediaUrl, 'dom')
        : { url: mediaUrl, quality: 'observed' as const, provenance: 'dom' as const };
    const attachmentSourceKey = getSourceFilenameKey(mediaUrl);

    // Extract dimensions if available
    let width: number | undefined;
    let height: number | undefined;

    if (element instanceof HTMLImageElement) {
      width = element.naturalWidth || element.width || undefined;
      height = element.naturalHeight || element.height || undefined;
    } else if (element instanceof HTMLVideoElement) {
      width = element.videoWidth || element.width || undefined;
      height = element.videoHeight || element.height || undefined;
    }

    // Extract alt text — prefer actual DOM alt attribute over synthetic label
    const domAlt =
      element instanceof HTMLImageElement && element.alt?.trim() ? element.alt.trim() : undefined;

    return {
      id: `${tweetInfo.tweetId}_dom_${index}`,
      url: mediaUrl,
      type: mediaType,
      filename: '',
      ...(attachmentOrdinal !== undefined ? { attachmentOrdinal } : {}),
      ...(attachmentSourceKey ? { attachmentSourceKey } : {}),
      tweetUsername: tweetInfo.username,
      tweetId: tweetInfo.tweetId,
      tweetUrl: tweetInfo.tweetUrl,
      tweetText: undefined,
      tweetTextContent,
      originalUrl: downloadSource.url || mediaUrl,
      downloadSource,
      thumbnailUrl: mediaUrl,
      alt: domAlt || `${mediaType} ${index + 1}`,
      ...(width && height && { width, height }),
      metadata: {
        domIndex: index,
        extractionSource: 'dom-fallback',
        elementTag: element.tagName.toLowerCase(),
      },
    };
  } catch (error) {
    if (__DEV__) {
      logger.warn('[DOMFallbackExtractor] Failed to create MediaInfo from element:', error);
    }
    return null;
  }
}

/**
 * DOM Fallback Extractor
 * Extracts media directly from DOM when API is unavailable.
 */
export class DOMFallbackExtractor implements MediaExtractorStrategy {
  async extract(
    tweetInfo: TweetInfo,
    clickedElement: HTMLElement,
    options: MediaExtractionOptions,
    extractionId: string
  ): Promise<MediaExtractionResult> {
    try {
      if (__DEV__) {
        logger.debug(`[DOMFallbackExtractor] ${extractionId}: Starting DOM extraction`, {
          tweetId: tweetInfo.tweetId,
        });
      }

      // Step 1: Find the tweet container
      const article = clickedElement.closest('article');

      const anchor = closestLocalStatusLink(clickedElement);
      const anchorOwner = anchor ? extractTweetInfo(anchor) : null;
      // Article-less recovery is bounded to a positively owned enclosing link.
      const tile = anchorOwner?.tweetId === tweetInfo.tweetId ? anchor : null;
      const tweetContainer = article ?? tile;
      const currentOwner = extractClickContext(clickedElement);
      if (!tweetContainer || currentOwner?.ownership.ownerTweetId !== tweetInfo.tweetId) {
        return createFailureResult(
          'No tweet container found',
          'dom-fallback',
          'dom-extraction-failed'
        );
      }

      // The same post may be rendered twice. Match the clicked article as well as the ID.
      const inClickedArticle = (element: HTMLElement) => element.closest('article') === article;
      const ownedText = Array.from(
        tweetContainer.querySelectorAll<HTMLElement>(TWEET_TEXT_SELECTOR)
      ).filter(
        (element) =>
          inClickedArticle(element) &&
          extractClickContext(element)?.ownership.ownerTweetId === tweetInfo.tweetId
      );
      const tweetTextContent =
        ownedText.length === 1 ? ownedText[0]?.textContent?.trim() || undefined : undefined;

      // Step 3: Find all media elements in the container
      const mediaElements = Array.from(
        tweetContainer.querySelectorAll<HTMLElement>(DOM_MEDIA_SELECTOR)
      ).filter(
        (element): element is MediaElement => isMediaElement(element) && inClickedArticle(element)
      );

      if (mediaElements.length === 0) {
        return createFailureResult(
          'No media elements found in DOM',
          'dom-fallback',
          'dom-extraction-failed'
        );
      }

      // Step 4: Convert media elements to MediaInfo objects
      // Build mapping from element to mediaItems index
      const mediaItems: MediaInfo[] = [];
      const elementToIndexMap = new Map<MediaElement, number>();
      // Inspect the observed owner collection before original-source filtering.
      const ownedOrdinals = getOwnedObservedOrdinals(mediaElements, tweetInfo);

      for (let i = 0; i < mediaElements.length; i++) {
        const element = mediaElements[i];
        if (!element) {
          continue;
        }
        const ordinal = ownedOrdinals.get(element);
        if (ordinal === undefined) {
          continue;
        }

        const mediaInfo = createMediaInfoFromDOM(
          element,
          tweetInfo,
          i,
          tweetTextContent,
          ordinal ?? undefined
        );
        if (mediaInfo) {
          elementToIndexMap.set(element, mediaItems.length);
          mediaItems.push(mediaInfo);
        }
      }

      if (mediaItems.length === 0) {
        return createFailureResult(
          'No valid media items extracted from DOM',
          'dom-fallback',
          'dom-extraction-failed'
        );
      }

      // Step 5: Determine which media was clicked
      const clickedMedia = findClickedMedia(clickedElement);
      const mappedIndex = clickedMedia ? elementToIndexMap.get(clickedMedia) : undefined;
      if (mappedIndex === undefined) {
        return createFailureResult(
          'Clicked media is not available as an original DOM source',
          'dom-fallback',
          'dom-clicked-media-unavailable'
        );
      }
      const clickedIndex = mappedIndex;

      if (options.clickedMediaEvidence) {
        const currentEvidence = captureClickedMediaEvidence(clickedElement);
        const selectedSource = mediaItems[clickedIndex]?.url ?? null;
        if (
          currentEvidence.mediaType !== options.clickedMediaEvidence.mediaType ||
          !options.clickedMediaEvidence.sourceKey ||
          currentEvidence.sourceKey !== options.clickedMediaEvidence.sourceKey ||
          getMediaSourceKey(selectedSource) !== options.clickedMediaEvidence.sourceKey
        ) {
          return createFailureResult(
            'Clicked media changed during extraction',
            'dom-fallback',
            'dom-clicked-media-unavailable'
          );
        }
      }

      // The clicked photo gets first claim on a four-source budget. Duplicate
      // tiles share a probe while retaining their own identity and order.
      const resolvedByUrl = new Map<string, Promise<MediaInfo>>();
      const resolutions: Array<Promise<void>> = [];
      const orderedIndices = [
        clickedIndex,
        ...mediaItems.map((_, index) => index).filter((index) => index !== clickedIndex),
      ];
      for (const index of orderedIndices) {
        const media = mediaItems[index];
        if (!media) {
          continue;
        }
        const original = getDomImageOriginalProbeUrl(media);
        if (!original) {
          continue;
        }
        let task = resolvedByUrl.get(original);
        if (!task && resolvedByUrl.size >= 4) {
          mediaItems[index] = markDomImageOriginalProbeLimit(media, original);
          continue;
        }
        if (!task) {
          task = resolveDomImageOriginal(media, options.signal);
          resolvedByUrl.set(original, task);
        }
        resolutions.push(
          task.then((resolved) => {
            mediaItems[index] = {
              ...media,
              originalUrl: resolved.originalUrl ?? original,
              ...(resolved.downloadSource ? { downloadSource: resolved.downloadSource } : {}),
              metadata: {
                ...media.metadata,
                originalSourceResolution: resolved.metadata?.originalSourceResolution,
              },
            };
          })
        );
      }
      await Promise.all(resolutions);
      if (options.signal?.aborted) {
        return createFailureResult(
          'DOM extraction cancelled',
          'dom-fallback',
          'dom-extraction-cancelled'
        );
      }

      // Network callbacks may settle after navigation or after the clicked tile changes.
      const currentClicked = findClickedMedia(clickedElement);
      const currentOwnerAfterProbe = extractClickContext(clickedElement);
      const currentSource = currentClicked ? extractMediaUrlFromElement(currentClicked) : null;
      const currentContainer = article
        ? clickedElement.closest('article')
        : closestLocalStatusLink(clickedElement);
      if (
        !clickedElement.isConnected ||
        !currentClicked?.isConnected ||
        !tweetContainer.isConnected ||
        currentContainer !== tweetContainer ||
        currentClicked !== clickedMedia ||
        currentOwnerAfterProbe?.ownership.ownerTweetId !== tweetInfo.tweetId ||
        getMediaSourceKey(currentSource) !==
          getMediaSourceKey(mediaItems[clickedIndex]?.url ?? null) ||
        (options.clickedMediaEvidence &&
          captureClickedMediaEvidence(clickedElement).sourceKey !==
            options.clickedMediaEvidence.sourceKey)
      ) {
        return createFailureResult(
          'Clicked media changed during extraction',
          'dom-fallback',
          'dom-clicked-media-unavailable'
        );
      }

      if (__DEV__) {
        logger.info(
          `[DOMFallbackExtractor] ${extractionId}: Extracted ${mediaItems.length} items`,
          {
            clickedIndex,
          }
        );
      }

      return {
        success: true,
        mediaItems,
        clickedIndex,
        metadata: {
          extractedAt: performance.now(),
          sourceType: 'dom-fallback',
          strategy: 'dom-extraction',
          domMediaCount: mediaItems.length,
          recoveryScope: article ? 'visible-article' : 'visible-tile',
        },
        tweetInfo,
      };
    } catch (error) {
      if (__DEV__) {
        logger.warn(`[DOMFallbackExtractor] ${extractionId}: DOM extraction failed:`, error);
      }
      return createFailureResult(
        normalizeErrorMessage(error),
        'dom-fallback',
        'dom-extraction-failed'
      );
    }
  }
}
