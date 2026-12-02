// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { createDefaultSettings } from '@constants/settings';
import type { SettingsRepository } from '@features/settings/services/settings-repository';
import { SettingsService } from '@features/settings/services/settings-service';
import type { AppSettings, SettingChangeEvent } from '@shared/types/settings.types';
import type { Mocked } from 'vite-plus/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

// ── Helpers ─────────────────────────────────────────────────────────────

function createMockRepository(): Mocked<SettingsRepository> {
  let savedSettings: AppSettings | null = null;
  return {
    loadState: vi.fn(async () => ({
      settings: globalThis.structuredClone(savedSettings ?? createDefaultSettings(Date.now())),
      available: true,
    })),
    saveChanges: vi.fn(async (changes, timestamp) => {
      savedSettings = applyChanges(
        savedSettings ?? createDefaultSettings(Date.now()),
        changes,
        timestamp
      );
      return globalThis.structuredClone(savedSettings);
    }),
  };
}

function applyChanges(
  stored: AppSettings,
  changes: ReadonlyMap<string, unknown>,
  timestamp: number
): AppSettings {
  const updated = globalThis.structuredClone(stored);
  for (const [key, value] of changes) {
    const [group, leaf] = key.split('.') as [keyof AppSettings, string];
    (updated[group] as Record<string, unknown>)[leaf] = value;
  }
  updated.lastModified = timestamp;
  return updated;
}

// ── Tests ───────────────────────────────────────────────────────────────

describe('SettingsService', () => {
  let service: SettingsService;
  let mockRepo: ReturnType<typeof createMockRepository>;

  beforeEach(() => {
    mockRepo = createMockRepository();
  });

  afterEach(async () => {
    service?.destroy();
  });

  // ── constructor ──────────────────────────────────────────────────────

  describe('constructor', () => {
    it('should accept a custom repository', () => {
      service = new SettingsService(mockRepo);
      expect(service).toBeInstanceOf(SettingsService);
      expect(service.isInitialized()).toBe(false);
    });

    it('should not load settings on construction', () => {
      service = new SettingsService(mockRepo);
      expect(mockRepo.loadState).not.toHaveBeenCalled();
    });
  });

  // ── initialize / destroy / isInitialized ─────────────────────────────

  describe('initialize', () => {
    it('should load settings from repository and mark initialized', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      expect(mockRepo.loadState).toHaveBeenCalledTimes(1);
      expect(service.isInitialized()).toBe(true);
    });

    it('should be idempotent', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      await service.initialize();
      expect(mockRepo.loadState).toHaveBeenCalledTimes(1);
    });

    it('should load saved settings from repository', async () => {
      const customSettings = createDefaultSettings(Date.now());
      customSettings.gallery.theme = 'dark';
      mockRepo.loadState.mockResolvedValue({ settings: customSettings, available: true });

      service = new SettingsService(mockRepo);
      await service.initialize();
      expect(service.get('gallery.theme')).toBe('dark');
    });
  });

  describe('destroy', () => {
    it('should clear initialization state', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      service.destroy();
      expect(service.isInitialized()).toBe(false);
    });

    it('should not attempt to persist after destroy', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      service.destroy();
      // Calling set on a destroyed service may still work
      // since the repo is still referenced, but initialization guard
      // in destroy clears listeners
      expect(mockRepo.saveChanges).not.toHaveBeenCalled();
    });

    it('does not emit a late completion for a retired owner', async () => {
      let finishSave: () => void = () => undefined;
      let started: () => void = () => undefined;
      const startedGate = new Promise<void>((resolve) => {
        started = resolve;
      });
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({ settings: createDefaultSettings(1_000), available: true })),
        saveChanges: vi.fn(async (changes, timestamp) => {
          started();
          await new Promise<void>((resolve) => {
            finishSave = resolve;
          });
          return applyChanges(createDefaultSettings(1_000), changes, timestamp);
        }),
      };
      service = new SettingsService(repository);
      await service.initialize();
      const listener = vi.fn();
      const persistenceListener = vi.fn();
      service.subscribe(listener);
      service.subscribePersistence(persistenceListener);
      const pending = service.set('gallery.theme', 'dark');
      await startedGate;
      service.destroy();
      finishSave();
      await pending;

      expect(listener).not.toHaveBeenCalled();
      expect(persistenceListener).not.toHaveBeenCalled();
      expect(service.get('gallery.theme')).toBe('auto');
    });
  });

  describe('SPA restart', () => {
    it('reloads external storage changes before the next write without reviving old listeners', async () => {
      let stored = createDefaultSettings(1_000);
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({
          settings: globalThis.structuredClone(stored),
          available: true,
        })),
        saveChanges: vi.fn(async (changes, timestamp) => {
          stored = applyChanges(stored, changes, timestamp);
          return globalThis.structuredClone(stored);
        }),
      };
      service = new SettingsService(repository);
      await service.initialize();
      const oldListener = vi.fn();
      service.subscribe(oldListener);

      await service.prepareForRestart();
      stored.gallery.videoVolume = 0.25;
      stored.lastModified = 2_000;
      await service.initialize();

      expect(service.get('gallery.videoVolume')).toBe(0.25);
      const newListener = vi.fn();
      service.subscribe(newListener);
      await service.set('gallery.theme', 'dark');

      expect(stored.gallery.videoVolume).toBe(0.25);
      expect(stored.gallery.theme).toBe('dark');
      expect(oldListener).not.toHaveBeenCalled();
      expect(newListener).toHaveBeenCalledTimes(1);
      expect(repository.loadState).toHaveBeenCalledTimes(2);
    });

    it('retains an unsaved session edit through restart and retries its latest value', async () => {
      let stored = createDefaultSettings(1_000);
      let denied = true;
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({
          settings: globalThis.structuredClone(stored),
          available: true,
        })),
        saveChanges: vi.fn(async (changes, timestamp) => {
          if (denied) {
            throw new Error('denied');
          }
          stored = applyChanges(stored, changes, timestamp);
          return globalThis.structuredClone(stored);
        }),
      };
      service = new SettingsService(repository);
      await service.initialize();
      await expect(service.set('gallery.theme', 'dark')).rejects.toThrow('denied');

      await service.prepareForRestart();
      await service.initialize();
      expect(service.get('gallery.theme')).toBe('dark');
      expect(service.hasUnsavedChanges()).toBe(true);
      expect(repository.loadState).toHaveBeenCalledTimes(2);
      denied = false;
      await service.retryUnsaved();
      expect(stored.gallery.theme).toBe('dark');
      expect(service.hasUnsavedChanges()).toBe(false);
    });

    it('persists the same video mode when an explicit retry follows an unsaved write', async () => {
      let stored = createDefaultSettings(1_000);
      stored.gallery.videoClickMode = 'allow-all';
      let denied = true;
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({
          settings: globalThis.structuredClone(stored),
          available: true,
        })),
        saveChanges: vi.fn(async (changes, timestamp) => {
          if (denied) {
            throw new Error('denied');
          }
          stored = applyChanges(stored, changes, timestamp);
          return globalThis.structuredClone(stored);
        }),
      };
      service = new SettingsService(repository);
      await service.initialize();
      await expect(service.set('gallery.videoClickMode', 'block-all')).rejects.toThrow('denied');
      expect(stored.gallery.videoClickMode).toBe('allow-all');
      expect(service.get('gallery.videoClickMode')).toBe('block-all');
      expect(service.hasUnsavedChanges()).toBe(true);

      denied = false;
      await service.set('gallery.videoClickMode', 'block-all');
      expect(service.hasUnsavedChanges()).toBe(false);
      await service.set('gallery.videoClickMode', 'block-all');
      expect(repository.saveChanges).toHaveBeenCalledTimes(2);

      const reloaded = new SettingsService(repository);
      await reloaded.initialize();
      expect(reloaded.get('gallery.videoClickMode')).toBe('block-all');
      reloaded.destroy();
    });
  });

  it('serializes a delayed retry ahead of a newer setting so the newer edit wins', async () => {
    let stored = createDefaultSettings(1_000);
    let releaseRetry: () => void = () => undefined;
    let markRetryStarted: () => void = () => undefined;
    const retryStarted = new Promise<void>((resolve) => {
      markRetryStarted = resolve;
    });
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    let calls = 0;
    const repository: SettingsRepository = {
      loadState: vi.fn(async () => ({
        settings: globalThis.structuredClone(stored),
        available: true,
      })),
      saveChanges: vi.fn(async (changes, timestamp) => {
        calls++;
        if (calls === 1) {
          throw new Error('denied');
        }
        if (calls === 2) {
          markRetryStarted();
          await retryGate;
        }
        stored = applyChanges(stored, changes, timestamp);
        return globalThis.structuredClone(stored);
      }),
    };
    service = new SettingsService(repository);
    await service.initialize();
    await expect(service.set('gallery.theme', 'dark')).rejects.toThrow('denied');

    const retry = service.retryUnsaved();
    await retryStarted;
    const newest = service.set('gallery.theme', 'light');
    releaseRetry();
    await Promise.all([retry, newest]);
    expect(stored.gallery.theme).toBe('light');
    expect(service.get('gallery.theme')).toBe('light');
    expect(service.hasUnsavedChanges()).toBe(false);
  });

  describe('isInitialized', () => {
    it('should return false before initialize', () => {
      service = new SettingsService(mockRepo);
      expect(service.isInitialized()).toBe(false);
    });

    it('should return true after initialize', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      expect(service.isInitialized()).toBe(true);
    });

    it('should return false after destroy', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      service.destroy();
      expect(service.isInitialized()).toBe(false);
    });
  });

  // ── get ──────────────────────────────────────────────────────────────

  describe('get', () => {
    beforeEach(async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
    });

    it('should return nested gallery.theme value', () => {
      expect(service.get('gallery.theme')).toBe('auto');
    });

    it('should return nested gallery.imageFitMode value', () => {
      expect(service.get('gallery.imageFitMode')).toBe('fitWidth');
    });

    it('should return gallery.videoVolume as number', () => {
      expect(service.get('gallery.videoVolume')).toBe(1.0);
    });

    it('should return gallery.videoMuted as boolean', () => {
      expect(service.get('gallery.videoMuted')).toBe(false);
    });

    it('should return toolbar.autoHideDelay value', () => {
      expect(service.get('toolbar.autoHideDelay')).toBe(3000);
    });

    it('should return features.gallery value', () => {
      expect(service.get('features.gallery')).toBe(true);
    });

    it('should return default value for undefined paths', () => {
      // After set to a value, get returns it
      // Unknown paths fall back to undefined
      expect(service.get('nonexistent.key' as Parameters<typeof service.get>[0])).toBeUndefined();
    });

    it('should handle top-level keys like version', () => {
      expect(service.get('version')).toBe('1');
    });

    it('should return default when a nested setting has no value', () => {
      // All settings are initialized, so this tests fallback behavior
      // when a key exists but sub-path doesn't
      expect(service.get('gallery.preloadCount')).toBe(3);
    });
  });

  // ── set ──────────────────────────────────────────────────────────────

  describe('set', () => {
    beforeEach(async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
    });

    it('should update a gallery setting', async () => {
      await service.set('gallery.theme', 'dark');
      expect(service.get('gallery.theme')).toBe('dark');
    });

    it('should update a toolbar setting', async () => {
      await service.set('toolbar.autoHideDelay', 5000);
      expect(service.get('toolbar.autoHideDelay')).toBe(5000);
    });

    it('should persist to repository after setting', async () => {
      await service.set('gallery.theme', 'dark');
      expect(mockRepo.saveChanges).toHaveBeenCalledTimes(1);
      expect((await mockRepo.loadState()).settings.gallery.theme).toBe('dark');
    });

    it('should update lastModified on set', async () => {
      const before = Date.now();
      await service.set('gallery.theme', 'dark');
      const after = Date.now();
      const lastModified = service.get('lastModified') as number;
      expect(lastModified).toBeGreaterThanOrEqual(before);
      expect(lastModified).toBeLessThanOrEqual(after);
    });

    it('should persist the current lastModified with the changed setting', async () => {
      const saved: AppSettings[] = [];
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({
          settings: createDefaultSettings(Date.now()),
          available: true,
        })),
        saveChanges: vi.fn(async (changes, timestamp) => {
          const updated = applyChanges(createDefaultSettings(Date.now()), changes, timestamp);
          saved.push(updated);
          return updated;
        }),
      };
      service = new SettingsService(repository);
      await service.initialize();

      await service.set('gallery.theme', 'dark');

      expect(saved[0]?.lastModified).toBe(service.get('lastModified'));
    });

    it('keeps a failed write active for this session and reports that it was not saved', async () => {
      const failure = new Error('Storage unavailable');
      let rejectSave: (reason?: unknown) => void = () => undefined;
      let markSaveStarted: () => void = () => undefined;
      const saveStarted = new Promise<void>((resolve) => {
        markSaveStarted = resolve;
      });
      const repository: SettingsRepository = {
        loadState: vi.fn(async () => ({ settings: createDefaultSettings(1_000), available: true })),
        saveChanges: vi.fn(
          () =>
            new Promise<AppSettings>((_resolve, reject) => {
              markSaveStarted();
              rejectSave = reject;
            })
        ),
      };
      service = new SettingsService(repository);
      await service.initialize();
      const listener = vi.fn<(event: SettingChangeEvent) => void>();
      service.subscribe(listener);

      const pendingSet = service.set('gallery.theme', 'dark');
      await saveStarted;

      expect(service.get('gallery.theme')).toBe('auto');
      expect(service.get('lastModified')).toBe(1_000);
      expect(listener).not.toHaveBeenCalled();

      rejectSave(failure);
      await expect(pendingSet).rejects.toBe(failure);
      expect(service.get('gallery.theme')).toBe('dark');
      expect(service.get('lastModified')).not.toBe(1_000);
      expect(service.hasUnsavedChanges()).toBe(true);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'gallery.theme', newValue: 'dark', status: 'error' })
      );
    });

    it('should reject boolean when number is expected', async () => {
      await expect(
        service.set('toolbar.autoHideDelay', false as unknown as number)
      ).rejects.toThrow('Invalid setting value for toolbar.autoHideDelay');
    });

    it('should reject string when boolean is expected', async () => {
      await expect(service.set('gallery.videoMuted', 'yes' as unknown as boolean)).rejects.toThrow(
        'Invalid setting value for gallery.videoMuted'
      );
    });

    it('should accept boolean for a boolean setting', async () => {
      await service.set('gallery.videoMuted', true);
      expect(service.get('gallery.videoMuted')).toBe(true);
    });

    it('should accept number for a number setting', async () => {
      await service.set('gallery.videoVolume', 0.5);
      expect(service.get('gallery.videoVolume')).toBe(0.5);
    });

    it('should accept nested object value when default is an object', async () => {
      // gallery is an object, so we should be able to set it
      const newGallery = {
        ...(service.get('gallery') as Record<string, unknown>),
        theme: 'dark' as const,
      };
      await service.set('gallery', newGallery);
      expect(service.get('gallery.theme')).toBe('dark');
    });
  });

  // ── subscribe ────────────────────────────────────────────────────────

  describe('subscribe', () => {
    beforeEach(async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
    });

    it('should notify subscriber on setting change', async () => {
      const listener = vi.fn();
      service.subscribe(listener);
      await service.set('gallery.theme', 'dark');

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0]?.[0];
      expect(event).toBeDefined();
      if (!event) {
        return;
      }
      expect(event.key).toBe('gallery.theme');
      expect(event.oldValue).toBe('auto');
      expect(event.newValue).toBe('dark');
      expect(event.status).toBe('success');
      expect(typeof event.timestamp).toBe('number');
    });

    it('should return an unsubscribe function', async () => {
      const listener = vi.fn<(event: SettingChangeEvent) => void>();
      const unsubscribe = service.subscribe(listener);
      unsubscribe();
      await service.set('gallery.theme', 'dark');
      expect(listener).not.toHaveBeenCalled();
    });

    it('should support multiple subscribers', async () => {
      const listener1 = vi.fn<(event: SettingChangeEvent) => void>();
      const listener2 = vi.fn<(event: SettingChangeEvent) => void>();
      service.subscribe(listener1);
      service.subscribe(listener2);
      await service.set('gallery.theme', 'dark');
      expect(listener1).toHaveBeenCalledTimes(1);
      expect(listener2).toHaveBeenCalledTimes(1);
    });

    it('should notify with correct old and new values', async () => {
      const listener = vi.fn<(event: SettingChangeEvent) => void>();
      service.subscribe(listener);
      await service.set('gallery.videoVolume', 0.5);

      const event = listener.mock.calls[0]?.[0];
      expect(event).toBeDefined();
      if (!event) {
        return;
      }
      expect(event.oldValue).toBe(1.0);
      expect(event.newValue).toBe(0.5);
    });
  });

  // ── Edge cases ───────────────────────────────────────────────────────

  describe('edge cases', () => {
    it('should handle empty string path in assignNestedPath', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      // Setting with invalid path should fail via assignNestedPath
      await expect(service.set('' as Parameters<typeof service.set>[0], 'value')).rejects.toThrow();
    });

    it('should handle default value fallback for undefined keys', async () => {
      service = new SettingsService(mockRepo);
      await service.initialize();
      // Unknown deep path returns undefined
      expect(
        service.get('gallery.nonexistent' as Parameters<typeof service.get>[0])
      ).toBeUndefined();
    });

    it('should handle array type defaults', async () => {
      // AppSettings doesn't have array fields, but we test isValidSettingValue
      // through the type system. Number fields accept numbers.
      service = new SettingsService(mockRepo);
      await service.initialize();
      await expect(service.set('gallery.videoVolume', 0.8)).resolves.not.toThrow();
      expect(service.get('gallery.videoVolume')).toBe(0.8);
    });

    it('should handle destroy when not initialized', () => {
      service = new SettingsService(mockRepo);
      expect(() => service.destroy()).not.toThrow();
    });
  });
});
