// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { panImageAxis } from '@features/gallery/hooks/gallery-image-pan';
import { describe, expect, it } from 'vite-plus/test';

describe('original image pan geometry', () => {
  it('preserves browser scrolling on axes where the image fits', () => {
    expect(panImageAxis(332, -20, 350, 800, -100)).toBe(332);
    expect(panImageAxis(0, 2, 800.5, 800, -100)).toBe(0);
  });

  it('clamps both ends of an oversized image and reverses immediately at the end', () => {
    expect(panImageAxis(200, -190, 1500, 800, 1000)).toBe(10);
    expect(panImageAxis(200, -190, 1500, 800, -1000)).toBe(710);
    expect(panImageAxis(710, -700, 1500, 800, 9)).toBe(701);
  });

  it('preserves the grab anchor across fractional offsets and viewport changes', () => {
    expect(panImageAxis(0, 8.25, 1500.5, 800, -5.5)).toBe(5.5);
    expect(panImageAxis(400.25, -392, 1500.5, 1000, -600)).toBe(508.75);
    expect(panImageAxis(600, -590, 1500, 1000, -60)).toBe(600);
    expect(panImageAxis(600, -590, 1500, 1000, 25)).toBe(575);
  });
});
