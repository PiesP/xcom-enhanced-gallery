// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import {
  CENTRAL_DIRECTORY_ENTRY_BYTES,
  encodeStoredDirectoryEnd,
  encodeStoredLocalHeader,
  writeStoredCentralRecord,
} from '@shared/external/zip/stored-zip-records';
import { expect, it } from 'vite-plus/test';

const member = { size: 9, crc32: 0xcbf43926, offset: 0 };
const filename = new TextEncoder().encode('first.txt');

it('encodes the protected local-header and directory-end bytes', () => {
  expect(Buffer.from(encodeStoredLocalHeader(filename, member)).toString('hex')).toBe(
    '504b0304140000080000000000002639f4cb09000000090000000900000066697273742e747874'
  );
  expect(Buffer.from(encodeStoredDirectoryEnd(2, 111, 92)).toString('hex')).toBe(
    '504b050600000000020002006f0000005c0000000000'
  );
});

it('writes the complete central record inside an offset view without touching adjacent bytes', () => {
  const recordBytes = CENTRAL_DIRECTORY_ENTRY_BYTES + filename.byteLength;
  const backing = new Uint8Array(3 + recordBytes + 5).fill(0xff);
  const directory = backing.subarray(2, -4);

  expect(writeStoredCentralRecord(directory, 1, filename, member)).toBe(recordBytes + 1);
  expect(Buffer.from(directory.subarray(1, -1)).toString('hex')).toBe(
    '504b01021400140000080000000000002639f4cb090000000900000009000000000000000000000000000000000066697273742e747874'
  );
  expect(backing.subarray(0, 3)).toEqual(new Uint8Array(3).fill(0xff));
  expect(backing.subarray(-5)).toEqual(new Uint8Array(5).fill(0xff));
});

it('rejects an undersized directory view before any record bytes can escape it', () => {
  const recordBytes = CENTRAL_DIRECTORY_ENTRY_BYTES + filename.byteLength;
  const backing = new Uint8Array(recordBytes + 1).fill(0xff);
  const directory = backing.subarray(1, -1);
  expect(() => writeStoredCentralRecord(directory, 0, filename, member)).toThrow(RangeError);
  expect(backing).toEqual(new Uint8Array(recordBytes + 1).fill(0xff));
});
