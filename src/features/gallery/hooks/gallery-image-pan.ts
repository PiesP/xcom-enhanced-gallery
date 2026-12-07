// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

const PAN_THRESHOLD = 4;

function canPanAxis(imageSize: number, viewportSize: number): boolean {
  // Client sizes are integer CSS pixels. Ignore a rounding-only excess.
  return viewportSize > 0 && imageSize - viewportSize > 1;
}

export function panImageAxis(
  scroll: number,
  imageStart: number,
  imageSize: number,
  viewportSize: number,
  pointerDelta: number
): number {
  if (!canPanAxis(imageSize, viewportSize)) {
    return scroll;
  }

  // The existing position may include row padding or be mid-navigation.
  // Allow movement toward the image without jumping away from the grab point.
  const min = Math.min(scroll, scroll + imageStart);
  const max = Math.max(scroll, scroll + imageStart + imageSize - viewportSize);
  return Math.max(min, Math.min(max, scroll - pointerDelta));
}

interface PanGesture {
  readonly pointerId: number;
  readonly image: HTMLImageElement;
  readonly row: HTMLElement;
  readonly source: string;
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
    row.dataset.fitMode === 'original' &&
    row.dataset.mediaLoaded === 'true' &&
    image.complete &&
    image.naturalWidth > 0;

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
      current.image.currentSrc !== current.source
    ) {
      cancel();
      return;
    }

    const image = current.image.getBoundingClientRect();
    const canPanX = canPanAxis(image.width, root.clientWidth);
    const canPanY = canPanAxis(image.height, root.clientHeight);
    if (!canPanX && !canPanY) {
      cancel();
      return;
    }
    const dx = canPanX ? event.clientX - current.x : 0;
    const dy = canPanY ? event.clientY - current.y : 0;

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

    const viewport = root.getBoundingClientRect();
    root.scrollTo({
      left: panImageAxis(
        root.scrollLeft,
        image.left - viewport.left - root.clientLeft,
        image.width,
        root.clientWidth,
        dx
      ),
      top: panImageAxis(
        root.scrollTop,
        image.top - viewport.top - root.clientTop,
        image.height,
        root.clientHeight,
        dy
      ),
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
    const rect = image.getBoundingClientRect();
    if (!canPanAxis(rect.width, root.clientWidth) && !canPanAxis(rect.height, root.clientHeight)) {
      return;
    }

    const listeners = new AbortController();
    gesture = {
      pointerId: event.pointerId,
      image,
      row,
      source: image.currentSrc,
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
