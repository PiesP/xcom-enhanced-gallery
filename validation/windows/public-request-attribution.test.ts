// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { describe, expect, it } from 'vite-plus/test';
import { publicInitiatorSource, publicRequestCategory } from './live-page.ts';

describe('public request attribution', () => {
  it('binds the two expected provider routes to their origins', () => {
    expect(
      publicRequestCategory('https://x.com/i/api/graphql/id/TweetResultByRestId?q=private')
    ).toBe('tweet-result');
    expect(publicRequestCategory('https://api.x.com/2/guide.json')).toBe('guide');
    expect(
      publicRequestCategory('https://example.org/i/api/graphql/id/TweetResultByRestId')
    ).toBeNull();
    expect(
      publicRequestCategory('https://x.com:8443/i/api/graphql/id/TweetResultByRestId')
    ).toBeNull();
    expect(publicRequestCategory('invalid')).toBeNull();
  });

  it('reports bounded script ownership categories without preserving URLs', () => {
    expect(publicInitiatorSource('chrome-extension://abc/content.js', 'abc')).toBe(
      'installed-extension'
    );
    expect(publicInitiatorSource('chrome-extension://xyz/content.js', 'abc')).toBe(
      'other-extension'
    );
    expect(publicInitiatorSource('https://abs.twimg.com/some/script.js?v=1', 'abc')).toBe(
      'abs.twimg.com'
    );
    expect(publicInitiatorSource('https://other.example/path', 'abc')).toBe('other-https');
    expect(publicInitiatorSource('blob:null/data', 'abc')).toBe('unknown');
  });
});
