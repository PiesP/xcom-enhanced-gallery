// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { MV3HttpRequestAdapter } from '@platform/mv3-http-request-adapters';
import type { HttpRequestResponse } from '@platform/types';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

const ALLOWED_URL = 'https://pbs.twimg.com/media/example.jpg';

function successfulResponse(body = 'ok'): Response {
  return new Response(body, {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/plain' },
  });
}

function stalledResponse(status: number, signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener(
        'abort',
        () => {
          controller.error(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    },
  });
  return new Response(body, { status, headers: { 'retry-after': '6' } });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MV3HttpRequestAdapter', () => {
  it('exposes only bounded HEAD MIME and source URL while keeping GET metadata private', async () => {
    const source = 'https://pbs.twimg.com/media/HWXMF0bbcAEnfk6?format=jpg&name=orig';
    const fetchSpy = vi.fn((_url: string, init: RequestInit) => {
      const reply = new Response(init.method === 'HEAD' ? null : 'body', {
        status: 200,
        headers: {
          'content-type': 'image/jpeg; charset=binary',
          authorization: 'private-value',
          'set-cookie': 'private-cookie',
        },
      });
      Object.defineProperty(reply, 'url', { value: source });
      return Promise.resolve(reply);
    });
    vi.stubGlobal('fetch', fetchSpy);
    const adapter = new MV3HttpRequestAdapter();
    const head = await new Promise<HttpRequestResponse>((resolve) => {
      adapter.request({
        method: 'HEAD',
        url: source,
        maxResponseBytes: 64 * 1024 * 1024,
        onload: resolve,
      });
    });
    expect(head).toMatchObject({ finalUrl: source, responseHeaders: 'Content-Type: image/jpeg' });
    expect(JSON.stringify(head)).not.toContain('private-value');
    expect(JSON.stringify(head)).not.toContain('private-cookie');
    const get = await new Promise<HttpRequestResponse>((resolve) => {
      adapter.request({ method: 'GET', url: source, onload: resolve });
    });
    expect(get).toMatchObject({ finalUrl: '', responseHeaders: '' });
  });

  it('rejects oversized or malformed HEAD Content-Type', async () => {
    for (const mime of [`image/jpeg; ${'x'.repeat(300)}`, 'image/invalid value']) {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response(null, { headers: { 'content-type': mime } }))
      );
      const result = await new Promise<HttpRequestResponse>((resolve) => {
        new MV3HttpRequestAdapter().request({ method: 'HEAD', url: ALLOWED_URL, onload: resolve });
      });
      expect(result.responseHeaders).toBe('');
    }
  });

  it('rejects redirects through fetch policy while preserving caller headers and browser credential defaults', async () => {
    const fetchSpy = vi.fn((_url: string, init: RequestInit) => {
      expect(init.redirect).toBe('error');
      expect(init.referrerPolicy).toBe('origin');
      expect(init.headers).toEqual({ 'x-fixture-marker': 'harmless' });
      expect(init.credentials).toBeUndefined();
      return Promise.reject(new TypeError('Redirect rejected'));
    });
    vi.stubGlobal('fetch', fetchSpy);
    const onload = vi.fn();
    const response = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        headers: { 'x-fixture-marker': 'harmless' },
        onload,
        onerror: resolve,
      });
    });
    expect(response.errorCategory).toBe('network');
    expect(onload).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    ['below', '1', 2, undefined, true],
    ['at', '12', 2, '1', true],
    ['above', '123', 2, '1', false],
    ['multibyte at', '"é"', 4, undefined, true],
    ['multibyte above', '"é"', 3, undefined, false],
  ] as const)(
    'admits JSON %s the byte limit before parsing',
    async (_label, text, limit, declared, accepted) => {
      const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          const bytes = new TextEncoder().encode(text);
          controller.enqueue(bytes.slice(0, 1));
          controller.enqueue(bytes.slice(1));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(body, {
            status: 200,
            headers: declared === undefined ? {} : { 'content-length': declared },
          })
        )
      );
      const parse = vi.spyOn(JSON, 'parse');
      const response = await new Promise<HttpRequestResponse>((resolve) => {
        new MV3HttpRequestAdapter().request({
          url: ALLOWED_URL,
          responseType: 'json',
          maxResponseBytes: limit,
          onload: resolve,
          onerror: resolve,
        });
      });
      if (accepted) {
        expect(response.response).toEqual(JSON.parse(text));
        expect(response.readable).toBe(true);
      } else {
        expect(parse).not.toHaveBeenCalled();
        expect(response.errorCategory).toBe('resource_limit');
        expect(response.readable).toBe(false);
      }
    }
  );

  it.each(['<html>consent</html>', '{"data":', '"login"', '[]'])(
    'preserves the actual JSON-read boundary for a malformed or non-provider 200 body: %s',
    async (text) => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response(text, { status: 200 }));
      vi.stubGlobal('fetch', fetchSpy);
      const response = await new Promise<HttpRequestResponse>((resolve) => {
        new MV3HttpRequestAdapter().request({
          url: 'https://x.com/i/api/graphql/fixture/TweetResultByRestId',
          responseType: 'json',
          maxResponseBytes: 128,
          onload: resolve,
          onerror: resolve,
        });
      });
      expect(response.status).toBe(200);
      if (text === '"login"' || text === '[]') {
        expect(response.response).toEqual(JSON.parse(text));
        expect(response.readable).toBe(true);
      } else {
        expect(response.readable).toBe(false);
        expect(response.errorCategory).toBe('unreadable');
      }
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    }
  );

  it.each([403, 429])(
    'keeps known HTTP %i metadata when body reading times out',
    async (status) => {
      vi.useFakeTimers();
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) =>
          Promise.resolve(stalledResponse(status, init?.signal))
        )
      );
      const onload = vi.fn();
      const onerror = vi.fn();
      const onabort = vi.fn();
      const pending = new Promise<HttpRequestResponse>((resolve) => {
        new MV3HttpRequestAdapter().request({
          url: ALLOWED_URL,
          responseType: 'text',
          timeout: 25,
          onload,
          onerror,
          onabort,
          ontimeout: resolve,
        });
      });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(25);
      await expect(pending).resolves.toMatchObject({
        status,
        retryAfterMs: 6_000,
        readable: false,
        errorCategory: 'timeout',
      });
      expect(onload).not.toHaveBeenCalled();
      expect(onerror).not.toHaveBeenCalled();
      expect(onabort).not.toHaveBeenCalled();
    }
  );

  it.each(['text', 'json'] as const)(
    'keeps caller abort as cancellation after headers for %s',
    async (responseType) => {
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) =>
          Promise.resolve(stalledResponse(429, init?.signal))
        )
      );
      const onload = vi.fn();
      const onerror = vi.fn();
      const ontimeout = vi.fn();
      let control: ReturnType<MV3HttpRequestAdapter['request']> | undefined;
      const pending = new Promise<HttpRequestResponse>((resolve) => {
        control = new MV3HttpRequestAdapter().request({
          url: ALLOWED_URL,
          responseType,
          ...(responseType === 'json' ? { parsedJsonOnly: true } : {}),
          onload,
          onerror,
          ontimeout,
          onabort: resolve,
        });
      });
      await Promise.resolve();
      control?.abort();
      await expect(pending).resolves.toMatchObject({
        status: 429,
        retryAfterMs: 6_000,
        readable: false,
        errorCategory: 'abort',
      });
      expect(onload).not.toHaveBeenCalled();
      expect(onerror).not.toHaveBeenCalled();
      expect(ontimeout).not.toHaveBeenCalled();
    }
  );

  it('retains the byte limit and retry metadata when the JSON snapshot is omitted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{"x":1}', {
            status: 429,
            headers: { 'content-length': '1', 'retry-after': '6' },
          })
      )
    );
    const response = await new Promise<HttpRequestResponse>((resolve, reject) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'json',
        parsedJsonOnly: true,
        maxResponseBytes: 6,
        onload: reject,
        onerror: resolve,
      });
    });
    expect(response).toMatchObject({
      status: 429,
      readable: false,
      retryAfterMs: 6_000,
      errorCategory: 'resource_limit',
      responseText: '',
    });
  });

  it('keeps status and Retry-After when JSON cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{invalid', {
          status: 429,
          headers: { 'retry-after': '6', authorization: 'secret' },
        })
      )
    );
    const response = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'json',
        onerror: resolve,
      });
    });
    expect(response).toMatchObject({
      status: 429,
      readable: false,
      retryAfterMs: 6_000,
      errorCategory: 'unreadable',
      responseHeaders: '',
    });
  });

  it('rejects an unknown-length streamed response before it exceeds the byte limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      )
    );
    const onload = vi.fn();

    const error = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'arraybuffer',
        maxResponseBytes: 3,
        onload,
        onerror: resolve,
      });
    });

    expect(error.statusText).toBe('RESOURCE_LIMIT');
    expect(onload).not.toHaveBeenCalled();
  });

  it('accepts an unknown-length streamed response within the byte limit', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
      )
    );

    const response = await new Promise<HttpRequestResponse<ArrayBuffer>>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'arraybuffer',
        maxResponseBytes: 4,
        onload: (value) => resolve(value as HttpRequestResponse<ArrayBuffer>),
      });
    });

    expect(new Uint8Array(response.response)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('builds a bounded Blob from streamed chunks in their original order', async () => {
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4, 5]));
        controller.close();
      },
    });
    const fetchResponse = new Response(stream, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fetchResponse));

    const blobParts: number[][] = [];
    const NativeBlob = Blob;
    vi.stubGlobal(
      'Blob',
      class extends NativeBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          blobParts.push(
            (parts ?? []).map((part) => (part instanceof Uint8Array ? part.byteLength : -1))
          );
        }
      }
    );

    const response = await new Promise<HttpRequestResponse<Blob>>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'blob',
        maxResponseBytes: 5,
        onload: (value) => resolve(value as HttpRequestResponse<Blob>),
      });
    });

    expect(blobParts).toEqual([[2, 3]]);
    expect(response.response.type).toBe('image/jpeg');
    expect(new Uint8Array(await response.response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4, 5])
    );
  });

  it('rejects an understated streamed Blob once its actual bytes exceed the limit', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
      },
      cancel,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'content-length': '2', 'content-type': 'image/jpeg' },
        })
      )
    );
    const onload = vi.fn();

    const error = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'blob',
        maxResponseBytes: 3,
        onload,
        onerror: resolve,
      });
    });

    expect(error.statusText).toBe('RESOURCE_LIMIT');
    expect(onload).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('returns an empty Blob for a bounded response without a body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        })
      )
    );

    const response = await new Promise<HttpRequestResponse<Blob>>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'blob',
        maxResponseBytes: 0,
        onload: (value) => resolve(value as HttpRequestResponse<Blob>),
      });
    });

    expect(response.response.size).toBe(0);
    expect(response.response.type).toBe('image/jpeg');
  });

  it('rejects an oversized Content-Length before consuming the response body', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(body, {
          status: 200,
          headers: { 'content-length': '5' },
        })
      )
    );
    const onload = vi.fn();

    const error = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'blob',
        maxResponseBytes: 4,
        onload,
        onerror: resolve,
      });
    });

    expect(error.statusText).toBe('RESOURCE_LIMIT');
    expect(onload).not.toHaveBeenCalled();
    expect(body.locked).toBe(false);
  });

  it('rejects a body that exceeds the limit when Content-Length understates it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-length': '2' },
        })
      )
    );

    const error = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'arraybuffer',
        maxResponseBytes: 3,
        onerror: resolve,
      });
    });

    expect(error.statusText).toBe('RESOURCE_LIMIT');
  });

  it('rejects disallowed URLs before fetch', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const onerror = vi.fn();

    const control = new MV3HttpRequestAdapter().request({
      url: 'https://example.com/private',
      onerror,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onerror).toHaveBeenCalledWith(
      expect.objectContaining({ status: 0, statusText: 'NETWORK_ERROR' })
    );
    expect(() => control.abort()).not.toThrow();
  });

  it('does not attach a body when the omitted method defaults to GET', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(successfulResponse());
    vi.stubGlobal('fetch', fetchSpy);

    const response = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        data: 'must-not-be-sent',
        onload: resolve,
      });
    });

    expect(fetchSpy).toHaveBeenCalledWith(ALLOWED_URL, expect.objectContaining({ method: 'GET' }));
    const fetchInit = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect(fetchInit.body).toBeUndefined();
    expect(response).toMatchObject({ status: 200, response: 'ok', responseText: 'ok' });
  });

  it('preserves FormData bodies instead of JSON-stringifying them', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(successfulResponse());
    vi.stubGlobal('fetch', fetchSpy);
    const form = new FormData();
    form.append('media', new Blob(['data']), 'media.jpg');

    await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        method: 'POST',
        url: ALLOWED_URL,
        data: form,
        onload: resolve,
      });
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      ALLOWED_URL,
      expect.objectContaining({ method: 'POST', body: form })
    );
  });

  it.each([
    ['{"id":19}', { id: 19 }, '{"id":19}'],
    ['"title"', 'title', 'title'],
    ['null', null, 'null'],
    ['\uFEFF"한글"', '한글', '한글'],
  ] as const)(
    'preserves the raw JSON snapshot and supports parsed-only requests for %s',
    async (json, parsed, snapshot) => {
      const padded = new TextEncoder().encode('!' + json + '!');
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(padded.subarray(1, -1));
                  controller.close();
                },
              })
            )
        )
      );
      const serialize = vi.spyOn(JSON, 'stringify');
      for (const parsedJsonOnly of [undefined, false, true]) {
        const result = await new Promise<HttpRequestResponse>((resolve, reject) => {
          new MV3HttpRequestAdapter().request({
            url: ALLOWED_URL,
            responseType: 'json',
            maxResponseBytes: padded.length - 2,
            ...(parsedJsonOnly === undefined ? {} : { parsedJsonOnly }),
            onload: resolve,
            onerror: reject,
          });
        });
        if (parsed !== null && typeof parsed === 'object') {
          const snapshots = serialize.mock.calls.filter(([value]) => value === result.response);
          expect(snapshots).toHaveLength(parsedJsonOnly ? 0 : 1);
        }
        expect(result.response).toEqual(parsed);
        expect(result.responseText).toBe(parsedJsonOnly ? '' : snapshot);
        expect(result.readable).toBe(true);
      }
    }
  );

  it.each(['', '{"ok":true}!', '{"incomplete"'])(
    'rejects malformed bounded JSON %j',
    async (body) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Response(body))
      );
      const result = await new Promise<HttpRequestResponse>((resolve, reject) => {
        new MV3HttpRequestAdapter().request({
          url: ALLOWED_URL,
          responseType: 'json',
          parsedJsonOnly: true,
          maxResponseBytes: 64,
          onload: reject,
          onerror: resolve,
        });
      });
      expect(result.errorCategory).toBe('unreadable');
    }
  );

  it('decodes JSON containing a multibyte character across chunk boundaries', async () => {
    const bytes = new TextEncoder().encode('"한"');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(bytes.subarray(0, 2));
                controller.enqueue(bytes.subarray(2));
                controller.close();
              },
            })
          )
      )
    );
    const result = await new Promise<HttpRequestResponse>((resolve, reject) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'json',
        parsedJsonOnly: true,
        maxResponseBytes: bytes.length,
        onload: resolve,
        onerror: reject,
      });
    });
    expect(result.response).toBe('한');
    expect(result.responseText).toBe('');
  });

  it('returns a stream without buffering it as text', async () => {
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>();
    const text = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        body: stream,
        headers: new Headers(),
        status: 200,
        statusText: 'OK',
        url: ALLOWED_URL,
        text,
      } satisfies Partial<Response>)
    );

    const response = await new Promise<HttpRequestResponse>((resolve) => {
      new MV3HttpRequestAdapter().request({
        url: ALLOWED_URL,
        responseType: 'stream',
        onload: resolve,
      });
    });

    expect(response.response).toBe(stream);
    expect(response.responseText).toBe('');
    expect(text).not.toHaveBeenCalled();
  });

  it('distinguishes a caller abort from a timeout', async () => {
    const fetchSpy = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const onabort = vi.fn();
    const ontimeout = vi.fn();

    const control = new MV3HttpRequestAdapter().request({
      url: ALLOWED_URL,
      onabort,
      ontimeout,
    });
    control.abort();
    await vi.waitFor(() => expect(onabort).toHaveBeenCalledOnce());

    expect(ontimeout).not.toHaveBeenCalled();
  });

  it('reports an elapsed deadline through ontimeout only', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true }
            );
          })
      )
    );
    const onabort = vi.fn();
    const ontimeout = vi.fn();

    new MV3HttpRequestAdapter().request({
      url: ALLOWED_URL,
      timeout: 25,
      onabort,
      ontimeout,
    });
    await vi.advanceTimersByTimeAsync(25);

    expect(ontimeout).toHaveBeenCalledOnce();
    expect(onabort).not.toHaveBeenCalled();
  });
});
