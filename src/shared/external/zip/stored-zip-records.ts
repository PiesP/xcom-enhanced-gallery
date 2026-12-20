// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

export const LOCAL_FILE_HEADER_BYTES = 30;
export const CENTRAL_DIRECTORY_ENTRY_BYTES = 46;
export const END_OF_CENTRAL_DIRECTORY_BYTES = 22;

const VERSION = 20;
const UTF8_FLAG = 0x0800;

interface StoredMember {
  readonly size: number;
  readonly crc32: number;
}

/** Encode a STORE header after the writer has checked the ZIP32 bounds. */
export function encodeStoredLocalHeader(
  filename: Uint8Array,
  { size, crc32 }: StoredMember
): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(LOCAL_FILE_HEADER_BYTES + filename.byteLength);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, VERSION, true);
  view.setUint16(6, UTF8_FLAG, true);
  // The zero-initialized fields encode STORE, no timestamp and no extra record.
  view.setUint32(14, crc32, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, filename.byteLength, true);
  header.set(filename, LOCAL_FILE_HEADER_BYTES);
  return header;
}

/** Write one complete record to the ordered directory and return the next byte offset. */
export function writeStoredCentralRecord(
  directory: Uint8Array<ArrayBuffer>,
  position: number,
  filename: Uint8Array,
  { size, crc32, offset }: StoredMember & { readonly offset: number }
): number {
  const recordBytes = CENTRAL_DIRECTORY_ENTRY_BYTES + filename.byteLength;
  if (
    !Number.isSafeInteger(position) ||
    position < 0 ||
    position + recordBytes > directory.length
  ) {
    throw new RangeError('ZIP central directory record exceeds its destination');
  }
  const view = new DataView(directory.buffer, directory.byteOffset + position, recordBytes);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, VERSION, true);
  view.setUint16(6, VERSION, true);
  view.setUint16(8, UTF8_FLAG, true);
  view.setUint16(10, 0, true); // STORE
  view.setUint32(12, 0, true); // No timestamp
  view.setUint32(16, crc32, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, filename.byteLength, true);
  view.setUint32(30, 0, true); // No extra record or comment
  view.setUint32(34, 0, true); // Single disk, no internal file attributes
  view.setUint32(38, 0, true); // No external file attributes
  view.setUint32(42, offset, true);
  directory.set(filename, position + CENTRAL_DIRECTORY_ENTRY_BYTES);
  return position + recordBytes;
}

export function encodeStoredDirectoryEnd(
  memberCount: number,
  directoryBytes: number,
  directoryOffset: number
): Uint8Array<ArrayBuffer> {
  const record = new Uint8Array(END_OF_CENTRAL_DIRECTORY_BYTES);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x06054b50, true);
  // The zero-initialized fields encode a single disk and no archive comment.
  view.setUint16(8, memberCount, true);
  view.setUint16(10, memberCount, true);
  view.setUint32(12, directoryBytes, true);
  view.setUint32(16, directoryOffset, true);
  return record;
}
