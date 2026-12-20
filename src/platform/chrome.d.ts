// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/**
 * Chrome extension global type declarations.
 *
 * Provides type safety for chrome.* APIs used in MV3 extension mode.
 */

export {};

declare global {
  // eslint-disable-next-line no-var
  var chrome: ChromeRuntime;
}

// ── Type exports for use in platform adapters ────────────────────────────────

export interface ChromeRuntime {
  readonly id?: string;
  runtime: ChromeRuntimeCore;
  storage: ChromeStorageModule;
  alarms: ChromeAlarmsModule;
  downloads: ChromeDownloadsModule;
  tabs: ChromeTabsModule;
  notifications: ChromeNotificationsModule;
}

export interface ChromeRuntimeCore {
  id?: string;
  lastError?: { message: string };
  onMessage: ChromeEvent<
    (message: unknown, sender: unknown, sendResponse: ChromeSendResponse) => void
  >;
  onInstalled: ChromeEvent<(details: ChromeInstalledDetails) => void>;
  onStartup?: ChromeEvent<() => void>;
  onSuspend?: ChromeEvent<() => void>;
  sendMessage(
    extensionId: string | undefined,
    message: unknown,
    ...rest: unknown[]
  ): Promise<unknown>;
  sendMessage(message: unknown, ...rest: unknown[]): Promise<unknown>;
}

export interface ChromeInstalledDetails {
  reason: 'install' | 'update' | 'chrome_update' | 'shared_module_update';
  previousVersion?: string;
  id?: string;
}

export type ChromeSendResponse = (response?: unknown) => void;

export interface ChromeStorageModule {
  local: ChromeStorageArea;
  session?: ChromeStorageArea;
}

export interface ChromeStorageArea {
  get(keys: string | string[] | null, ...rest: unknown[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>, ...rest: unknown[]): Promise<void>;
  remove(keys: string | string[], ...rest: unknown[]): Promise<void>;
  getKeys(...rest: unknown[]): Promise<string[]>;
}

export interface ChromeTabsModule {
  query(query: Record<string, never>): Promise<Array<{ id?: number }>>;
}

export interface ChromeDownloadsModule {
  download(options: ChromeDownloadOptions): Promise<number>;
  cancel(id: number): Promise<void>;
  search(query: ChromeDownloadQuery, ...rest: unknown[]): Promise<ChromeDownloadItem[]>;
  onChanged: ChromeEvent<(delta: ChromeDownloadDelta) => void>;
}

export interface ChromeDownloadQuery {
  readonly urlRegex?: string;
  readonly limit?: number;
  readonly id?: number;
  readonly url?: string;
}

export interface ChromeDownloadItem {
  readonly id: number;
  readonly url?: string;
  readonly state?: string;
  readonly error?: string;
  readonly filename?: string;
  readonly byExtensionId?: string;
}

export interface ChromeDownloadOptions {
  url: string;
  filename?: string;
  saveAs?: boolean;
  headers?: Array<{ name: string; value: string }>;
  method?: 'GET' | 'POST';
  body?: string;
}

export interface ChromeDownloadDelta {
  id: number;
  url?:
    | string
    | {
        previous: string;
        current: string;
      };
  filename?:
    | string
    | {
        previous: string;
        current: string;
      };
  state?:
    | string
    | {
        previous: string;
        current: string;
      };
  error?:
    | string
    | {
        previous: string;
        current: string;
      };
}

export interface ChromeNotificationsModule {
  create(id: string, options: ChromeNotificationOptions, callback?: () => void): Promise<string>;
}

export interface ChromeNotificationOptions {
  type: 'basic';
  iconUrl?: string;
  title: string;
  message: string;
  priority?: number;
}

export interface ChromeAlarmsModule {
  create(name: string, alarmInfo: ChromeAlarmCreateInfo): void;
  clear(name: string): Promise<boolean>;
  onAlarm: ChromeEvent<(alarm: ChromeAlarm) => void>;
}

export interface ChromeAlarmCreateInfo {
  delayInMinutes?: number;
  periodInMinutes?: number;
}

export interface ChromeAlarm {
  name: string;
  scheduledTime: number;
  periodInMinutes?: number;
}

export interface ChromeEvent<T> {
  addListener(callback: T): void;
  removeListener(callback: T): void;
}
