import { describe, expect, it } from 'vite-plus/test';

import { isValidIncomingMessage } from '../../../src/extension/message-validation';

describe('extension message validation', () => {
  it('bounds the archive capability challenge', () => {
    const probe = (requestId: unknown) =>
      isValidIncomingMessage({
        type: 'DOWNLOAD_ARCHIVE_CAPABILITY_REQUEST',
        payload: { requestId },
      });
    expect(probe('request')).toBe(true);
    for (const invalid of ['', 'x'.repeat(129), undefined, 17, 'a\nb']) {
      expect(probe(invalid)).toBe(false);
    }
  });

  it('admits bounded Firefox ZIP Blobs with safe names and validates scoped status', () => {
    const zip = new Blob(['zip'], { type: 'application/zip' });
    const request = (blob: unknown, filename = 'example.zip') =>
      isValidIncomingMessage({
        type: 'DOWNLOAD_FIREFOX_ZIP_REQUEST',
        payload: { blob, filename, requestId: 'zip-1' },
      });
    expect(request(zip)).toBe(true);
    expect(request('blob:https://x.com/fixture')).toBe(false);
    expect(request(new Blob([], { type: 'application/zip' }))).toBe(false);
    expect(request(new Blob(['zip']))).toBe(false);
    expect(request(zip, '../unsafe.zip')).toBe(false);
    expect(request(zip, 'unsafe.txt')).toBe(false);
    class OversizedZip extends Blob {
      override get size(): number {
        return 512 * 1024 * 1024 + 1;
      }
    }
    expect(request(new OversizedZip(['zip'], { type: 'application/zip' }))).toBe(false);
    const status = (cancelRequested: unknown) =>
      isValidIncomingMessage({
        type: 'DOWNLOAD_FIREFOX_ZIP_STATUS_REQUEST',
        payload: { requestId: 'zip-1', cancelRequested },
      });
    expect(status(true)).toBe(true);
    expect(status('true')).toBe(false);
  });

  it('validates direct request, status and cancellation URLs', () => {
    const url = 'https://pbs.twimg.com/media/example.jpg';
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: { url, filename: 'example.jpg', requestId: 'direct-1', mode: 'direct' },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_DIRECT_STATUS_REQUEST',
        payload: { requestId: 'direct-1', url, cancelRequested: true },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_CANCEL_REQUEST',
        payload: { requestId: 'direct-1', url },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_DIRECT_STATUS_REQUEST',
        payload: { requestId: 'direct-1', url: 'https://attacker.example/file' },
      })
    ).toBe(false);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_CANCEL_REQUEST',
        payload: { requestId: 'direct-1', url: 'https://attacker.example/file' },
      })
    ).toBe(false);
  });

  it('accepts a whitelisted URL download message', () => {
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: {
          url: 'https://pbs.twimg.com/media/example.jpg?format=jpg&name=orig',
          filename: 'example.jpg',
        },
      })
    ).toBe(true);
  });

  it('rejects a download message with an unsafe filename', () => {
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_REQUEST',
        payload: {
          url: 'https://pbs.twimg.com/media/example.jpg',
          filename: '../outside.txt',
        },
      })
    ).toBe(false);
  });

  it.each(['DOWNLOAD_ARCHIVE_REQUEST', 'DOWNLOAD_ARCHIVE_STATUS_REQUEST'])(
    'requires an explicit archive identity for %s',
    (type) => {
      const payload = {
        objectUrl: 'blob:https://x.com/archive',
        filename: 'archive.zip',
        archive: true,
        requestId: 'archive-id',
      };
      expect(isValidIncomingMessage({ type, payload })).toBe(true);
      for (const invalid of [
        { archive: undefined },
        { archive: false },
        { requestId: undefined },
        { requestId: '' },
        { objectUrl: payload.objectUrl + '#xeg-archive-native' },
      ]) {
        expect(isValidIncomingMessage({ type, payload: { ...payload, ...invalid } })).toBe(false);
      }
    }
  );

  it('accepts marked messages from existing archive tabs during an update', () => {
    const payload = { archive: true, requestId: 'old', objectUrl: 'blob:https://x.com/old' };
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_BLOB_URL_REQUEST',
        payload: { ...payload, filename: 'old.zip' },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
        payload: { ...payload, cancelRequested: true },
      })
    ).toBe(true);
  });

  it('reserves native archive dispatch fragments on the legacy and archive routes', () => {
    for (const extra of [{}, { archive: true, requestId: 'id' }]) {
      expect(
        isValidIncomingMessage({
          type: 'DOWNLOAD_BLOB_URL_REQUEST',
          payload: {
            objectUrl: 'blob:https://x.com/file#xeg-archive-dispatch',
            filename: 'peer.zip',
            ...extra,
          },
        })
      ).toBe(false);
    }
  });

  it('accepts only page-owned blob URLs for blob downloads', () => {
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_BLOB_URL_REQUEST',
        payload: {
          objectUrl: 'blob:https://x.com/6f8f8f2f-5f7f-4b9e-9f9a-1f2d9d8c5f3a',
          filename: 'example.jpg',
        },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_BLOB_URL_REQUEST',
        payload: {
          objectUrl: 'https://attacker.example/download',
          filename: 'example.jpg',
        },
      })
    ).toBe(false);
  });

  it('rejects notification payloads with untrusted image URLs', () => {
    expect(
      isValidIncomingMessage({
        type: 'SHOW_NOTIFICATION',
        payload: {
          id: 'notification-1',
          title: 'Title',
          message: 'Message',
          imageUrl: 'https://attacker.example/icon.png',
        },
      })
    ).toBe(false);
  });

  it('accepts cancellation messages with a bounded request id', () => {
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_CANCEL_REQUEST',
        payload: { requestId: 'download-request-1' },
      })
    ).toBe(true);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_CANCEL_REQUEST',
        payload: { requestId: '' },
      })
    ).toBe(false);
  });

  it('allows blob status queries only for bounded IDs and page-owned URLs', () => {
    const query = (requestId: string, objectUrl: string) => ({
      type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
      payload: { requestId, objectUrl },
    });
    expect(isValidIncomingMessage(query('request-1', 'blob:https://x.com/resource'))).toBe(true);
    expect(isValidIncomingMessage(query('', 'blob:https://x.com/resource'))).toBe(false);
    expect(
      isValidIncomingMessage(query('request-1', 'blob:https://attacker.example/resource'))
    ).toBe(false);
    expect(isValidIncomingMessage(query('request-1', 'https://x.com/resource'))).toBe(false);
    expect(
      isValidIncomingMessage({
        type: 'DOWNLOAD_BLOB_STATUS_REQUEST',
        payload: {
          requestId: 'request-1',
          objectUrl: 'blob:https://x.com/resource',
          cancelRequested: 'yes',
        },
      })
    ).toBe(false);
  });
});
