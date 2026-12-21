// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { FOCUS_VISIBILITY_RATIO_THRESHOLD } from '@constants/media';
import { FOCUS_TOP_PROXIMITY_PX } from '@constants/performance';

export interface FocusItemRect {
  readonly index: number;
  readonly top: number;
  readonly height: number;
}

export interface FocusViewportRect {
  readonly top: number;
  readonly height: number;
}

export interface FocusCandidate {
  readonly index: number;
  readonly distance: number;
}

export function isFullyVisibleFocusItem(
  item: Pick<FocusItemRect, 'top' | 'height'>,
  viewport: FocusViewportRect
): boolean {
  return (
    item.height > 0 &&
    item.top >= viewport.top &&
    item.top + item.height <= viewport.top + Math.max(viewport.height, 1)
  );
}

type Kernel = {
  pointer: () => number;
  memory: WebAssembly.Memory;
  rank: (...args: number[]) => number;
  noop: (...args: number[]) => number;
};
declare const __FOCUS_BYTES__: string;
let kernel: Kernel | undefined;
let input: Float64Array;
export function pages() {
  return kernel?.memory.buffer.byteLength ?? 0;
}
export function stage(items: readonly FocusItemRect[]) {
  if (!kernel) {
    const bytes = Uint8Array.from(atob(__FOCUS_BYTES__), (c) => c.charCodeAt(0));
    kernel = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as Kernel;
    input = new Float64Array(kernel.memory.buffer, kernel.pointer(), 3 * 256);
  }
  if (items.length > 256) {
    throw new RangeError('Study extent exceeded');
  }
  let i = 0;
  for (const item of items) {
    input[i++] = item.index;
    input[i++] = item.top;
    input[i++] = item.height;
  }
  return kernel;
}
export function selectBestFocusCandidate(
  view: FocusViewportRect,
  items: readonly FocusItemRect[],
  active?: number
): FocusCandidate | null {
  const h = Math.max(view.height, 1);
  const code = stage(items).rank(
    items.length,
    view.top,
    h,
    active ?? NaN,
    FOCUS_VISIBILITY_RATIO_THRESHOLD,
    FOCUS_TOP_PROXIMITY_PX
  );
  if (code < 0) {
    return null;
  }
  const item = items[Math.floor(code / 3)]!;
  return {
    index: item.index,
    distance:
      code % 3 === 0
        ? Math.abs(item.top - view.top)
        : code % 3 === 1
          ? 0
          : Math.abs(item.top + item.height / 2 - (view.top + h / 2)),
  };
}
