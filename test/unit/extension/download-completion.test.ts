import { DOWNLOAD_TIMEOUT_MS } from '@constants/performance';
import { waitForDownloadComplete } from '@extension/download-completion';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

function createDownloads() {
  let listener: ((delta: { id: number; state?: string; error?: string }) => void) | null = null;
  return {
    onChanged: {
      addListener: vi.fn((next) => {
        listener = next;
      }),
      removeListener: vi.fn((next) => {
        if (listener === next) {
          listener = null;
        }
      }),
    },
    search: vi.fn(async (): Promise<Array<{ id: number; state: string; url?: string }>> => [
      { id: 7, state: 'in_progress' },
    ]),
    emit(delta: { id: number; state?: string; error?: string }): void {
      listener?.(delta);
    },
  };
}

describe('waitForDownloadComplete', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves from the current state when the completion event was missed', async () => {
    const downloads = createDownloads();
    downloads.search.mockResolvedValueOnce([{ id: 7, state: 'complete' }]);

    await expect(waitForDownloadComplete(downloads, 7)).resolves.toBeUndefined();
    expect(downloads.onChanged.removeListener).toHaveBeenCalledTimes(1);
  });

  it('continues waiting when the lookup reports an in-progress download', async () => {
    const downloads = createDownloads();
    const pending = waitForDownloadComplete(downloads, 7);

    downloads.emit({ id: 99, state: 'complete' });
    downloads.emit({ id: 7, state: 'complete' });

    await expect(pending).resolves.toBeUndefined();
  });

  it('confirms the owned native item when terminal notifications arrive out of order', async () => {
    const downloads = createDownloads();
    const url = 'blob:moz-extension://test/owned';
    downloads.search.mockResolvedValue([{ id: 7, url, state: 'in_progress' }]);
    const completed = vi.fn();
    const pending = waitForDownloadComplete(downloads, 7, url).then(completed);
    downloads.emit({ id: 7, error: 'NETWORK_FAILED' });
    expect(downloads.search).toHaveBeenCalledTimes(1);

    downloads.search.mockResolvedValueOnce([
      { id: 7, url: 'blob:moz-extension://test/previous', state: 'complete' },
    ]);
    downloads.emit({ id: 7, state: 'complete' });
    await Promise.resolve();
    expect(downloads.onChanged.removeListener).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();

    downloads.search.mockResolvedValueOnce([{ id: 7, url, state: 'complete' }]);
    downloads.emit({ id: 7, state: 'complete' });
    await pending;
    expect(completed).toHaveBeenCalledOnce();
    expect(downloads.onChanged.removeListener).toHaveBeenCalledOnce();
  });

  it('rejects when the download is interrupted', async () => {
    const downloads = createDownloads();
    const pending = waitForDownloadComplete(downloads, 7);
    downloads.emit({ id: 7, state: 'interrupted', error: 'NETWORK_FAILED' });

    await expect(pending).rejects.toThrow('NETWORK_FAILED');
  });

  it('rejects and cleans up when downloads.search fails', async () => {
    const downloads = createDownloads();
    const rejection = Promise.reject(new Error('search unavailable'));
    void rejection.catch(() => undefined);
    downloads.search.mockReturnValueOnce(rejection);

    const outcome = waitForDownloadComplete(downloads, 7).then(
      () => 'resolved',
      (error: unknown) => (error instanceof Error ? error.message : String(error))
    );

    await expect(
      Promise.race([
        outcome,
        new Promise<string>((resolve) => setTimeout(() => resolve('still-pending'), 0)),
      ])
    ).resolves.toBe('Failed to inspect download 7: search unavailable');
    expect(downloads.onChanged.removeListener).toHaveBeenCalledOnce();
  });

  it('marks timeout failures for the owning layer to cancel', async () => {
    vi.useFakeTimers();
    const downloads = createDownloads();
    const pending = waitForDownloadComplete(downloads, 7);
    const rejection = expect(pending).rejects.toMatchObject({
      name: 'DownloadTimeoutError',
      message: 'Download timed out after 5 minutes (id: 7)',
    });

    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);

    await rejection;
    expect(downloads.onChanged.removeListener).toHaveBeenCalledOnce();
  });
});
