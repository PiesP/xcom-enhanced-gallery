// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

const PAN_THRESHOLD = 4;

export function imagePanBounds(
  scroll: number,
  imageStart: number,
  imageSize: number,
  viewportSize: number,
  fitMode: string | undefined
): { min: number; max: number } {
  const endOverflow = imageStart + imageSize - viewportSize;
  // Fit Width can clip an otherwise small image when row padding offsets it.
  // Client sizes are integer CSS pixels, so ignore rounding-only overflow.
  const clipped = imageStart < -1 || endOverflow > 1;
  const canPan = fitMode === 'fitWidth' ? clipped : imageSize - viewportSize > 1;
  if (viewportSize <= 0 || !canPan) {
    return { min: scroll, max: scroll };
  }

  return {
    min: scroll + Math.min(0, imageStart),
    max: scroll + Math.max(0, endOverflow),
  };
}

interface PanGesture {
  readonly pointerId: number;
  readonly image: HTMLImageElement;
  readonly row: HTMLElement;
  readonly source: string;
  readonly fitMode: string | undefined;
  readonly listeners: AbortController;
  x: number;
  y: number;
  moved: boolean;
}

export function installGalleryImagePan(
  root: HTMLElement,
  onStart: () => void,
  onEnd: () => void
): { cancel: () => void; dispose: () => void } {
  const document = root.ownerDocument;
  const owner = new AbortController();
  let gesture: PanGesture | undefined;
  let suppressClickFrom: number | undefined;

  const isEligible = (row: HTMLElement, image: HTMLImageElement): boolean =>
    row.parentElement === root &&
    row.contains(image) &&
    row.dataset.mediaActive === 'true' &&
    (row.dataset.fitMode === 'original' || row.dataset.fitMode === 'fitWidth') &&
    row.dataset.mediaLoaded === 'true' &&
    image.complete &&
    image.naturalWidth > 0;

  const readBounds = (row: HTMLElement, image: HTMLImageElement) => {
    const rect = image.getBoundingClientRect();
    const viewport = root.getBoundingClientRect();
    return {
      x: imagePanBounds(
        root.scrollLeft,
        rect.left - viewport.left - root.clientLeft,
        rect.width,
        root.clientWidth,
        row.dataset.fitMode
      ),
      y: imagePanBounds(
        root.scrollTop,
        rect.top - viewport.top - root.clientTop,
        rect.height,
        root.clientHeight,
        row.dataset.fitMode
      ),
    };
  };

  const cancel = (): void => {
    const current = gesture;
    if (!current) {
      return;
    }

    gesture = undefined;
    current.listeners.abort();
    if (!current.moved) {
      return;
    }
    if (current.image.hasPointerCapture(current.pointerId)) {
      current.image.releasePointerCapture(current.pointerId);
    }
    onEnd();
  };

  const move = (event: PointerEvent): void => {
    const current = gesture;
    if (!current || !event.isTrusted || event.pointerId !== current.pointerId) {
      return;
    }
    if (
      (event.buttons & 1) === 0 ||
      !isEligible(current.row, current.image) ||
      current.row.dataset.fitMode !== current.fitMode ||
      current.image.currentSrc !== current.source
    ) {
      cancel();
      return;
    }

    const { x, y } = readBounds(current.row, current.image);
    if (x.min === x.max && y.min === y.max) {
      cancel();
      return;
    }
    const dx = x.min < x.max ? event.clientX - current.x : 0;
    const dy = y.min < y.max ? event.clientY - current.y : 0;

    if (!current.moved) {
      if (Math.hypot(dx, dy) < PAN_THRESHOLD) {
        return;
      }
      current.image.setPointerCapture(event.pointerId);
      current.moved = true;
      suppressClickFrom = current.pointerId;
      onStart();
    }
    current.x = event.clientX;
    current.y = event.clientY;

    root.scrollTo({
      left: Math.max(x.min, Math.min(x.max, root.scrollLeft - dx)),
      top: Math.max(y.min, Math.min(y.max, root.scrollTop - dy)),
      behavior: 'instant',
    });
  };

  const finish = (event: PointerEvent): void => {
    if (!event.isTrusted) {
      return;
    }
    if (gesture?.pointerId === event.pointerId) {
      cancel();
    }
    if (event.type === 'pointercancel' && suppressClickFrom === event.pointerId) {
      suppressClickFrom = undefined;
    }
  };

  const start = (event: PointerEvent): void => {
    const image = event.target;
    if (
      gesture ||
      !event.isTrusted ||
      !event.isPrimary ||
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      !(image instanceof HTMLImageElement)
    ) {
      return;
    }

    const row = image.closest<HTMLElement>('[data-gallery-element="item"]');
    if (!row || !isEligible(row, image)) {
      return;
    }
    const { x, y } = readBounds(row, image);
    if (x.min === x.max && y.min === y.max) {
      return;
    }

    const listeners = new AbortController();
    gesture = {
      pointerId: event.pointerId,
      image,
      row,
      source: image.currentSrc,
      fitMode: row.dataset.fitMode,
      listeners,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
    // Observe the threshold before taking capture, so short clicks retain
    // their native targeting and focus behavior.
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener('pointermove', move, options);
    document.addEventListener('pointerup', finish, options);
    document.addEventListener('pointercancel', finish, options);
    image.addEventListener('lostpointercapture', finish, options);
    document.defaultView?.addEventListener('blur', cancel, { signal: listeners.signal });
  };

  const options = { capture: true, signal: owner.signal };
  root.addEventListener('pointerdown', start, options);
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.isTrusted && suppressClickFrom === event.pointerId) {
        suppressClickFrom = undefined;
      }
    },
    options
  );
  document.addEventListener(
    'click',
    (event) => {
      if (
        event.isTrusted &&
        event.detail > 0 &&
        event instanceof PointerEvent &&
        event.pointerId === suppressClickFrom
      ) {
        suppressClickFrom = undefined;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    options
  );

  return {
    cancel,
    dispose: () => {
      owner.abort();
      cancel();
    },
  };
}
