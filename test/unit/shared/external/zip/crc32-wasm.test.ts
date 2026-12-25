// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { verifyStoredZip } from '../../../../../validation/windows/download-memory.ts';

const binary = readFileSync('src/shared/external/zip/crc32.wasm');
const stripe = 1024 * 1024;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(['native', 'blocked', 'trap'] as const)(
  'checks staged CRC and JS fallback (%s)',
  async (mode) => {
    vi.stubGlobal('__CRC32_WASM__', binary.toString('base64'));
    const { Module, Instance } = WebAssembly;
    const compile = vi.fn();
    const calls = vi.fn();
    let scratch: Uint8Array | undefined;
    vi.stubGlobal('WebAssembly', {
      Module: class extends Module {
        constructor(bytes: BufferSource) {
          compile();
          if (mode === 'blocked') {
            throw new Error('disabled');
          }
          super(bytes);
        }
      },
      Instance: class {
        readonly exports;
        constructor(module: WebAssembly.Module) {
          const api = new Instance(module).exports;
          scratch = new Uint8Array(
            (api.memory as WebAssembly.Memory).buffer,
            (api.scratch_ptr as () => number)(),
            stripe
          );
          this.exports = {
            ...api,
            crc_update: (crc: number, len: number) => {
              calls();
              if (mode === 'trap' && calls.mock.calls.length === 2) {
                throw new Error('trap');
              }
              return (api.crc_update as (crc: number, len: number) => number)(crc, len);
            },
          };
        }
      },
    });
    const { StreamingZipWriter } = await import('@shared/external/zip/streaming-zip-writer');
    const writer = new StreamingZipWriter();
    const bytes = new Uint8Array(3 * stripe + 31);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (i * 137) % 251;
    }
    const small = bytes.subarray(1, 73);
    await writer.addFile('small', small);
    expect(compile).not.toHaveBeenCalled();
    const medium = bytes.subarray(3, 3 + 64 * 1024 + 13);
    await writer.addFile('medium', medium);
    expect(compile).toHaveBeenCalledOnce();
    if (mode !== 'blocked') {
      expect(scratch?.every((byte) => byte === 0)).toBe(true);
    }
    const body = bytes.subarray(7);
    await writer.addFile('large', body);
    expect(compile).toHaveBeenCalledOnce();
    expect(calls).toHaveBeenCalledTimes(mode === 'blocked' ? 0 : mode === 'trap' ? 2 : 4);
    if (mode !== 'blocked') {
      expect(scratch?.every((byte) => byte === 0)).toBe(true);
    }
    verifyStoredZip(Buffer.from(await new Blob(writer.finalize()).arrayBuffer()), [
      { filename: 'small', bytes: Buffer.from(small) },
      { filename: 'medium', bytes: Buffer.from(medium) },
      { filename: 'large', bytes: Buffer.from(body) },
    ]);
  }
);

it('uses a fixed private memory with no imports', () => {
  const module = new WebAssembly.Module(binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { memory } = new WebAssembly.Instance(module).exports;
  expect(memory).toBeInstanceOf(WebAssembly.Memory);
  expect((memory as WebAssembly.Memory).buffer.byteLength).toBe(18 * 65536);
  expect(() => (memory as WebAssembly.Memory).grow(1)).toThrow(RangeError);
});
