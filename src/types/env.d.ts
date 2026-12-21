// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/// <reference types="vite/client" />

/** Development mode flag injected by Vite build. */
declare const __DEV__: boolean;

/** True only in the Firefox extension bundles. */
declare const __FIREFOX_EXTENSION__: boolean;

/** Application version string from package.json. */
declare const __VERSION__: string;

/** Vite-injected environment variables and metadata. */
interface ImportMetaEnv {
  readonly PROD: boolean;
  readonly DEV: boolean;
  readonly MODE: string;
  readonly BASE_URL: string;
  readonly SSR: boolean;
}

/** Extended ImportMeta interface with Vite environment augmentation. */
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Packaged CRC module for Chromium content only. */
declare const __CRC32_WASM__: string;
