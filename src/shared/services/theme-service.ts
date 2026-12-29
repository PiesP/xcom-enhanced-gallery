// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * @fileoverview Theme service: system theme detection and application
 */

import type { ThemeSetting } from '@constants/setting-options';
import { isThemeSetting } from '@constants/setting-options';
import { tryGetSettings } from '@shared/container/settings-registry';
import { syncThemeAttributes } from '@shared/dom/theme';
import { logger } from '@shared/logging/logger';
import { getEventManager } from '@shared/services/event-manager';
import { createSingleton } from '@shared/services/singleton-base';
export type ThemeChangeListener = (theme: 'light' | 'dark', setting: ThemeSetting) => void;

interface SettingsBinding {
  get(key: string): unknown;
  set(key: string, value: unknown): Promise<void> | void;
  subscribe?(listener: (event: { key: string; newValue: unknown }) => void): () => void;
}

export class ThemeService {
  private _initialized = false;
  private currentTheme: 'light' | 'dark' = 'light';
  private themeSetting: ThemeSetting = 'auto';
  private readonly listeners: Set<ThemeChangeListener> = new Set();
  private settings: SettingsBinding | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  private mediaQueryList: MediaQueryList | null = null;
  private mediaQueryListener: ((event: MediaQueryListEvent) => void) | null = null;
  private domEventsController: AbortController | null = null;

  constructor() {
    this.mediaQueryList =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
  }

  async initialize(): Promise<void> {
    if (this._initialized) {
      return;
    }

    const svc = tryGetSettings();
    if (svc) {
      this.bindSettingsService(svc);
    }

    // Re-create mediaQueryList if destroyed (supports destroy → reinitialize cycles)
    if (!this.mediaQueryList) {
      this.mediaQueryList =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-color-scheme: dark)')
          : null;
    }

    // Read stored theme setting before applying defaults
    if (this.settings) {
      const stored = this.settings.get('gallery.theme');
      if (isThemeSetting(stored) && stored !== this.themeSetting) {
        this.themeSetting = stored;
      }
    }

    this.initializeSystemDetection();
    this.applyCurrentTheme(true);
    this._initialized = true;
  }

  destroy(): void {
    this.cleanup();
    this._initialized = false;
  }

  isInitialized(): boolean {
    return this._initialized;
  }

  bindSettingsService(svc: SettingsBinding): void {
    if (!svc || this.settings === svc) {
      return;
    }
    this.unsubscribeSettings?.();
    this.settings = svc;
    this.unsubscribeSettings =
      svc.subscribe?.((event) => {
        if (event.key === 'gallery.theme' && isThemeSetting(event.newValue)) {
          this.setTheme(event.newValue, { persist: false });
        }
      }) ?? null;

    const settingsTheme = svc.get('gallery.theme');
    if (isThemeSetting(settingsTheme) && settingsTheme !== this.themeSetting) {
      this.setTheme(settingsTheme, { force: true, persist: false });
    }
  }

  setTheme(setting: string, options?: { force?: boolean; persist?: boolean }): void {
    const normalized = isThemeSetting(setting) ? setting : 'light';
    this.themeSetting = normalized;

    if (options?.persist !== false && this.settings) {
      const result = this.settings.set('gallery.theme', this.themeSetting);
      if (result instanceof Promise) {
        result.catch((error: unknown) => {
          __DEV__ && logger.warn('[ThemeService] Failed to persist theme', error);
        });
      }
    }

    this.applyCurrentTheme(options?.force);
    this.notifyListeners();
  }

  getEffectiveTheme(): 'light' | 'dark' {
    if (this.themeSetting === 'auto') {
      return this.mediaQueryList?.matches ? 'dark' : 'light';
    }
    return this.themeSetting;
  }

  getCurrentTheme(): ThemeSetting {
    return this.themeSetting;
  }

  isDarkMode(): boolean {
    return this.getEffectiveTheme() === 'dark';
  }

  onThemeChange(listener: ThemeChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private cleanup(): void {
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.settings = null;
    this.listeners.clear();
    getEventManager().removeByContext('theme-service');
    this.domEventsController?.abort();
    this.domEventsController = null;
    this.mediaQueryListener = null;
  }

  private initializeSystemDetection(): void {
    if (!this.mediaQueryList) {
      return;
    }

    if (this.mediaQueryListener) {
      return;
    }

    if (!this.domEventsController || this.domEventsController.signal.aborted) {
      this.domEventsController = new AbortController();
    }

    this.mediaQueryListener = () => {
      if (this.themeSetting === 'auto') {
        this.applyCurrentTheme(true);
        this.notifyListeners();
      }
    };

    getEventManager().addEventListener(
      this.mediaQueryList,
      'change',
      (event) => {
        const listener = this.mediaQueryListener;
        if (!listener) {
          throw new Error('Theme listener invoked after cleanup');
        }
        listener(event as MediaQueryListEvent);
      },
      { signal: this.domEventsController.signal, context: 'theme-service' }
    );
  }

  private applyCurrentTheme(force = false): void {
    const effective = this.getEffectiveTheme();
    if (force || this.currentTheme !== effective) {
      this.currentTheme = effective;
      syncThemeAttributes(this.currentTheme);
    }
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.currentTheme, this.themeSetting);
      } catch (error) {
        __DEV__ && logger.warn('[ThemeService] Listener error', error);
      }
    }
  }
}

const { getInstance: getThemeService, resetForTests: resetThemeServiceForTests } = createSingleton(
  () => new ThemeService()
);

export { getThemeService, resetThemeServiceForTests };
