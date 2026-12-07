// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { imagePanBounds } from '@features/gallery/hooks/gallery-image-pan';
import { describe, expect, it } from 'vite-plus/test';

describe('image pan bounds', () => {
  it('preserves Original mode on axes where the image fits', () => {
    expect(imagePanBounds(332, -20, 350, 800, 'original')).toEqual({ min: 332, max: 332 });
    expect(imagePanBounds(0, 2, 800.5, 800, 'original')).toEqual({ min: 0, max: 0 });
  });

  it('keeps both bounds reachable from the middle or the end of an oversized image', () => {
    expect(imagePanBounds(200, -190, 1500, 800, 'original')).toEqual({ min: 10, max: 710 });
    expect(imagePanBounds(710, -700, 1500, 800, 'original')).toEqual({ min: 10, max: 710 });
  });

  it('preserves the anchor across fractional offsets and viewport changes', () => {
    expect(imagePanBounds(0, 8.25, 1500.5, 800, 'original')).toEqual({ min: 0, max: 708.75 });
    expect(imagePanBounds(400.25, -392, 1500.5, 1000, 'original')).toEqual({
      min: 8.25,
      max: 508.75,
    });
    expect(imagePanBounds(600, -590, 1500, 1000, 'original')).toEqual({ min: 10, max: 600 });
  });

  it('reveals either clipped edge of a Fit Width image shorter than the viewport', () => {
    expect(imagePanBounds(0, 140, 380, 400, 'fitWidth')).toEqual({ min: 0, max: 120 });
    expect(imagePanBounds(80, -50, 380, 400, 'fitWidth')).toEqual({ min: 30, max: 80 });
    expect(imagePanBounds(120, 20, 380, 400, 'fitWidth')).toEqual({ min: 120, max: 120 });
  });

  it('ignores rounding-only clipping in Fit Width', () => {
    expect(imagePanBounds(15, -0.5, 401, 400, 'fitWidth')).toEqual({ min: 15, max: 15 });
  });
});
