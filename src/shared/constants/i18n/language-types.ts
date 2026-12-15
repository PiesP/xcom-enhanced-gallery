// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import type { Locale, LocaleInfo } from '@piesp/browser-core/locale';
import { isLocale, SUPPORTED_LOCALES } from '@piesp/browser-core/locale';

/**
 * Supported language codes for the application
 * These must match the available language files in the languages directory
 */
export const LANGUAGE_CODES = [
  'en',
  'ko',
  'ja',
  'zh-CN',
  'es',
  'ar',
] as const satisfies readonly Locale[];

/**
 * Base language code type derived from LANGUAGE_CODES
 */
export type BaseLanguageCode = (typeof LANGUAGE_CODES)[number];

/**
 * Supported language options including auto-detection
 */
export type SupportedLanguage = 'auto' | BaseLanguageCode;

export const LANGUAGE_OPTIONS = [
  'auto',
  ...LANGUAGE_CODES,
] as const satisfies readonly SupportedLanguage[];

/** Product locales use the provider's native names and text direction. */
export function getLanguageInfo(code: BaseLanguageCode): LocaleInfo {
  const info = SUPPORTED_LOCALES.find((locale) => locale.code === code);
  if (!info) {
    throw new Error(`Missing locale metadata for ${code}`);
  }
  return info;
}

/**
 * Translation schema contract shared across all languages
 * All language files must implement this exact structure
 */
export interface LanguageStrings {
  /** Toolbar strings */
  readonly tb: {
    /** Previous button */
    readonly prev: string;
    /** Next button */
    readonly next: string;
    /** Download button */
    readonly dl: string;
    /** Download all count message */
    readonly dlAllCt: string;
    /** Settings open button */
    readonly setOpen: string;
    /** Close button */
    readonly cls: string;
    /** Tweet text label */
    readonly twTxt: string;
    /** Tweet panel label */
    readonly twPanel: string;
    /** Tweet URL label */
    readonly twUrl: string;
    /** Fit original label */
    readonly fitOri: string;
    /** Fit width label */
    readonly fitW: string;
    /** Fit height label */
    readonly fitH: string;
    /** Fit container label */
    readonly fitC: string;
    /** Visible label for the effective image fit mode */
    readonly currentFit: string;
    /** Collection position of the displayed media item */
    readonly mediaPosition: string;
    /** Empty collection position */
    readonly noMedia: string;
    /** Gallery toolbar label */
    readonly galleryToolbar: string;
    /** Navigation and position control group */
    readonly navigationGroup: string;
    /** View fitting control group */
    readonly fitGroup: string;
    /** Download control group */
    readonly downloadGroup: string;
    /** Auxiliary control group */
    readonly auxGroup: string;
    /** Settings panel label */
    readonly settingsPanel: string;
    /** Persistent keyboard help controls and panel. */
    readonly helpOpen: string;
    readonly helpPanel: string;
    readonly helpClose: string;
  };
  /** Settings strings */
  readonly st: {
    /** Theme label */
    readonly th: string;
    /** Language label */
    readonly lang: string;
    /** Theme auto option */
    readonly thAuto: string;
    /** Theme light option */
    readonly thLt: string;
    /** Theme dark option */
    readonly thDk: string;
    /** Language auto option */
    readonly langAuto: string;
    /** Korean language option */
    readonly langKo: string;
    /** English language option */
    readonly langEn: string;
    /** Japanese language option */
    readonly langJa: string;
    /** Simplified Chinese language option */
    readonly langZhCn: string;
    /** Spanish language option */
    readonly langEs: string;
    /** Arabic language option */
    readonly langAr: string;
    /** Video click routing label */
    readonly videoClickMode: string;
    /** Keep recognized video clicks on X */
    readonly videoClickNative: string;
    /** Open eligible video surfaces in the gallery */
    readonly videoClickSurfaces: string;
    /** Include validated unmarked video buttons */
    readonly videoClickUnmarked: string;
    /** Mode boundaries and native control guidance */
    readonly videoClickHelp: string;
    /** Persisting the selected video click mode failed */
    readonly videoClickSaveError: string;
    /** Settings are active in this session but not saved */
    readonly unsavedSettings: string;
    /** Compact toolbar cue for unsaved session settings. */
    readonly unsavedSession: string;
    /** Retry saving the latest settings */
    readonly retrySettingsSave: string;
  };
  /** Message strings */
  readonly msg: {
    /** Error messages */
    readonly err: {
      /** Error title */
      readonly t: string;
      /** Error body */
      readonly b: string;
      /** Load media error title */
      readonly loadMedia: {
        /** Load media error title */
        readonly title: string;
        /** Load media error body */
        readonly body: string;
        readonly unsupported: string;
        readonly noMedia: string;
        readonly denied: string;
        readonly unreadable: string;
        readonly rateLimited: string;
        readonly deferred: string;
        readonly providerError: string;
        readonly resourceLimit: string;
        readonly transport: string;
        readonly ownerUnconfirmed: string;
        readonly mismatch: string;
        readonly cancelled: string;
        readonly nativeVideoRecovery: string;
        readonly nativeVideoControls: string;
        readonly nativeVideoEnabled: string;
      };
      /** Generic error title */
      readonly generic: string;
      /** Load gallery error title */
      readonly loadGallery: string;
      /** Settings unavailable error */
      readonly settingsUnavailable: {
        /** Settings unavailable title */
        readonly title: string;
        /** Settings unavailable body */
        readonly body: string;
      };
      /** Retry button label */
      readonly retry: string;
      /** No more retries button label */
      readonly noMoreRetries: string;
      /** Reset button label */
      readonly reset: string;
    };
    /** Keyboard shortcut messages */
    readonly kb: {
      /** Keyboard shortcuts title */
      readonly t: string;
      /** Previous shortcut */
      readonly prev: string;
      /** Next shortcut */
      readonly next: string;
      /** Close shortcut */
      readonly cls: string;
      /** Toggle help shortcut */
      readonly toggle: string;
      readonly firstLast: string;
      readonly five: string;
      readonly vertical: string;
      readonly playback: string;
      readonly focus: string;
      readonly context: string;
      readonly recovery: string;
    };
    /** Download messages */
    readonly dl: {
      readonly filenameNotice: {
        readonly label: string;
        readonly mismatch: string;
        readonly dismiss: string;
      };
      readonly bulkOutcome: {
        readonly titleHandedOff: string;
        readonly titleFailed: string;
        readonly previous: string;
        readonly scope: string;
        readonly scopeSupplementary: string;
        readonly counts: string;
        readonly browserHandoff: string;
        readonly noZip: string;
        readonly resourceLimit: string;
        readonly sourceUnavailable: string;
        readonly sourceFetchFailed: string;
        readonly zipSaveFailed: string;
        readonly zipSaveUnconfirmed: string;
        readonly other: string;
        readonly nextAction: string;
        readonly nextActionSupplementary: string;
        readonly recoverMissing: string;
        readonly dismiss: string;
        readonly cancelRecoveryAndDismiss: string;
        readonly details: string;
      };
      /** Observable download lifecycle labels */
      readonly status: {
        /** The app is preparing or handing off a download */
        readonly working: string;
        /** The browser accepted the download request */
        readonly handedOff: string;
        /** The download request failed before a successful handoff */
        readonly error: string;
      };
      /** Single file download messages */
      readonly one: {
        /** Single download error */
        readonly err: {
          /** Error title */
          readonly t: string;
          /** Error body */
          readonly b: string;
        };
      };
      /** All files failed messages */
      readonly allFail: {
        /** All fail title */
        readonly t: string;
        /** All fail body */
        readonly b: string;
      };
      /** Partial failure messages */
      readonly part: {
        /** Partial fail title */
        readonly t: string;
        /** Partial fail body */
        readonly b: string;
        /** Partial ZIP saved after reaching the browser resource limit */
        readonly resourceLimit: string;
      };
      /** No media item selected message */
      readonly noMedia: string;
      /** ZIP save failure fallback */
      readonly zipFail: string;
      /** Download memory-limit guidance */
      readonly resourceLimit: string;
      readonly sourceUnavailable: string;
    };
    /** Gallery messages */
    readonly gal: {
      /** Session-owned acquisition scope and displayed-item save source. */
      readonly sourceDetails: {
        readonly title: string;
        readonly shown: string;
        readonly knownSubset: string;
        readonly cdnOriginal: string;
        readonly bestMp4: string;
        readonly observed: string;
        readonly observedDetail: string;
        readonly unavailable: string;
        readonly unavailableDetail: string;
        readonly pending: string;
        readonly pendingDetail: string;
        readonly retryable: string;
        readonly retryableDetail: string;
      };
      readonly video: {
        readonly playbackFallback: string;
      };
      readonly observedQuality: {
        readonly title: string;
        readonly body: string;
      };
      /** DOM recovery observes only the currently available article or tile. */
      readonly partialRecovery: {
        readonly title: string;
        readonly body: string;
      };
      /** API reported supported and recognized unsupported media separately. */
      readonly knownSubset: {
        readonly title: string;
        readonly body: string;
      };
      /** Empty gallery title */
      readonly emptyT: string;
      /** Empty gallery description */
      readonly emptyD: string;
      /** Item label */
      readonly itemLbl: string;
      /** Load failure message */
      readonly loadFail: string;
      /** Localized media type for failure messages. */
      readonly mediaType: {
        readonly image: string;
        readonly video: string;
      };
      readonly entryFailureNext: string;
      readonly downloadFailureNext: string;
      readonly dismissFailure: string;
      /** Image gallery label */
      readonly imageGallery: string;
      /** Loading indicator label */
      readonly loading: string;
      /** Delayed acknowledgement while the clicked media is being resolved */
      readonly opening: string;
      /** Retry a failed image display request */
      readonly retryLoading: string;
      /** Guidance after the bounded image retries are exhausted */
      readonly retryExhausted: string;
      /** Open the failed image's original post in a new tab */
      readonly openOriginalPost: string;
      /** Video count label */
      readonly videoCount: string;
      /** Image count label */
      readonly imageCount: string;
      /** Hashtag label */
      readonly hashtagLabel: string;
    };
  };
}

/**
 * Type guard to check if a value is a valid base language code.
 * Accepts only a canonical product locale. Case and region handling belong to normalization.
 * @param value - Value to check
 * @returns True if value is a valid BaseLanguageCode
 */
export function isBaseLanguageCode(value: unknown): value is BaseLanguageCode {
  return isLocale(value) && LANGUAGE_CODES.some((code) => code === value);
}
