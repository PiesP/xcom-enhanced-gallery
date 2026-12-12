// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

export const ARCHIVE_RECONCILING = 'A native download for this archive is still being reconciled';

export type ArchiveTerminal = 'complete' | 'cancelled' | 'interrupted' | 'never-started';

/** A UI deadline elapsed while the native download still owns its URL. */
export class ArchiveConfirmationPending extends Error {
  readonly terminal: Promise<ArchiveTerminal>;

  constructor(terminal: Promise<ArchiveTerminal>) {
    super('Browser archive download state is unknown');
    this.terminal = terminal;
  }
}
