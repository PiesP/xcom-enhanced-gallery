// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

/** Developer-only comparison of X TweetResultByRestId and FxTwitter v2 media. */
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

class DiagnosticError extends Error {}

type Row = Record<string, unknown>;

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DiagnosticError('Missing or unavailable record');
  }
  return value as Row;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/u.test(value)) {
    throw new DiagnosticError('Expected a decimal string ID');
  }
  return value;
}

function integer(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new DiagnosticError('Invalid media number');
  }
  return value;
}

function cdnPath(value: unknown, host: string): string {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new DiagnosticError('Missing media URL');
  }
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.host !== host ||
    url.username ||
    url.password ||
    url.pathname === '/'
  ) {
    throw new DiagnosticError('Unexpected media origin');
  }
  return url.pathname;
}

function variants(value: unknown, fx: boolean) {
  if (!Array.isArray(value)) {
    throw new DiagnosticError('Missing video formats');
  }
  const files = value.map((entry: unknown) => {
    const item = record(entry);
    const type = fx ? item.container : item.content_type;
    const path = cdnPath(item.url, 'video.twimg.com');
    if (type === (fx ? 'mp4' : 'video/mp4') && path.endsWith('.mp4')) {
      return { path, bitrate: integer(item.bitrate, 0) };
    }
    if (type === (fx ? 'm3u8' : 'application/x-mpegURL') && path.endsWith('.m3u8')) {
      return { path, bitrate: null };
    }
    throw new DiagnosticError('Unsupported video format');
  });
  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw new DiagnosticError('Duplicate variant path');
  }
  const mp4 = files.filter((file) => file.bitrate !== null);
  if (!mp4.length) {
    throw new DiagnosticError('No direct MP4');
  }
  const best = mp4.reduce((a, b) => (Number(b.bitrate) > Number(a.bitrate) ? b : a));
  return { selected: best.path, formats: files.sort((a, b) => a.path.localeCompare(b.path)) };
}

function attachment(value: unknown, fx: boolean) {
  const item = record(value);
  const mediaId = id(fx ? item.id : item.id_str);
  const dimensions = fx ? item : record(item.original_info);
  const width = integer(dimensions.width, 1);
  const height = integer(dimensions.height, 1);
  const type = item.type;
  if (type !== 'photo' && type !== 'video') {
    throw new DiagnosticError('Unsupported attachment type');
  }
  const preview = cdnPath(
    fx ? (type === 'photo' ? item.url : item.thumbnail_url) : item.media_url_https,
    'pbs.twimg.com'
  );
  const base = { mediaId, type, width, height, preview };
  if (type === 'photo') {
    return { ...base, selected: preview, formats: [] };
  }
  const video = variants(fx ? item.formats : record(item.video_info).variants, fx);
  return {
    ...base,
    ...video,
    selected: fx ? cdnPath(item.url, 'video.twimg.com') : video.selected,
  };
}

function post(value: unknown, fx: boolean) {
  const row = record(value);
  const item = !fx && row.__typename === 'TweetWithVisibilityResults' ? record(row.tweet) : row;
  if (fx ? item.type !== 'status' : item.__typename !== undefined && item.__typename !== 'Tweet') {
    throw new DiagnosticError('Unavailable post');
  }
  const owner = id(fx ? item.id : item.rest_id);
  const legacy = fx ? null : record(item.legacy);
  if (legacy?.id_str !== undefined && legacy.id_str !== owner) {
    throw new DiagnosticError('Conflicting owner');
  }
  if (legacy?.is_quote_status === true && !item.quoted_status_result) {
    throw new DiagnosticError('Missing quote');
  }
  const collection = fx ? item.media : legacy?.extended_entities;
  const list = collection == null ? [] : record(collection)[fx ? 'all' : 'media'];
  if (!Array.isArray(list)) {
    throw new DiagnosticError('Invalid media list');
  }
  const media = list.map((entry: unknown) => attachment(entry, fx));
  if (new Set(media.map((entry) => entry.mediaId)).size !== media.length) {
    throw new DiagnosticError('Duplicate media ID');
  }
  const author = fx
    ? item.author
    : item.core == null
      ? null
      : record(record(record(item.core).user_results).result);
  if (author != null) {
    const user = record(author);
    if (
      user.protected === true ||
      (user.legacy != null && record(user.legacy).protected === true) ||
      (user.privacy != null && record(user.privacy).protected === true)
    ) {
      throw new DiagnosticError('Protected author');
    }
  }
  return { owner, media, quote: fx ? item.quote : item.quoted_status_result };
}

function snapshot(input: unknown, fx: boolean) {
  const response = record(input);
  if (fx ? response.code !== 200 : response.errors !== undefined) {
    throw new DiagnosticError('Provider error');
  }
  const root = post(fx ? response.status : record(record(response.data).tweetResult).result, fx);
  const quote = root.quote == null ? null : post(fx ? root.quote : record(root.quote).result, fx);
  if (quote && (quote.owner === root.owner || quote.quote != null)) {
    throw new DiagnosticError('Unsupported quote');
  }
  return [root, quote] as const;
}

function compareMedia(original: ReturnType<typeof snapshot>, fx: unknown) {
  const candidate = snapshot(fx, true);
  const differences: string[] = [];
  let photos = 0;
  let videos = 0;
  let mp4 = 0;
  let hls = 0;
  for (const [index, left] of original.entries()) {
    const right = candidate[index];
    const scope = index === 0 ? 'post' : 'quote';
    if (left?.owner !== right?.owner) {
      differences.push(scope + '.owner');
    }
    if (!left) {
      continue;
    }
    if (left.media.length !== right?.media.length) {
      differences.push(scope + '.count');
    }
    for (const [position, item] of left.media.entries()) {
      if (item.type === 'photo') {
        photos++;
      } else {
        videos++;
      }
      for (const file of item.formats) {
        if (file.bitrate === null) {
          hls++;
        } else {
          mp4++;
        }
      }
      const other = right?.media[position];
      if (!other) {
        continue;
      }
      for (const key of [
        'mediaId',
        'type',
        'width',
        'height',
        'preview',
        'selected',
        'formats',
      ] as const) {
        if (!isDeepStrictEqual(item[key], other[key])) {
          differences.push(scope + '[' + position + '].' + key);
        }
      }
    }
  }
  if (!photos && !videos && !differences.length) {
    throw new DiagnosticError('No comparable media');
  }
  return { match: !differences.length, photos, videos, mp4, hls, differences };
}

async function fetchPublic(postId: string): Promise<unknown> {
  const response = await fetch('https://api.fxtwitter.com/2/status/' + postId, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.body) {
    throw new DiagnosticError('FxTwitter HTTP ' + response.status);
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 4 * 1024 * 1024) {
      throw new DiagnosticError('FxTwitter response too large');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export async function diagnose(args: string[]) {
  const [mode, source, path] = args;
  if (args.length !== 3 || !source || !path || (mode !== '--offline' && mode !== '--public-id')) {
    throw new DiagnosticError('Usage: --offline FX.json X.json | --public-id ID X.json');
  }
  const x = snapshot(read(path), false);
  if (mode === '--offline') {
    return compareMedia(x, read(source));
  }
  const [root, quote] = x;
  if (root.owner !== id(source) || !(root.media.length || quote?.media.length)) {
    throw new DiagnosticError('Public ID must match an X post with media');
  }
  return compareMedia(x, await fetchPublic(source));
}

if (import.meta.main) {
  try {
    const result = await diagnose(process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = result.match ? 0 : 1;
  } catch (error) {
    // File errors and malformed JSON may include private input or local paths.
    console.error(
      error instanceof DiagnosticError
        ? error.message
        : 'Could not read input or fetch public metadata'
    );
    process.exitCode = 2;
  }
}
