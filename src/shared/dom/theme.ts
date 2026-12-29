// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 PiesP

/** New scopes set their own initial theme. Refresh mounted scopes only on theme changes. */
export function syncThemeAttributes(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') {
    return;
  }
  for (const scope of document.querySelectorAll('.xeg-theme-scope')) {
    if (scope instanceof HTMLElement) {
      scope.dataset.theme = theme;
    }
  }
}
