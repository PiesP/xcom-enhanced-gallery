// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { setTypedSetting } from '@shared/container/settings-registry';
import { withTrustedEvent } from '@shared/utils/events/trusted-event';

interface NativeVideoRecoveryOptions {
  readonly isCurrent: () => boolean;
  readonly onEnabled: () => void;
  readonly onError: (error: unknown) => void;
}

interface NativeVideoRecovery {
  enable(): Promise<void>;
  dispose(): void;
}

/** The failure action and shortcut share one settings write. */
export function startNativeVideoRecovery(options: NativeVideoRecoveryOptions): NativeVideoRecovery {
  let active = true;
  let saving = false;
  const enable = async (): Promise<void> => {
    if (!active || saving || !options.isCurrent()) {
      return;
    }
    saving = true;
    try {
      await setTypedSetting('gallery.videoClickMode', 'block-all');
      if (!active || !options.isCurrent()) {
        return;
      }
      dispose();
      options.onEnabled();
    } catch (error) {
      if (active && options.isCurrent()) {
        options.onError(error);
      }
    } finally {
      saving = false;
    }
  };
  const listener = withTrustedEvent((event: KeyboardEvent): void => {
    if (!active || saving || !options.isCurrent()) {
      return;
    }
    if (
      event.code !== 'KeyV' ||
      !event.altKey ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.repeat ||
      event.isComposing
    ) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
      )
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void enable();
  });
  const dispose = (): void => {
    if (!active) {
      return;
    }
    active = false;
    document.removeEventListener('keydown', listener, true);
  };
  document.addEventListener('keydown', listener, true);
  return { enable, dispose };
}
