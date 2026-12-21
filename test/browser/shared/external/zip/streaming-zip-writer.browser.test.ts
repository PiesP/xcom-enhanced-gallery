// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import { BorrowedZipBlob, StreamingZipWriter } from '@shared/external/zip/streaming-zip-writer';
import { expect, it, vi } from 'vite-plus/test';

it('recovers an idle third reader without losing earlier members or publishing duplicates', async () => {
  const writer = new StreamingZipWriter();
  const control = new StreamingZipWriter();
  const bytes = new Uint8Array(1024 * 1024 + 19);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = i % 251;
  }
  for (const name of ['first', 'second', 'third']) {
    const body = BorrowedZipBlob.from(new Blob([bytes]));
    if (!body) {
      throw new Error('Expected a native Blob');
    }
    await control.addFile(name, bytes);
    if (name !== 'third') {
      await writer.reserveEntry(name, bytes.length).commit(body);
      continue;
    }
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ type: 'bytes', cancel });
    const open = vi
      .spyOn(BorrowedZipBlob.prototype, 'openByteReader')
      .mockResolvedValueOnce(stream.getReader({ mode: 'byob' }));
    try {
      await writer.reserveEntry(name, bytes.length).commit(body);
      expect(cancel).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
    } finally {
      open.mockRestore();
    }
  }
  const digest = async (zip: StreamingZipWriter) =>
    crypto.subtle.digest('SHA-256', await new Blob(zip.finalize()).arrayBuffer());
  expect(new Uint8Array(await digest(writer))).toEqual(new Uint8Array(await digest(control)));
}, 15000);
