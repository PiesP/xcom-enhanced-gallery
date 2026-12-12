import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { platform } from 'node:os';

/** Read from the same descriptor whose regular-file identity was validated. */
export function readRegularFile(path: string): Buffer {
  const posixSafety =
    platform() === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, constants.O_RDONLY | posixSafety);
  try {
    const opened = fstatSync(fd);
    const entry = lstatSync(path);
    if (
      !opened.isFile() ||
      !entry.isFile() ||
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino
    ) {
      throw new Error('Input is not a stable regular file.');
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
