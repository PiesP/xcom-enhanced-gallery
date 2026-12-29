// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

// These functions run in Chromium. Keep their runtime dependencies local.
export const cases = {
  'zip-many': { count: 512, size: 8192 },
  'zip-large': { count: 3, size: 8 * 1024 * 1024 },
  crc: { count: 24, size: 1024 * 1024 - 32 },
  'scroll-visible': { count: 40, offset: 0 },
  'scroll-partial': { count: 40, offset: 280 },
  'crc-full': { count: 66, size: 1024 * 1024, total: 68_626_483 },
  'zip-video': { count: 3, size: 22 * 1024 * 1024, total: 68_626_483 },
  'theme-feed': { count: 64, batches: 160 },
  'theme-sustained': { count: 64, batches: 1280 },
} as const;
export type CaseId = keyof typeof cases;
export type Arm = 'a' | 'twin' | 'b';

interface Member {
  filename: string;
  bytes: Uint8Array<ArrayBuffer>;
}
interface Subject {
  ThemeService: new () => {
    initialize(): Promise<void>;
    setTheme(theme: 'light' | 'dark', options: { persist: false }): void;
    destroy(): void;
  };
  BorrowedZipBlob?: { from(blob: Blob): unknown };
  StreamingZipWriter: new () => {
    addFile(name: string, data: Uint8Array): Promise<void>;
    reserveEntry(name: string, size: number): { commit(body: unknown): Promise<void> };
    finalize(): BlobPart[];
    dispose(): void;
  };
  calculateCRC32(data: Uint8Array): Promise<number | { crc32: number }>;
  FocusCoordinator: new (options: {
    isEnabled: () => boolean;
    container: () => HTMLElement;
    sessionRevision: () => number;
    activeIndex: () => number;
    onFocusChange: (index: number | null) => void;
  }) => { registerItem(i: number, node: HTMLElement): void; updateFocus(): void; cleanup(): void };
}
declare global {
  interface Window {
    onZipReady?: () => Promise<void>;
    gallerySubjects: Record<Arm, Subject>;
    members: (Member & { blob: Blob })[];
  }
}

export function members({
  count,
  size,
  total,
}: {
  count: number;
  size: number;
  total?: number;
}): Member[] {
  let state = 0x641;
  return Array.from({ length: count }, (_, index) => {
    const length =
      total === undefined
        ? size + (index % 31)
        : index === count - 1
          ? total - size * (count - 1)
          : size;
    const bytes = new Uint8Array(length);
    for (let i = 0; i < bytes.length; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      bytes[i] = state >>> 24;
    }
    return { filename: `사진-${index}.bin`, bytes };
  });
}

export async function archive({
  arm,
  id,
  delay,
  save,
}: {
  arm: Arm;
  id: CaseId;
  delay: number;
  save: boolean;
}) {
  const subject = window.gallerySubjects[arm];
  const payload = window.members;
  const checksums: number[] = [];
  let blob: Blob | undefined;
  const start = performance.now();
  let delayMs = 0;
  if (delay) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    delayMs = performance.now() - start;
  }
  if (id === 'crc' || id === 'crc-full') {
    for (const { bytes } of payload) {
      const result = await subject.calculateCRC32(bytes);
      checksums.push(typeof result === 'number' ? result : result.crc32);
    }
  } else {
    const writer = new subject.StreamingZipWriter();
    try {
      for (const member of payload) {
        if ((id === 'zip-large' || id === 'zip-video') && subject.BorrowedZipBlob) {
          const borrowed = subject.BorrowedZipBlob.from(member.blob);
          if (!borrowed) {
            throw new Error('Expected a native Blob');
          }
          await writer.reserveEntry(member.filename, member.blob.size).commit(borrowed);
        } else {
          const bytes =
            id === 'zip-large' || id === 'zip-video'
              ? new Uint8Array(await member.blob.arrayBuffer())
              : member.bytes;
          await writer.addFile(member.filename, bytes);
        }
      }
      blob = new Blob(writer.finalize(), { type: 'application/zip' });
    } finally {
      writer.dispose();
    }
  }
  const ms = performance.now() - start;
  if (blob && window.onZipReady) {
    await window.onZipReady();
  }
  const result = blob
    ? await blob.arrayBuffer()
    : new TextEncoder().encode(JSON.stringify(checksums));
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', result)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  let url = '';
  if (save && blob) {
    const link = document.createElement('a');
    link.download = 'observed.zip';
    url = URL.createObjectURL(blob);
    link.href = url;
    link.click();
  }
  return { ms, delayMs, hash, url, bytes: result.byteLength, checksums };
}

export async function scroll({
  arm,
  count,
  offset,
  delay,
  diagnose,
}: {
  arm: Arm;
  count: number;
  offset: number;
  delay: number;
  diagnose: boolean;
}) {
  const subject = window.gallerySubjects[arm];
  const box = document.createElement('div');
  box.style.cssText =
    'width:480px;height:400px;overflow:auto;scroll-behavior:auto;overflow-anchor:none';
  document.body.replaceChildren(box);
  const selection: number[] = [];
  const intervals: number[] = [];
  const work: number[] = [];
  let active = 0,
    reads = 0,
    frameStart = 0,
    last = 0;
  let done: () => void;
  const coordinator = new subject.FocusCoordinator({
    isEnabled: () => true,
    container: () => box,
    activeIndex: () => active,
    sessionRevision: () => 1,
    onFocusChange(index) {
      const now = performance.now();
      work.push(now - frameStart);
      intervals.push(now - last);
      last = now;
      selection.push(index ?? -1);
      done();
    },
  });
  for (let i = 0; i < count; i++) {
    const tile = document.createElement('div');
    tile.style.cssText = 'height:320px;background:hsl(' + i * 9 + ' 55% 65%)';
    tile.textContent = String(i);
    if (diagnose) {
      const rect = tile.getBoundingClientRect.bind(tile);
      tile.getBoundingClientRect = () => {
        reads++;
        return rect();
      };
    }
    box.append(tile);
    coordinator.registerItem(i, tile);
  }
  box.addEventListener('scroll', () => {
    requestAnimationFrame(() => {
      frameStart = performance.now();
    });
    coordinator.updateFocus();
    coordinator.updateFocus();
  });
  await new Promise(requestAnimationFrame);
  const start = performance.now();
  last = start;
  let delayMs = 0;
  try {
    for (let i = 1; i <= 24; i++) {
      if (delay && i === 13) {
        const before = performance.now();
        await new Promise((resolve) => setTimeout(resolve, delay));
        delayMs = performance.now() - before;
      }
      active = i <= 12 ? i : 24 - i;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing focus callback')), 3000);
        done = () => {
          clearTimeout(timer);
          resolve();
        };
        box.scrollTop = active * 320 + offset;
      });
      if (box.scrollTop !== active * 320 + offset || selection.length !== i) {
        throw new Error('Scroll position or callback mismatch');
      }
    }
    return {
      ms: last - start,
      delayMs,
      selection,
      intervals,
      work,
      reads: diagnose ? reads : null,
    };
  } finally {
    coordinator.cleanup();
    box.remove();
  }
}

// Exercise host traffic while the gallery is closed. Reuse detached rows so
// element creation and the choice of content parser stay outside the timer.
export async function themeFeed({
  arm,
  count,
  batches,
  delay,
}: {
  arm: Arm;
  count: number;
  batches: number;
  delay: number;
}) {
  const service = new window.gallerySubjects[arm].ThemeService();
  const feed = document.createElement('section');
  const notice = document.createElement('div');
  notice.className = 'xeg-theme-scope';
  document.body.append(feed, notice);
  try {
    await service.initialize();
    service.setTheme('dark', { persist: false });
    const initial = notice.dataset.theme;
    const article = document.createElement('article');
    const body = document.createElement('div');
    body.append(
      document.createElement('a'),
      document.createElement('span'),
      document.createElement('span')
    );
    const media = document.createElement('div');
    media.append(document.createElement('picture'), document.createElement('button'));
    article.append(body, media);
    const items = Array.from({ length: count }, () => article.cloneNode(true));
    await Promise.resolve();
    const start = performance.now();
    let delayMs = 0;
    if (delay) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      delayMs = performance.now() - start;
    }
    for (let batch = 0; batch < batches; batch++) {
      feed.replaceChildren(...items);
      await Promise.resolve();
    }
    const ms = performance.now() - start;
    service.setTheme('light', { persist: false });
    return { ms, delayMs, initial, final: notice.dataset.theme, rows: feed.childElementCount };
  } finally {
    service.destroy();
    feed.remove();
    notice.remove();
  }
}
