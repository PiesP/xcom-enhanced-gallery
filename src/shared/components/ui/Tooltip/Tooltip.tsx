// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { TOOLTIP_HIDE_DELAY_MS, TOOLTIP_SHOW_DELAY_MS } from '@constants/performance';
import type { JSXElement } from 'solid-js';
import { createUniqueId, onCleanup, splitProps } from 'solid-js';
import styles from './Tooltip.module.css';
import type { TooltipProps } from './Tooltip.types';

// A mouse can cross another trigger on its way to a tip below a wrapped toolbar.
let crossingTooltip: HTMLElement | undefined;

/** A manual popover remains in its gallery dialog's subtree and inherits its theme. */
export function Tooltip(props: TooltipProps): JSXElement {
  const [local] = splitProps(props, [
    'offset',
    'showDelay',
    'hideDelay',
    'placement',
    'children',
    'content',
  ]);
  const tooltipId = createUniqueId();
  const anchorName = `--xeg-tooltip-${tooltipId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const showDelay = local.showDelay ?? TOOLTIP_SHOW_DELAY_MS;
  const hideDelay = local.hideDelay ?? TOOLTIP_HIDE_DELAY_MS;

  let triggerRef!: HTMLSpanElement;
  let tooltipRef!: HTMLDivElement;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let describedElement: HTMLElement | undefined;
  let previousDescribedBy: string | null = null;
  let anchorElement: HTMLElement | undefined;
  let previousAnchorName = '';

  let stopTracking: (() => void) | undefined;

  const clearTimers = (): void => {
    stopTracking?.();
    if (showTimer !== undefined) {
      clearTimeout(showTimer);
      showTimer = undefined;
    }
    if (hideTimer !== undefined) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
    }
  };

  const restoreAnchor = (): void => {
    if (anchorElement) {
      if (previousAnchorName) {
        anchorElement.style.setProperty('anchor-name', previousAnchorName);
      } else {
        anchorElement.style.removeProperty('anchor-name');
      }
      anchorElement = undefined;
    }
  };

  const restoreDescription = (): void => {
    if (describedElement) {
      if (previousDescribedBy === null) {
        describedElement.removeAttribute('aria-describedby');
      } else {
        describedElement.setAttribute('aria-describedby', previousDescribedBy);
      }
      describedElement = undefined;
      previousDescribedBy = null;
    }
  };

  const dismiss = (): void => {
    clearTimers();
    if (tooltipRef.matches(':popover-open')) {
      tooltipRef.hidePopover();
    }
    restoreDescription();
    restoreAnchor();
  };

  const resolveTrigger = (event?: Event): HTMLElement | null => {
    if (event?.target instanceof HTMLElement && event.target !== triggerRef) {
      return event.target.closest('button, select, input, textarea, a[href], [tabindex]');
    }
    const firstChild = triggerRef.firstElementChild;
    return firstChild instanceof HTMLElement ? firstChild : null;
  };

  const present = (element: HTMLElement): void => {
    restoreAnchor();
    anchorElement = element;
    previousAnchorName = element.style.getPropertyValue('anchor-name');
    element.style.setProperty('anchor-name', anchorName);
    try {
      tooltipRef.showPopover();
    } catch {
      restoreAnchor();
      return;
    }
    describedElement = element;
    previousDescribedBy = element.getAttribute('aria-describedby');
    const ids = new Set(previousDescribedBy?.split(/\s+/).filter(Boolean) ?? []);
    ids.add(tooltipId);
    element.setAttribute('aria-describedby', [...ids].join(' '));
  };

  const show = (event?: Event, delay = showDelay): void => {
    clearTimers();
    const element = resolveTrigger(event);
    if (!element || tooltipRef.matches(':popover-open')) {
      return;
    }
    const presentWhenReady = (): void => {
      if (delay > 0 && crossingTooltip && crossingTooltip.ownerDocument === element.ownerDocument) {
        showTimer = setTimeout(presentWhenReady, TOOLTIP_HIDE_DELAY_MS);
        return;
      }
      present(element);
    };
    showTimer = setTimeout(presentWhenReady, delay);
  };

  const hide = (): void => {
    clearTimers();
    hideTimer = setTimeout(dismiss, hideDelay);
  };

  const leaveTrigger = (event: MouseEvent): void => {
    hide();
    if (!anchorElement || !tooltipRef.matches(':popover-open')) {
      return;
    }
    const tip = tooltipRef.getBoundingClientRect();
    const button = anchorElement.getBoundingClientRect();
    if (tip.top <= button.bottom || event.clientY < Math.floor(button.bottom)) {
      return;
    }

    // Observe movement without placing a hit target over the intervening controls.
    const doc = tooltipRef.ownerDocument;
    let y = event.clientY;
    const move = (next: MouseEvent): void => {
      if (
        next.clientY < y ||
        next.clientY > tip.top ||
        next.clientX < Math.min(button.left, tip.left) ||
        next.clientX > Math.max(button.right, tip.right)
      ) {
        stopTracking?.();
        return;
      }
      if (next.clientY > y) {
        y = next.clientY;
        clearTimeout(hideTimer);
        hideTimer = setTimeout(dismiss, hideDelay);
      }
    };
    crossingTooltip = tooltipRef;
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mousedown', dismiss, true);
    stopTracking = () => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mousedown', dismiss, true);
      if (crossingTooltip === tooltipRef) {
        crossingTooltip = undefined;
      }
      stopTracking = undefined;
    };
  };

  onCleanup(dismiss);

  return (
    <span
      ref={(element) => {
        triggerRef = element;
      }}
      class={styles.trigger}
      onMouseEnter={(event) => show(event)}
      onMouseLeave={leaveTrigger}
      onFocusIn={(event) => show(event, 0)}
      onFocusOut={(event) => {
        if (!triggerRef.contains(event.relatedTarget as Node | null)) {
          hide();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && tooltipRef.matches(':popover-open')) {
          dismiss();
        }
      }}
    >
      {local.children}
      <div
        ref={(element) => {
          tooltipRef = element;
        }}
        id={tooltipId}
        popover="manual"
        role="tooltip"
        class={styles.content}
        data-placement={local.placement ?? 'bottom'}
        style={{ 'position-anchor': anchorName, '--xeg-tooltip-offset': `${local.offset ?? 6}px` }}
        onMouseEnter={clearTimers}
        onMouseLeave={hide}
      >
        {local.content}
      </div>
    </span>
  );
}
