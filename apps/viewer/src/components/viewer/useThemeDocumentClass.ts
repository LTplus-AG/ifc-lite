/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect } from 'react';
import { useViewerStore } from '@/store';
import { applyThemeToRoot, subscribeSystemTheme } from '@/lib/theme-preference';

/**
 * Keep the document root's theme (the `dark` class and `data-theme`) in step
 * with the store, and re-resolve a `system` preference when the operating
 * system switches theme. The initial theme is set by the inline script in
 * index.html. The subscription reconciles the current system preference on mount.
 */
export function useThemeDocumentClass(): void {
  useEffect(() => {
    const root = document.documentElement;
    const unsubscribeSystem = subscribeSystemTheme((prefersDark) =>
      useViewerStore.getState().syncSystemTheme(prefersDark));
    applyThemeToRoot(root, useViewerStore.getState().theme);

    const unsubscribeStore = useViewerStore.subscribe((state, previous) => {
      if (state.theme !== previous.theme) applyThemeToRoot(root, state.theme);
    });
    return () => {
      unsubscribeStore();
      unsubscribeSystem();
    };
  }, []);
}
