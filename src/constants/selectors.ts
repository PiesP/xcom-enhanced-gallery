// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/** @fileoverview DOM selector constants for X.com elements. */

const TWEET_PHOTO_SELECTOR = '[data-testid="tweetPhoto"]' as const;
export const TWEET_TEXT_SELECTOR = '[data-testid="tweetText"]' as const;
const VIDEO_PLAYER_SELECTOR = '[data-testid="videoPlayer"]' as const;
export const X_WEB_TRIGGER = '[data-slot="xds-context-menu-trigger"][data-press-control]';
export const X_WEB_VIDEO_GROUP = '[role="group"][data-press-control]';
const X_WEB_HIT_BUTTON = 'button[aria-hidden="true"][tabindex="-1"]:empty';
// GIF players omit the group wrapper. Their trigger immediately follows the MP4.
export const X_WEB_GIF_TRIGGER = `article video[src^="https://video.twimg.com/tweet_video/"] + ${X_WEB_TRIGGER}`;
export const X_WEB_VIDEO_SURFACE = [
  `article ${X_WEB_VIDEO_GROUP} ${X_WEB_TRIGGER} ${X_WEB_HIT_BUTTON}`,
  `${X_WEB_GIF_TRIGGER} > ${X_WEB_HIT_BUTTON}`,
].join(', ');
export const VIDEO_PLAYER_CONTEXT_SELECTOR =
  `${VIDEO_PLAYER_SELECTOR},${X_WEB_VIDEO_SURFACE},[data-testid="videoComponent"],[data-testid="videoPlayerControls"],[data-testid="videoPlayerOverlay"],[role="application"],[aria-label*="Video"]` as const;
export const STATUS_LINK_SELECTOR = 'a[href*="/status/"]' as const;
export const MEDIA_CONTAINER_SELECTORS = [TWEET_PHOTO_SELECTOR, VIDEO_PLAYER_SELECTOR] as const;
export const VIDEO_CONTAINER_SELECTORS = [VIDEO_PLAYER_SELECTOR, 'video'] as const;
export const IMAGE_CONTAINER_SELECTORS = [
  TWEET_PHOTO_SELECTOR,
  'img[src*="pbs.twimg.com"]',
] as const;
export const MEDIA_VIEWER_SELECTORS = [
  '[data-testid="photoViewer"]',
  '[aria-modal="true"][data-testid="Drawer"]',
  '[aria-roledescription="carousel"]',
] as const;
