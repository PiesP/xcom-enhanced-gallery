// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { TLSSocket } from 'node:tls';
import { crc32, gzipSync } from 'node:zlib';
import { startHttpsLoopback } from './https-loopback-lifecycle.ts';
import { generateFixtureCertificate } from './userscript-loopback.ts';

const owner = '2106089751837278533';
const handle = 'SpaceX';
const watchPath = '/' + handle + '/status/' + owner;
const inputPath = 'validation/windows/inputs/native-zip-fixture';
const expectedDigests = {
  'manifest.json': 'c850ca5464ef0d2f5947d50c3e7ad1b3e0a93bcf0b6a0e88add0366c0b0434ce',
  'public-fields.json': '48afc8ff17bfa63dc99f5e5ed5894fd32eb725ab16af8e3aea5c98cea2772e70',
};
const memberBytes = [32999491, 26423134, 9203858] as const;
const transferBudget = 192 * 1024 * 1024;
export const expectedFirefoxZip = {
  name: handle + '_' + owner + '.zip',
  bytes: 68_626_925,
  sha256: '4f6c14f01aee00f4acec59fb2df0124a272eb08b6d964dce4a625068c05b0e12',
};
export const firefoxZipUrl = 'https://x.com' + watchPath;

type FixtureEntry = {
  filename: string;
  ownerId: string;
  ordinal: number;
  bytes: number;
  sha256: string;
  crc32: string;
  source: string;
  posterSha256: string;
};
type Route = {
  kind: 'document' | 'api' | 'poster' | 'original';
  bytes: Buffer;
  contentType: string;
};
type Event = {
  kind: Route['kind'];
  host: string;
  path: string;
  method: string;
  status: number;
  result: 'started' | 'served' | 'aborted';
  bytes: number;
  sha256: string | null;
  framing: 'chunked' | 'gzip' | 'fixed';
  wireBytes: number;
};
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const attribute = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

export async function readBoundInput(
  root: string,
  name: string,
  maximum: number,
  expected: string
) {
  const path = join(root, inputPath, name);
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const before = await file.stat();
    const named = await lstat(path);
    assert(
      before.isFile() &&
        named.isFile() &&
        named.dev === before.dev &&
        named.ino === before.ino &&
        before.size <= maximum,
      'Private native ZIP input is not a bounded regular file'
    );
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      assert(bytesRead > 0, 'Private native ZIP input changed while reading');
      offset += bytesRead;
    }
    const after = await file.stat();
    assert(
      after.size === before.size &&
        after.mtimeMs === before.mtimeMs &&
        after.ctimeMs === before.ctimeMs,
      'Private native ZIP input changed while reading'
    );
    assert.equal(sha(bytes), expected, 'Private native ZIP input digest differs');
    return bytes;
  } finally {
    await file.close();
  }
}

export async function startFirefoxZipFixture(root: string) {
  const manifest = JSON.parse(
    (
      await readBoundInput(root, 'manifest.json', 32_768, expectedDigests['manifest.json'])
    ).toString()
  ) as { members: FixtureEntry[] };
  const fields = JSON.parse(
    (
      await readBoundInput(
        root,
        'public-fields.json',
        131_072,
        expectedDigests['public-fields.json']
      )
    ).toString()
  ) as Record<string, Array<Record<string, unknown>>>;
  assert.equal(manifest.members.length, memberBytes.length);
  const routes = new Map<string, Route>();
  const media = [];
  const items: Array<{
    filename: string;
    bytes: Buffer;
    path: string;
    sha256: string;
    crc32: string;
  }> = [];
  const tiles = [];
  for (const [ordinal, entry] of manifest.members.entries()) {
    const filename = handle + '_' + owner + '_' + ordinal + '.mp4';
    const maximum = memberBytes[ordinal];
    assert(maximum && entry.ownerId === owner && entry.ordinal === ordinal);
    assert.equal(entry.filename, filename);
    assert.equal(entry.bytes, maximum);
    const bytes = await readBoundInput(root, filename, maximum, entry.sha256);
    assert.equal(bytes.length, maximum);
    assert.equal(crc32(bytes).toString(16).padStart(8, '0'), entry.crc32);
    const data = fields[owner]?.[ordinal];
    assert(data && typeof data.media_url_https === 'string');
    const source = new URL(entry.source);
    const poster = new URL(data.media_url_https);
    assert.equal(source.origin, 'https://video.twimg.com');
    assert.equal(poster.origin, 'https://pbs.twimg.com');
    assert.equal(source.search + source.hash + poster.search + poster.hash, '');
    const image = await readBoundInput(
      root,
      'poster-' + ordinal + '.jpg',
      262_144,
      entry.posterSha256
    );
    routes.set(source.host + source.pathname, {
      kind: 'original',
      bytes,
      contentType: 'video/mp4',
    });
    routes.set(poster.host + poster.pathname, {
      kind: 'poster',
      bytes: image,
      contentType: 'image/jpeg',
    });
    media.push({ ...data, id_str: data.id_str ?? 'fixture-' + ordinal });
    items.push({
      filename,
      bytes,
      path: source.pathname,
      sha256: entry.sha256,
      crc32: entry.crc32,
    });
    tiles.push(
      '<a href="' +
        watchPath +
        '/video/' +
        (ordinal + 1) +
        '"><div data-testid="videoPlayer">' +
        '<div ' +
        (ordinal === 0 ? 'id="original-video" ' : '') +
        'tabindex="0" data-testid="previewInterstitial" class="fixture-overlay" style="background-image:url(&quot;' +
        attribute(poster.href) +
        '&quot;)"></div><video preload="none" muted playsinline poster="' +
        attribute(poster.href) +
        '"><source src="' +
        attribute(source.href) +
        '" type="video/mp4"></video></div></a>'
    );
  }
  const html =
    '<!doctype html><style>[data-testid="videoPlayer"] video{display:none}' +
    '.fixture-overlay{width:240px;height:135px;background-size:cover;background-position:center}' +
    '</style><article data-testid="tweet"><a href="' +
    watchPath +
    '"><time>Post</time></a>' +
    tiles.join('') +
    '</article>';
  routes.set('x.com' + watchPath, {
    kind: 'document',
    bytes: Buffer.from(html),
    contentType: 'text/html',
  });
  const api: Route = {
    kind: 'api',
    contentType: 'application/json',
    bytes: Buffer.from(
      JSON.stringify({
        data: {
          tweetResult: {
            result: {
              __typename: 'Tweet',
              rest_id: owner,
              core: { user_results: { result: { legacy: { screen_name: handle } } } },
              legacy: { id_str: owner, full_text: '', extended_entities: { media } },
            },
          },
        },
      })
    ),
  };
  const events: Event[] = [];
  let requests = 0;
  let reservedBytes = 0;
  let overflow = false;
  const active = new Set<ServerResponse>();
  function serve(request: IncomingMessage, response: ServerResponse) {
    const host = request.headers.host?.replace(/:443$/u, '') ?? '';
    const method = request.method ?? '';
    const sni =
      request.socket instanceof TLSSocket ? Reflect.get(request.socket, 'servername') : '';
    const reject = (status: number) => {
      response.writeHead(status, { 'Content-Length': '0' }).end();
    };
    if (++requests > 128) {
      overflow = true;
      return reject(429);
    }
    if (sni && sni !== host) {
      return reject(403);
    }
    let url: URL;
    try {
      const target = request.url ?? '';
      if (!target.startsWith('/') || target.startsWith('//')) {
        return reject(400);
      }
      url = new URL(target, 'https://fixture.invalid');
    } catch {
      return reject(400);
    }
    let route = url.search ? undefined : routes.get(host + url.pathname);
    if (
      host === 'x.com' &&
      /^\/i\/api\/graphql\/[A-Za-z0-9_-]+\/TweetResultByRestId$/u.test(url.pathname)
    ) {
      try {
        const variables = JSON.parse(url.searchParams.get('variables') ?? '{}') as Record<
          string,
          unknown
        >;
        if (variables.tweetId === owner) {
          route = api;
        }
      } catch {
        return reject(400);
      }
    }
    if (!route) {
      return reject(404);
    }
    if (method === 'OPTIONS') {
      return response
        .writeHead(204, {
          'Access-Control-Allow-Origin': 'https://x.com',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'range,content-type',
          'Access-Control-Allow-Methods': 'GET,HEAD',
        })
        .end();
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return reject(405);
    }
    const range = request.headers.range;
    const match = typeof range === 'string' ? /^bytes=(\d+)-(\d*)$/u.exec(range) : null;
    if ((range && !match) || (match && route.kind !== 'original')) {
      return reject(416);
    }
    const start = match ? Number(match[1]) : 0;
    const last = route.bytes.length - 1;
    const end = match ? Math.min(last, match[2] ? Number(match[2]) : start + 262_143) : last;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
      return reject(416);
    }
    const length = end - start + 1;
    const body = method === 'HEAD' ? Buffer.alloc(0) : route.bytes.subarray(start, end + 1);
    reservedBytes += body.length;
    if (reservedBytes > transferBudget) {
      overflow = true;
      return reject(429);
    }
    const status = match ? 206 : 200;
    const ordinal = items.findIndex((item) => item.path === url.pathname);
    const framing =
      route.kind === 'original' && method === 'GET' && !match
        ? ordinal === 0
          ? 'chunked'
          : ordinal === 1
            ? 'gzip'
            : 'fixed'
        : 'fixed';
    const wire = framing === 'gzip' ? gzipSync(body, { level: 1 }) : body;
    const event: Event = {
      kind: route.kind,
      host,
      path: url.pathname,
      method,
      status,
      result: 'started',
      bytes: body.length,
      sha256: body.length ? sha(body) : null,
      framing,
      wireBytes: wire.length,
    };
    events.push(event);
    active.add(response);
    response.once('finish', () => {
      event.result = 'served';
    });
    response.once('close', () => {
      if (!response.writableFinished) {
        event.result = 'aborted';
      }
      active.delete(response);
    });
    response.writeHead(status, {
      'Content-Type': route.contentType,
      'Accept-Ranges': 'bytes',
      ...(framing === 'chunked'
        ? { 'Transfer-Encoding': 'chunked' }
        : { 'Content-Length': String(method === 'HEAD' ? length : wire.length) }),
      ...(framing === 'gzip' ? { 'Content-Encoding': 'gzip' } : {}),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': 'https://x.com',
      'Access-Control-Allow-Credentials': 'true',
      ...(match
        ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + route.bytes.length }
        : {}),
      ...(route.kind === 'document'
        ? { 'Set-Cookie': 'ct0=source-known-fixture-token; Path=/; Secure' }
        : {}),
    });
    response.end(wire);
  }
  const certificate = await generateFixtureCertificate(
    join(root, 'validation/windows/userscript-fixture-certificate.ps1'),
    undefined,
    true,
    true
  );
  const server = createServer(
    { key: certificate.keyPem, cert: certificate.certPem, maxHeaderSize: 4096 },
    serve
  );
  const lifecycle = await startHttpsLoopback(
    server,
    'firefox-native-zip-loopback-unavailable',
    true
  );
  return {
    items,
    port: lifecycle.port,
    spkiSha256: certificate.spkiSha256,
    mark: () => events.length,
    since: (mark: number) => events.slice(mark),
    snapshot: () => ({
      requests,
      reservedBytes,
      overflow,
      activeCount: active.size,
      events: events.map((event) => ({ ...event })),
      serverError: lifecycle.serverError(),
      transport: lifecycle.transportSnapshot(),
    }),
    close: () =>
      lifecycle.close(() => {
        for (const response of active) {
          response.destroy();
        }
      }),
  };
}
