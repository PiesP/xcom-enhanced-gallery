// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

import { TOOLBAR_ICON_SIZE_VAR } from '@constants/css';
import { IconButton } from '@shared/components/ui/Button/IconButton';
import type { LucideIconName } from '@shared/components/ui/Icon/lucide/icon-nodes';
import { LucideIcon } from '@shared/components/ui/Icon/lucide/lucide-icons';
import { SettingsControls } from '@shared/components/ui/Settings/SettingsControls';
import { SettingsPersistenceNotice } from '@shared/components/ui/Settings/SettingsPersistenceNotice';
import type { ToolbarSettingsControllerResult } from '@shared/hooks/toolbar/use-toolbar-settings-controller.types';
import { useTranslation } from '@shared/hooks/use-translation';
import { getEventManager } from '@shared/services/event-manager';
import type { DownloadStatus } from '@shared/state/signals/gallery-download-signals';
import type { ImageFitMode } from '@shared/types/settings.types';
import { shouldAllowWheelDefault as shouldAllowWheelDefaultBase } from '@shared/utils/events/wheel-scroll-guard';
import { KEYBOARD_HELP_REQUEST } from '@shared/utils/events/handlers/keyboard-help-event';
import { cx } from '@shared/utils/text/formatting';
import type { JSXElement } from 'solid-js';
import { createEffect, createMemo, createSignal, onCleanup, Show, splitProps } from 'solid-js';
import styles from './Toolbar.module.css';
import { TweetTextPanel } from './TweetTextPanel';

type ToolbarViewNavState = {
  readonly prevDisabled: boolean;
  readonly nextDisabled: boolean;
  readonly canDownloadAll: boolean;
  readonly downloadDisabled: boolean;
  readonly anyActionDisabled: boolean;
};

type FitModeDefinition = {
  readonly mode: ImageFitMode;
  readonly iconName: LucideIconName;
};

interface ToolbarViewProps {
  /** Current media index */
  readonly currentIndex: number;
  /** Total number of media items */
  readonly totalCount: number;
  /** Whether toolbar is disabled */
  readonly disabled: boolean;
  /** Current fit mode */
  readonly currentFitMode: ImageFitMode;
  /** Download lifecycle visible at the gallery boundary */
  readonly downloadStatus: DownloadStatus;
  /** Tweet text content */
  readonly tweetText: string | null;
  /** Tweet text content */
  readonly tweetTextContent: string | null;
  /** Tweet URL */
  readonly tweetUrl: string | null;
  /** ARIA label */
  readonly 'aria-label'?: string | undefined;
  /** ARIA describedby */
  readonly 'aria-describedby'?: string | undefined;
  /** Tab index */
  readonly tabIndex?: number | undefined;
  /** Test ID */
  readonly 'data-testid'?: string | undefined;
  /** Toolbar class name generator */
  readonly toolbarClass: () => string;
  /** Toolbar data state generator */
  readonly toolbarDataState: () => string;
  /** Navigation state generator */
  readonly navState: () => ToolbarViewNavState;
  /** Displayed index generator */
  readonly displayedIndex: () => number | null;
  /** Progress width generator */
  readonly progressWidth: () => string;
  /** Fit mode order */
  readonly fitModeOrder: ReadonlyArray<FitModeDefinition>;
  /** Fit mode labels */
  readonly fitModeLabels: Record<ImageFitMode, { label: string; title: string }>;
  /** Fit mode click handler factory */
  readonly handleFitModeClick: (mode: ImageFitMode) => (event: MouseEvent) => void;
  /** Fit mode disabled checker */
  readonly isFitDisabled: (mode: ImageFitMode) => boolean;
  /** Previous click handler */
  readonly onPreviousClick: (event: MouseEvent) => void;
  /** Next click handler */
  readonly onNextClick: (event: MouseEvent) => void;
  /** Download current handler */
  readonly onDownloadCurrent: (event: MouseEvent) => void;
  /** Download all handler */
  readonly onDownloadAll: (event: MouseEvent) => void;
  /** Close click handler */
  readonly onCloseClick: (event: MouseEvent) => void;
  /** Settings controller */
  readonly settingsController: ToolbarSettingsControllerResult;
  /** Whether to show settings button */
  readonly showSettingsButton: boolean;
  /** Tweet panel expanded state */
  readonly isTweetPanelExpanded: () => boolean;
  /** Toggle tweet panel */
  readonly toggleTweetPanelExpanded: () => void;
  /** Close sibling panels before the keyboard help opens. */
  readonly onOpenHelp?: (() => void) | undefined;
  /** Focus event handler */
  readonly onFocus?: ((event: FocusEvent) => void) | undefined;
  /** Blur event handler */
  readonly onBlur?: ((event: FocusEvent) => void) | undefined;
}

const SCROLLABLE_SELECTOR = '[data-gallery-scrollable="true"]';
const SCROLL_LOCK_TOLERANCE = 1;

const shouldAllowWheelDefault = (event: WheelEvent): boolean => {
  return shouldAllowWheelDefaultBase(event, {
    scrollableSelector: SCROLLABLE_SELECTOR,
    tolerance: SCROLL_LOCK_TOLERANCE,
  });
};

export function ToolbarView(props: ToolbarViewProps): JSXElement {
  const [local] = splitProps(props, [
    'totalCount',
    'currentIndex',
    'disabled',
    'currentFitMode',
    'downloadStatus',
    'tweetText',
    'tweetTextContent',
    'tweetUrl',
    'fitModeLabels',
    'fitModeOrder',
    'tabIndex',
    'onFocus',
    'onBlur',
    'navState',
    'displayedIndex',
    'progressWidth',
    'toolbarClass',
    'toolbarDataState',
    'handleFitModeClick',
    'isFitDisabled',
    'onPreviousClick',
    'onNextClick',
    'onDownloadCurrent',
    'onDownloadAll',
    'onCloseClick',
    'settingsController',
    'showSettingsButton',
    'isTweetPanelExpanded',
    'toggleTweetPanelExpanded',
    'onOpenHelp',
    'aria-label',
    'aria-describedby',
    'data-testid',
  ]);
  const totalCount = createMemo(() => local.totalCount);
  const currentIndex = createMemo(() => local.currentIndex);
  const isToolbarDisabled = createMemo(() => local.disabled);
  const activeFitMode = createMemo(() => local.currentFitMode);
  const downloadStatus = createMemo(() => local.downloadStatus);
  const tweetText = createMemo(() => local.tweetText);
  const tweetTextContent = createMemo(() => local.tweetTextContent);
  const tweetUrl = createMemo(() => local.tweetUrl);

  // Element refs
  const [toolbarElement, setToolbarElement] = createSignal<HTMLFieldSetElement | null>(null);
  const [counterElement, setCounterElement] = createSignal<HTMLSpanElement | null>(null);
  const [settingsPanelEl, setSettingsPanelEl] = createSignal<HTMLElement | null>(null);
  const [tweetPanelEl, setTweetPanelEl] = createSignal<HTMLElement | null>(null);
  const [helpPanelEl, setHelpPanelEl] = createSignal<HTMLElement | null>(null);
  const [helpExpanded, setHelpExpanded] = createSignal(false);
  let helpButtonEl: HTMLButtonElement | undefined;
  let helpCloseEl: HTMLButtonElement | undefined;
  const translate = useTranslation();

  const closeHelp = (restoreFocus: boolean): void => {
    if (!helpExpanded()) {
      return;
    }
    setHelpExpanded(false);
    if (restoreFocus && helpButtonEl?.isConnected) {
      helpButtonEl.focus({ preventScroll: true });
    }
  };

  const openHelp = (): void => {
    if (helpExpanded()) {
      return;
    }
    local.onOpenHelp?.();
    const focusedAtOpen = document.activeElement;
    setHelpExpanded(true);
    queueMicrotask(() => {
      if (helpExpanded() && document.activeElement === focusedAtOpen) {
        helpCloseEl?.focus({ preventScroll: true });
      }
    });
  };

  const handleHelpRequest = (): void => openHelp();
  document.body.addEventListener(KEYBOARD_HELP_REQUEST, handleHelpRequest);
  onCleanup(() => document.body.removeEventListener(KEYBOARD_HELP_REQUEST, handleHelpRequest));

  createEffect(() => {
    if (local.settingsController.isSettingsExpanded() || local.isTweetPanelExpanded()) {
      closeHelp(false);
    }
  });

  // Memos for derived state
  const nav = createMemo(() => local.navState());
  const fitModeLabels = () => local.fitModeLabels;

  const assignToolbarRef = (element: HTMLFieldSetElement | null) => {
    setToolbarElement(element);
    local.settingsController.assignToolbarRef(element);
  };

  const assignSettingsPanelRef = (element: HTMLElement | null) => {
    setSettingsPanelEl(element);
    local.settingsController.assignSettingsPanelRef(element);
  };

  createEffect(() => {
    const toolbar = toolbarElement();
    const counter = counterElement();
    if (!toolbar && !counter) {
      return;
    }

    const current = String(currentIndex());
    const focused = String(local.displayedIndex() ?? -1);

    if (toolbar) {
      toolbar.dataset.currentIndex = current;
      toolbar.dataset.focusedIndex = focused;
    }
    if (counter) {
      counter.dataset.currentIndex = current;
      counter.dataset.focusedIndex = focused;
    }
  });
  const hasTweetContent = () => !!(tweetTextContent() || tweetText() || tweetUrl());
  const displayedPosition = createMemo(() => {
    const index = local.displayedIndex();
    return index === null ? null : index + 1;
  });

  const positionLabel = () => {
    const displayed = local.displayedIndex();
    return displayed === null
      ? translate('tb.noMedia')
      : translate('tb.mediaPosition', { index: displayed + 1, total: totalCount() });
  };
  const downloadStatusLabel = (): string => {
    switch (downloadStatus()) {
      case 'working':
        return translate('msg.dl.status.working');
      case 'handedOff':
        return translate('msg.dl.status.handedOff');
      case 'error':
        return translate('msg.dl.status.error');
      default:
        return '';
    }
  };

  const toolbarButtonClass = (...extra: (string | undefined)[]) =>
    cx(styles.toolbarButton, 'xeg-inline-center', ...extra);

  const toolbarStateClass = () => {
    switch (local.toolbarDataState()) {
      case 'loading':
        return styles.stateLoading;
      case 'downloading':
        return styles.stateDownloading;
      case 'error':
        return styles.stateError;
      default:
        return styles.stateIdle;
    }
  };

  /**
   * Handle wheel events within toolbar panels.
   * - If inside a scrollable element (e.g., tweet text): consume scroll internally, stop propagation
   * - Otherwise: let event propagate to gallery (which may hide toolbar on scroll)
   */
  const handlePanelWheel = (event: WheelEvent) => {
    if (!shouldAllowWheelDefault(event)) {
      return;
    }
    event.stopPropagation();
  };

  /**
   * Prevent scroll chaining from toolbar buttons/controls.
   * - If the scroll can be consumed by a nested scrollable: stop propagation only
   *   (the gallery's own wheel handler will still see the event).
   * - Otherwise: prevent default browser scroll + stop propagation.
   * Note: stopImmediatePropagation is intentionally NOT used here — the gallery's
   * wheel redirect handler on the container may still need to see this event.
   */
  const preventScrollChaining = (event: WheelEvent) => {
    if (shouldAllowWheelDefault(event)) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const registerWheelListener = (
    getElement: () => HTMLElement | null,
    handler: (event: WheelEvent) => void,
    options: { readonly passive: boolean; readonly context: string }
  ) => {
    createEffect(() => {
      const element = getElement();
      if (!element) {
        return;
      }

      const controller = new AbortController();
      const eventManager = getEventManager();
      const listener: EventListener = (event) => handler(event as WheelEvent);

      eventManager.addEventListener(element, 'wheel', listener, {
        passive: options.passive,
        signal: controller.signal,
        context: options.context,
      });

      onCleanup(() => {
        controller.abort();
        eventManager.removeByContext(options.context);
      });
    });
  };

  // Register wheel event listeners with explicit passive configuration.
  // - passive: false when we may call preventDefault()
  // - passive: true for tweet panel so boundaries can propagate to the gallery
  registerWheelListener(toolbarElement, preventScrollChaining, {
    passive: false,
    context: 'toolbar:wheel:prevent-scroll-chaining',
  });
  registerWheelListener(settingsPanelEl, preventScrollChaining, {
    passive: false,
    context: 'toolbar:wheel:prevent-scroll-chaining:settings-panel',
  });
  registerWheelListener(tweetPanelEl, handlePanelWheel, {
    passive: true,
    context: 'toolbar:wheel:panel',
  });
  registerWheelListener(helpPanelEl, preventScrollChaining, {
    passive: false,
    context: 'toolbar:wheel:prevent-scroll-chaining:help-panel',
  });

  return (
    <fieldset
      ref={assignToolbarRef}
      class={cx(
        local.toolbarClass(),
        toolbarStateClass(),
        local.settingsController.isSettingsExpanded() ? styles.settingsExpanded : undefined,
        local.isTweetPanelExpanded() ? styles.tweetPanelExpanded : undefined,
        helpExpanded() ? styles.helpPanelExpanded : undefined
      )}
      aria-describedby={local['aria-describedby']}
      disabled={isToolbarDisabled()}
      data-testid={__DEV__ ? local['data-testid'] : undefined}
      data-gallery-element="toolbar"
      tabIndex={local.tabIndex}
      onFocus={local.onFocus as ((event: FocusEvent) => void) | undefined}
      onBlur={local.onBlur as ((event: FocusEvent) => void) | undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && helpExpanded()) {
          event.preventDefault();
          event.stopPropagation();
          closeHelp(true);
          return;
        }
        local.settingsController.handleToolbarKeyDown(event);
      }}
    >
      <legend class="xeg-sr-only">{local['aria-label'] ?? translate('tb.galleryToolbar')}</legend>
      <div class={cx(styles.toolbarContent, 'xeg-row-center')}>
        <div class={styles.toolbarControls}>
          <fieldset class={styles.toolbarGroup}>
            <legend class="xeg-sr-only">{translate('tb.navigationGroup')}</legend>
            <IconButton
              class={toolbarButtonClass()}
              size="toolbar"
              aria-label={translate('tb.prev')}
              tooltip={translate('tb.prev')}
              disabled={nav().prevDisabled}
              onClick={local.onPreviousClick}
            >
              <LucideIcon name="chevron-left" size={TOOLBAR_ICON_SIZE_VAR} />
            </IconButton>

            <div class={styles.counterBlock}>
              <div class={cx(styles.mediaCounterWrapper, 'xeg-inline-center')}>
                <span
                  ref={(element) => {
                    setCounterElement(element);
                  }}
                  id="xeg-toolbar-counter"
                  data-gallery-element="position"
                  data-position={displayedPosition() ?? 0}
                  data-total={totalCount()}
                  class={cx(styles.mediaCounter, 'xeg-inline-center')}
                >
                  <span class="xeg-sr-only">{positionLabel()}</span>
                  <span aria-hidden="true" class={styles.currentIndex}>
                    {displayedPosition() ?? '—'}
                  </span>
                  <Show when={local.displayedIndex() !== null}>
                    <span aria-hidden="true" class={styles.separator}>
                      /
                    </span>
                    <span aria-hidden="true" class={styles.totalCount}>
                      {totalCount()}
                    </span>
                  </Show>
                </span>
                <div class={styles.progressBar} aria-hidden="true">
                  <div
                    class={styles.progressFill}
                    style={{ '--xeg-progress-width': local.progressWidth() }}
                  />
                </div>
              </div>
            </div>

            <IconButton
              class={toolbarButtonClass()}
              size="toolbar"
              aria-label={translate('tb.next')}
              tooltip={translate('tb.next')}
              disabled={nav().nextDisabled}
              onClick={local.onNextClick}
            >
              <LucideIcon name="chevron-right" size={TOOLBAR_ICON_SIZE_VAR} />
            </IconButton>
            <IconButton
              ref={(button) => {
                helpButtonEl = button;
              }}
              id="keyboard-help-button"
              class={toolbarButtonClass()}
              size="toolbar"
              aria-label={translate('tb.helpOpen')}
              aria-expanded={helpExpanded() ? 'true' : 'false'}
              aria-controls="toolbar-keyboard-help-panel"
              tooltip={translate('tb.helpOpen')}
              disabled={isToolbarDisabled()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (helpExpanded()) {
                  closeHelp(true);
                } else {
                  openHelp();
                }
              }}
            >
              <span aria-hidden="true">?</span>
            </IconButton>
          </fieldset>

          <fieldset class={cx(styles.toolbarGroup, styles.fitGroup)}>
            <legend class="xeg-sr-only">{translate('tb.fitGroup')}</legend>
            {/* The parent passes the fixed fit-mode order; button state and labels update through Solid accessors. */}
            {local.fitModeOrder.map(({ mode, iconName }) => {
              const label = fitModeLabels()[mode];
              return (
                <IconButton
                  class={toolbarButtonClass(styles.fitButton)}
                  size="toolbar"
                  onClick={local.handleFitModeClick(mode)}
                  disabled={local.isFitDisabled(mode)}
                  aria-label={label.label}
                  tooltip={label.title}
                  aria-pressed={activeFitMode() === mode}
                >
                  <LucideIcon name={iconName} size={TOOLBAR_ICON_SIZE_VAR} />
                </IconButton>
              );
            })}
            <span
              class={styles.fitModeLabel}
              data-gallery-element="fit-mode-label"
              aria-hidden="true"
            >
              {translate('tb.currentFit', { mode: fitModeLabels()[activeFitMode()].label })}
            </span>
          </fieldset>

          <fieldset class={styles.toolbarGroup}>
            <legend class="xeg-sr-only">{translate('tb.downloadGroup')}</legend>
            <IconButton
              class={toolbarButtonClass(styles.downloadButton, styles.downloadCurrent)}
              size="toolbar"
              onClick={local.onDownloadCurrent}
              disabled={nav().downloadDisabled}
              aria-busy={downloadStatus() === 'working'}
              aria-label={translate('tb.dl')}
              tooltip={translate('tb.dl')}
            >
              <LucideIcon name="download" size={TOOLBAR_ICON_SIZE_VAR} />
            </IconButton>

            {nav().canDownloadAll && (
              <IconButton
                class={toolbarButtonClass(styles.downloadButton, styles.downloadAll)}
                size="toolbar"
                onClick={local.onDownloadAll}
                disabled={nav().downloadDisabled}
                aria-busy={downloadStatus() === 'working'}
                aria-label={translate('tb.dlAllCt', { count: totalCount() })}
                tooltip={translate('tb.dlAllCt', { count: totalCount() })}
              >
                <LucideIcon name="folder-down" size={TOOLBAR_ICON_SIZE_VAR} />
              </IconButton>
            )}
          </fieldset>

          <fieldset class={styles.toolbarGroup}>
            <legend class="xeg-sr-only">{translate('tb.auxGroup')}</legend>
            {local.showSettingsButton && (
              <IconButton
                ref={local.settingsController.assignSettingsButtonRef}
                id="settings-button"
                class={toolbarButtonClass()}
                size="toolbar"
                aria-label={translate('tb.setOpen')}
                aria-expanded={local.settingsController.isSettingsExpanded() ? 'true' : 'false'}
                aria-controls="toolbar-settings-panel"
                tooltip={translate('tb.setOpen')}
                disabled={isToolbarDisabled()}
                onMouseDown={local.settingsController.handleSettingsMouseDown}
                onClick={local.settingsController.handleSettingsClick}
              >
                <LucideIcon name="settings-2" size={TOOLBAR_ICON_SIZE_VAR} />
              </IconButton>
            )}

            {hasTweetContent() && (
              <IconButton
                id="tweet-text-button"
                class={toolbarButtonClass()}
                size="toolbar"
                aria-label={translate('tb.twTxt')}
                aria-expanded={local.isTweetPanelExpanded() ? 'true' : 'false'}
                aria-controls="toolbar-tweet-panel"
                tooltip={translate('tb.twTxt')}
                disabled={isToolbarDisabled()}
                onClick={local.toggleTweetPanelExpanded}
              >
                <LucideIcon name="messages-square" size={TOOLBAR_ICON_SIZE_VAR} />
              </IconButton>
            )}

            <IconButton
              class={toolbarButtonClass(styles.closeButton)}
              size="toolbar"
              aria-label={translate('tb.cls')}
              tooltip={translate('tb.cls')}
              disabled={isToolbarDisabled()}
              onClick={local.onCloseClick}
            >
              <LucideIcon name="x" size={TOOLBAR_ICON_SIZE_VAR} />
            </IconButton>
          </fieldset>

          <Show when={downloadStatus() !== 'idle'}>
            <span
              class={styles.downloadStatus}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              data-download-status={downloadStatus()}
            >
              {downloadStatusLabel()}
            </span>
          </Show>
        </div>
      </div>

      <SettingsPersistenceNotice
        expanded={local.settingsController.isSettingsExpanded()}
        onOpen={(event) => {
          toolbarElement()?.querySelector<HTMLButtonElement>('#settings-button')?.focus();
          local.settingsController.handleSettingsClick(event);
        }}
      />

      {/* Click handling only stops backdrop propagation; keyboard interaction stays on the native controls inside the panel. */}
      <section
        ref={assignSettingsPanelRef}
        id="toolbar-settings-panel"
        class={cx(
          styles.settingsPanel,
          local.settingsController.isSettingsExpanded() ? styles.panelExpanded : undefined
        )}
        data-gallery-scrollable="true"
        onMouseDown={local.settingsController.handlePanelMouseDown}
        aria-label={translate('tb.settingsPanel')}
        aria-labelledby="settings-button"
        data-gallery-element="settings-panel"
        onClick={local.settingsController.handlePanelClick}
      >
        <Show when={local.settingsController.isSettingsExpanded()}>
          <SettingsControls
            currentTheme={local.settingsController.currentTheme}
            currentLanguage={local.settingsController.currentLanguage}
            onThemeChange={local.settingsController.handleThemeChange}
            onLanguageChange={local.settingsController.handleLanguageChange}
            compact
            data-testid={__DEV__ ? 'settings-controls' : undefined}
          />
        </Show>
      </section>

      <section
        ref={setHelpPanelEl}
        id="toolbar-keyboard-help-panel"
        class={cx(styles.helpPanel, helpExpanded() ? styles.panelExpanded : undefined)}
        data-gallery-element="keyboard-help-panel"
        data-gallery-scrollable="true"
        aria-label={translate('tb.helpPanel')}
        aria-labelledby="keyboard-help-button"
        onClick={(event) => event.stopPropagation()}
      >
        <Show when={helpExpanded()}>
          <div class={styles.helpPanelBody}>
            <div class={styles.helpPanelHeader}>
              <strong>{translate('msg.kb.t')}</strong>
              <button
                ref={(button) => {
                  helpCloseEl = button;
                }}
                type="button"
                class={styles.helpCloseButton}
                onClick={() => closeHelp(true)}
              >
                {translate('tb.helpClose')}
              </button>
            </div>
            <ul class={styles.helpList}>
              <li>{translate('msg.kb.prev')}</li>
              <li>{translate('msg.kb.next')}</li>
              <li>{translate('msg.kb.firstLast')}</li>
              <li>{translate('msg.kb.five')}</li>
              <li>{translate('msg.kb.vertical')}</li>
              <li>{translate('msg.kb.playback')}</li>
              <li>{translate('msg.kb.focus')}</li>
              <li>{translate('msg.kb.cls')}</li>
              <li>{translate('msg.kb.toggle')}</li>
            </ul>
            <p>{translate('msg.kb.context')}</p>
            <p>{translate('msg.kb.recovery')}</p>
          </div>
        </Show>
      </section>

      <section
        ref={setTweetPanelEl}
        id="toolbar-tweet-panel"
        class={cx(
          styles.tweetPanel,
          local.isTweetPanelExpanded() ? styles.panelExpanded : undefined
        )}
        aria-label={translate('tb.twPanel')}
        aria-labelledby="tweet-text-button"
        data-gallery-element="tweet-panel"
      >
        <Show when={local.isTweetPanelExpanded() && hasTweetContent()}>
          <TweetTextPanel
            tweetText={tweetText() ?? undefined}
            tweetTextContent={tweetTextContent() ?? undefined}
            tweetUrl={tweetUrl() ?? undefined}
          />
        </Show>
      </section>
    </fieldset>
  );
}
