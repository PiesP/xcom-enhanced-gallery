// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview Gallery application orchestrator.
 */

import { GALLERY_READY_ATTRIBUTE } from '@constants/readiness';
import type { GalleryRenderer } from '@features/gallery/gallery-renderer';
import { startOpeningFeedback } from '@features/gallery/opening-feedback';
import {
  type EntryFailureAction,
  showEntryFailure,
} from '@features/gallery/entry-failure-feedback';
import { mergeAbortSignalsWithCleanup } from '@piesp/browser-core/error';
import { clampIndex } from '@piesp/browser-core/util';
import { getNotificationAdapter, notifySafely } from '@platform/index';
import { tryGetSettings } from '@shared/container/settings-registry';
import { isGalleryRecoveryActive } from '@shared/dom/utils';
import {
  galleryErrorReporter,
  mediaErrorReporter,
  normalizeErrorMessage,
} from '@shared/error/app-error-reporter';
import type { TranslationKey } from '@shared/i18n/types';
import { logger } from '@shared/logging/logger';
import { getLanguageService } from '@shared/services/language-service';
import { captureClickedMediaEvidence } from '@shared/services/media-extraction/determine-clicked-index';
import { getGalleryMediaActions } from '@shared/services/media-service';
import {
  closeGallery,
  disposeGallerySignals,
  gallerySignals,
  openGallery,
} from '@shared/state/signals/gallery.signals';
import type {
  MediaExtractionResult,
  MediaInfo,
  TweetClickContext,
} from '@shared/types/media.types';
import { disposeKeyboardDebouncer } from '@shared/utils/events/handlers/keyboard';
import {
  createGalleryLifecycle,
  type GalleryLifecycle,
} from '@shared/utils/events/lifecycle/gallery-lifecycle';
import { isProcessableMedia } from '@shared/utils/media/media-click-detector';
import { getMediaClickTarget } from '@shared/utils/media/media-click-target';
import { startNativeVideoRecovery } from '@shared/utils/media/native-video-recovery';

const failureStrategies = new Set([
  'media-extraction',
  'api-extraction',
  'api-extraction-failed',
  'api-media-ambiguous',
  'api-media-mismatch',
  'api-media-unavailable',
  'api-media-unsupported',
  'owner-unconfirmed',
  'dom-unavailable',
  'dom-clicked-media-unavailable',
  'dom-extraction-cancelled',
  'dom-extraction-failed',
]);

function mediaFailureMessage(kind: MediaExtractionResult['failureKind']): TranslationKey {
  switch (kind) {
    case 'unsupported-source':
      return 'msg.err.loadMedia.unsupported';
    case 'no-media':
      return 'msg.err.loadMedia.noMedia';
    case 'denied':
      return 'msg.err.loadMedia.denied';
    case 'unreadable':
      return 'msg.err.loadMedia.unreadable';
    case 'rate-limited':
      return 'msg.err.loadMedia.rateLimited';
    case 'deferred':
      return 'msg.err.loadMedia.deferred';
    case 'provider-error':
      return 'msg.err.loadMedia.providerError';
    case 'resource-limit':
      return 'msg.err.loadMedia.resourceLimit';
    case 'transport':
      return 'msg.err.loadMedia.transport';
    case 'owner-unconfirmed':
      return 'msg.err.loadMedia.ownerUnconfirmed';
    case 'mismatch':
      return 'msg.err.loadMedia.mismatch';
    case 'cancelled':
      return 'msg.err.loadMedia.cancelled';
    default:
      return 'msg.err.loadMedia.body';
  }
}

export class GalleryApp {
  private initialized = false;
  private readonly lifecycle: GalleryLifecycle = createGalleryLifecycle();
  private readonly renderer: GalleryRenderer;
  private mediaClickCounter = 0;
  private mediaClickAbortController: AbortController | null = null;
  private sessionEpoch = 0;
  private sessionAbortController: AbortController | null = null;
  private nativeVideoRecoveryDispose: (() => void) | null = null;
  private entryFailure: ReturnType<typeof showEntryFailure> = null;

  constructor(renderer: GalleryRenderer) {
    this.renderer = renderer;
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.sessionEpoch++;
    this.sessionAbortController = new AbortController();

    try {
      await this.setupEventHandlers();
      this.initialized = true;
      document.documentElement.setAttribute(GALLERY_READY_ATTRIBUTE, 'true');
    } catch (error) {
      galleryErrorReporter.critical(error, { code: 'GALLERY_APP_INIT_FAILED' });
      throw error;
    }
  }

  private async setupEventHandlers(): Promise<void> {
    const settings = tryGetSettings();
    const keyboardSetting = settings?.get('gallery.enableKeyboardNav');
    const enableKeyboard = typeof keyboardSetting === 'boolean' ? keyboardSetting : true;

    this.lifecycle.initialize(
      {
        onMediaClick: (element, _event, context) => this.handleMediaClick(element, context),
        onGalleryClose: () => this.close(),
      },
      {
        enableKeyboard,
        enableMediaDetection: true,
        debugMode: false,
        preventBubbling: true,
        context: 'gallery',
      }
    );
  }

  /** Resume one trusted click retained privately during extension bootstrap. */
  async resumeEarlyMediaClick(event: MouseEvent): Promise<void> {
    const target = getMediaClickTarget(event);
    if (
      !this.initialized ||
      !event.isTrusted ||
      !target?.isConnected ||
      isGalleryRecoveryActive() ||
      !isProcessableMedia(target, event)
    ) {
      return;
    }
    await this.handleMediaClick(target);
  }

  private async handleMediaClick(
    element: HTMLElement,
    clickContext?: TweetClickContext
  ): Promise<void> {
    this.entryFailure?.dispose();
    this.entryFailure = null;
    this.nativeVideoRecoveryDispose?.();
    this.nativeVideoRecoveryDispose = null;
    const evidence = captureClickedMediaEvidence(element);
    const videoClick = evidence.mediaType === 'video';
    const clickUrl = location.href;
    this.mediaClickAbortController?.abort();
    const clickController = new AbortController();
    this.mediaClickAbortController = clickController;
    const opId = ++this.mediaClickCounter;
    const epoch = this.sessionEpoch;
    const sessionSignal = this.sessionAbortController?.signal;
    const signalScope = sessionSignal
      ? mergeAbortSignalsWithCleanup([sessionSignal, clickController.signal])
      : { signal: clickController.signal, cleanup: () => undefined };
    // Transport can reject during navigation before pagehide runs session cleanup.
    const cancelOnNavigation = (): void => clickController.abort();
    window.addEventListener('beforeunload', cancelOnNavigation, {
      once: true,
      passive: true,
      signal: clickController.signal,
    });
    let stopOpeningFeedback = (): void => undefined;
    try {
      stopOpeningFeedback = startOpeningFeedback({
        element,
        signal: clickController.signal,
        isCurrent: () => this.isCurrentMediaClick(opId, epoch, clickController, clickUrl),
        text: getLanguageService().translate('msg.gal.opening'),
      });
      const mediaService = getGalleryMediaActions();
      const result = await mediaService.extractFromClickedElement(element, {
        clickContext,
        clickedMediaEvidence: evidence,
        signal: signalScope.signal,
      });

      if (!this.isCurrentMediaClick(opId, epoch, clickController, clickUrl)) {
        return;
      }
      stopOpeningFeedback();

      if (result.success && result.mediaItems.length > 0) {
        const recoveryScope = result.metadata?.recoveryScope;
        const apiMediaCount = result.metadata?.apiMediaCount;
        const scope =
          recoveryScope === 'visible-tile' || recoveryScope === 'visible-article'
            ? recoveryScope
            : result.metadata?.sourceType === 'twitter-api' &&
                typeof apiMediaCount === 'number' &&
                apiMediaCount > result.mediaItems.length
              ? 'api-supported-subset'
              : null;
        const partialRecovery = scope !== null;
        this.openGallery(result.mediaItems, result.clickedIndex, scope);
        const observedQuality = result.mediaItems.some(
          (media) =>
            media.downloadSource?.quality === 'observed' ||
            media.downloadSource?.quality === 'unverified-original'
        );
        if (partialRecovery || observedQuality) {
          const lang = getLanguageService();
          notifySafely(
            getNotificationAdapter(),
            lang.translate(
              scope === 'api-supported-subset'
                ? 'msg.gal.knownSubset.title'
                : partialRecovery
                  ? 'msg.gal.partialRecovery.title'
                  : 'msg.gal.observedQuality.title'
            ),
            partialRecovery
              ? lang.translate(
                  scope === 'api-supported-subset'
                    ? 'msg.gal.knownSubset.body'
                    : 'msg.gal.partialRecovery.body'
                ) + (observedQuality ? ` ${lang.translate('msg.gal.observedQuality.body')}` : '')
              : lang.translate('msg.gal.observedQuality.body')
          );
        }
      } else {
        // Exported browser logs collapse nested objects. Include only safe diagnostics in text.
        const { strategy, domRecovery } = result.metadata ?? {};
        const diagnostic = {
          failure: result.failureKind ?? 'unknown',
          strategy:
            typeof strategy === 'string' && failureStrategies.has(strategy) ? strategy : null,
          dom:
            typeof domRecovery === 'string' && failureStrategies.has(domRecovery)
              ? domRecovery
              : null,
          http: result.apiHttpStatus ?? null,
          post: Boolean(result.tweetInfo?.tweetId),
          type: evidence.mediaType,
          identity: Boolean(evidence.identityKeys?.length),
        };
        mediaErrorReporter.warn(
          new Error(`Media extraction returned no items ${JSON.stringify(diagnostic)}`),
          {
            code: 'MEDIA_EXTRACTION_EMPTY',
            metadata: { success: result.success, failureKind: result.failureKind },
          }
        );
        const lang = getLanguageService();
        const recovery = videoClick ? this.armVideoRecovery(opId, epoch, element, clickUrl) : null;
        const message =
          lang.translate(mediaFailureMessage(result.failureKind)) + (recovery?.message ?? '');
        this.showEntryFailure(element, opId, epoch, clickUrl, message, recovery?.action);
        notifySafely(getNotificationAdapter(), lang.translate('msg.err.loadMedia.title'), message);
      }
    } catch (error) {
      if (!this.isCurrentMediaClick(opId, epoch, clickController, clickUrl)) {
        return;
      }
      stopOpeningFeedback();
      mediaErrorReporter.error(error, { code: 'MEDIA_EXTRACTION_ERROR' });
      const lang = getLanguageService();
      const recovery = videoClick ? this.armVideoRecovery(opId, epoch, element, clickUrl) : null;
      this.showEntryFailure(
        element,
        opId,
        epoch,
        clickUrl,
        lang.translate('msg.err.loadMedia.body') + (recovery?.message ?? ''),
        recovery?.action
      );
      notifySafely(
        getNotificationAdapter(),
        lang.translate('msg.err.generic'),
        normalizeErrorMessage(error).slice(0, 240) + (recovery?.message ?? '')
      );
    } finally {
      stopOpeningFeedback();
      window.removeEventListener('beforeunload', cancelOnNavigation);
      signalScope.cleanup();
      if (this.mediaClickAbortController === clickController) {
        this.mediaClickAbortController = null;
      }
    }
  }

  private showEntryFailure(
    element: HTMLElement,
    opId: number,
    epoch: number,
    clickUrl: string,
    message: string,
    action?: EntryFailureAction
  ): void {
    const lang = getLanguageService();
    this.entryFailure = showEntryFailure({
      element,
      message,
      action,
      nextAction: lang.translate('msg.gal.entryFailureNext'),
      dismissLabel: lang.translate('msg.gal.dismissFailure'),
      // This message outlives extraction, but never its attempt/source/session.
      isCurrent: () =>
        this.initialized &&
        opId === this.mediaClickCounter &&
        epoch === this.sessionEpoch &&
        location.href === clickUrl &&
        !gallerySignals.isOpen,
    });
  }

  private isCurrentMediaClick(
    opId: number,
    epoch: number,
    controller: AbortController,
    clickUrl: string
  ): boolean {
    return (
      opId === this.mediaClickCounter &&
      epoch === this.sessionEpoch &&
      this.initialized &&
      location.href === clickUrl &&
      this.mediaClickAbortController === controller &&
      !controller.signal.aborted
    );
  }

  private armVideoRecovery(
    opId: number,
    epoch: number,
    element: HTMLElement,
    clickUrl: string
  ): { readonly message: string; readonly action?: EntryFailureAction } {
    const lang = getLanguageService();
    if (!tryGetSettings()) {
      return { message: ` ${lang.translate('msg.err.loadMedia.nativeVideoControls')}` };
    }
    const recovery = startNativeVideoRecovery({
      isCurrent: () =>
        this.initialized &&
        opId === this.mediaClickCounter &&
        epoch === this.sessionEpoch &&
        location.href === clickUrl &&
        element.isConnected &&
        !gallerySignals.isOpen,
      onEnabled: () => {
        this.entryFailure?.dismiss();
        this.entryFailure = null;
        notifySafely(
          getNotificationAdapter(),
          lang.translate('st.videoClickMode'),
          lang.translate('msg.err.loadMedia.nativeVideoEnabled')
        );
      },
      onError: (error) => {
        mediaErrorReporter.error(error, { code: 'NATIVE_VIDEO_MODE_SAVE_FAILED' });
        notifySafely(
          getNotificationAdapter(),
          lang.translate('msg.err.generic'),
          lang.translate('st.videoClickSaveError')
        );
      },
    });
    this.nativeVideoRecoveryDispose = recovery.dispose;
    return {
      message: ` ${lang.translate('msg.err.loadMedia.nativeVideoRecovery')}`,
      action: { label: lang.translate('st.videoClickNative'), activate: recovery.enable },
    };
  }

  openGallery(
    mediaItems: MediaInfo[],
    startIndex = 0,
    recoveryScope: 'visible-tile' | 'visible-article' | 'api-supported-subset' | null = null
  ): void {
    if (mediaItems.length === 0) {
      return;
    }
    this.entryFailure?.dispose();
    this.entryFailure = null;

    try {
      const validIndex = clampIndex(startIndex, mediaItems.length);
      if (recoveryScope) {
        openGallery(mediaItems, validIndex, recoveryScope);
      } else {
        openGallery(mediaItems, validIndex);
      }
    } catch (error) {
      galleryErrorReporter.error(error, {
        code: 'GALLERY_OPEN_FAILED',
        metadata: { itemCount: mediaItems.length, startIndex },
      });
      const lang = getLanguageService();
      notifySafely(
        getNotificationAdapter(),
        lang.translate('msg.err.loadGallery'),
        normalizeErrorMessage(error)
      );
      throw error;
    }
  }

  close(): void {
    this.entryFailure?.dispose();
    this.entryFailure = null;
    this.nativeVideoRecoveryDispose?.();
    this.nativeVideoRecoveryDispose = null;
    this.mediaClickAbortController?.abort();
    this.mediaClickAbortController = null;
    this.mediaClickCounter++;
    if (gallerySignals.isOpen) {
      closeGallery();
    }
  }

  async cleanup(): Promise<void> {
    this.entryFailure?.dispose();
    this.entryFailure = null;
    this.nativeVideoRecoveryDispose?.();
    this.nativeVideoRecoveryDispose = null;
    document.documentElement.removeAttribute(GALLERY_READY_ATTRIBUTE);
    if (gallerySignals.isOpen) {
      this.close();
    }

    // Abort all in-flight extraction requests for this session
    this.mediaClickAbortController?.abort();
    this.mediaClickAbortController = null;
    this.sessionAbortController?.abort();
    this.sessionAbortController = null;

    try {
      this.lifecycle.cleanup();
    } catch (error) {
      __DEV__ && logger.warn('[GalleryApp] Event cleanup failed:', error);
    }

    this.renderer.destroy();
    disposeGallerySignals();
    disposeKeyboardDebouncer();
    // Gallery borrows the page-wide MediaService. Cancel its in-flight download
    // requests while retaining completed cache entries and the extraction session.
    getGalleryMediaActions().cancelPendingMediaRequests();

    this.initialized = false;
    delete (globalThis as { xegGalleryDebug?: unknown }).xegGalleryDebug;
  }
}
