// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { diagnose } from '../../../scripts/check/fxembed.ts';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function pair() {
  const dir = mkdtempSync(join(tmpdir(), 'xeg-fx-'));
  roots.push(dir);
  const video = 'https://video.twimg.com/ext_tw_video/21/vid/clip.mp4';
  const poster = 'https://pbs.twimg.com/ext_tw_video_thumb/21/img/preview.jpg';
  const photo = 'https://pbs.twimg.com/media/photo.jpg';
  const dimensions = { width: 800, height: 600 };
  const xPhoto = { type: 'photo', id_str: '22', media_url_https: photo, original_info: dimensions };
  const fxPhoto = { type: 'photo', id: '22', url: photo, ...dimensions };
  const x = {
    rest_id: '123',
    legacy: {
      extended_entities: {
        media: [
          {
            type: 'video',
            id_str: '21',
            media_url_https: poster,
            original_info: dimensions,
            video_info: {
              variants: [
                { content_type: 'video/mp4', url: video + '?private=sentinel', bitrate: 100 },
              ],
            },
          },
          xPhoto,
        ],
      },
    },
    quoted_status_result: {
      result: {
        rest_id: '321',
        legacy: { extended_entities: { media: [{ ...xPhoto, id_str: '23' }] } },
      },
    },
  };
  const format = { container: 'mp4', url: video, bitrate: 100 };
  const fx = {
    code: 200,
    status: {
      type: 'status',
      id: '123',
      media: {
        all: [
          {
            type: 'video',
            id: '21',
            url: video,
            thumbnail_url: poster,
            ...dimensions,
            formats: [format],
          },
          fxPhoto,
        ],
      },
      quote: { type: 'status', id: '321', media: { all: [{ ...fxPhoto, id: '23' }] } },
    },
  };
  const input = (mode = '--offline', source = join(dir, 'fx.json')) => {
    const path = join(dir, 'x.json');
    writeFileSync(path, JSON.stringify({ data: { tweetResult: { result: x } } }));
    writeFileSync(join(dir, 'fx.json'), JSON.stringify(fx));
    return [mode, source, path];
  };
  return { x, fx, format, input };
}

it('compares ordered media and a direct quote offline without exposing response values', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { input, fx, format } = pair();
  expect(await diagnose(input())).toEqual({
    match: true,
    photos: 2,
    videos: 1,
    mp4: 1,
    hls: 0,
    differences: [],
  });
  format.bitrate++;
  fx.status.quote.id = '999';
  expect((await diagnose(input())).differences).toEqual(['post[0].formats', 'quote.owner']);
  fx.status.media.all.reverse();
  expect((await diagnose(input())).differences).toContain('post[0].mediaId');
  expect(fetch).not.toHaveBeenCalled();
});

it('counts X media when a quote is absent and flags missing HLS independently', async () => {
  const { input, x, fx } = pair();
  Object.assign(fx.status, { quote: null });
  const info = x.legacy.extended_entities.media.find((entry) => 'video_info' in entry)!.video_info;
  Object.assign(info, {
    variants: [
      ...info.variants,
      {
        content_type: 'application/x-mpegURL',
        url: 'https://video.twimg.com/ext_tw_video/21/pl/master.m3u8',
      },
    ],
  });
  expect(await diagnose(input())).toEqual({
    match: false,
    photos: 2,
    videos: 1,
    mp4: 1,
    hls: 1,
    differences: ['post[0].formats', 'quote.owner', 'quote.count'],
  });
});

it('sends only the explicit matching public ID to a fixed endpoint', async () => {
  const { input, fx, x } = pair();
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(fx));
  vi.stubGlobal('fetch', fetch);
  for (const id of ['123?x=1', '456', 'https://example.org']) {
    await expect(diagnose(input('--public-id', id))).rejects.toThrow();
  }
  expect((await diagnose(input('--public-id', '123'))).match).toBe(true);
  Object.assign(x, { core: { user_results: { result: { legacy: { protected: true } } } } });
  await expect(diagnose(input('--public-id', '123'))).rejects.toThrow('Protected');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('https://api.fxtwitter.com/2/status/123', {
    credentials: 'omit',
    redirect: 'error',
    signal: expect.any(AbortSignal),
  });
});

it('keeps transport failures and unsupported responses separate from differences', async () => {
  const { input, fx, format } = pair();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })));
  await expect(diagnose(input('--public-id', '123'))).rejects.toThrow('429');
  fx.code = 404;
  await expect(diagnose(input())).rejects.toThrow('Provider error');
  fx.code = 200;
  format.url = 'https://other.invalid/file.mp4';
  await expect(diagnose(input())).rejects.toThrow('Unexpected media origin');
});

it('reports CLI exit codes without logging file paths, signed URLs or malformed input', () => {
  const { input, fx } = pair();
  const run = (args: string[]) =>
    spawnSync(process.execPath, ['scripts/check/fxembed.ts', ...args], { encoding: 'utf8' });
  expect(run(input()).status).toBe(0);
  fx.status.media.all.pop();
  const mismatch = run(input());
  expect(mismatch.status).toBe(1);
  expect(mismatch.stdout).toContain('post.count');
  expect(mismatch.stdout).not.toContain('sentinel');
  const args = input();
  writeFileSync(args[2]!, 'invalid secret-sentinel');
  const invalid = run(args);
  expect(invalid.status).toBe(2);
  expect(invalid.stderr).not.toContain('sentinel');
  expect(invalid.stderr).not.toContain(args[2]);
});
