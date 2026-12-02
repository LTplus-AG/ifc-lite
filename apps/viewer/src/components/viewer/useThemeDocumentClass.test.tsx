/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render';
import { useThemeDocumentClass } from './useThemeDocumentClass';

function Probe() {
  useThemeDocumentClass();
  return null;
}

describe('useThemeDocumentClass', () => {
  const initial = useViewerStore.getState();
  const originalMatchMedia = window.matchMedia;
  afterEach(() => {
    cleanup();
    window.matchMedia = originalMatchMedia;
    useViewerStore.setState({ theme: initial.theme, themePreference: initial.themePreference });
  });

  it('puts the store theme on the root as the dark class and data-theme', () => {
    useViewerStore.setState({ themePreference: 'dark', theme: 'dark' });
    render(<Probe />);
    const root = document.documentElement;
    assert.equal(root.classList.contains('dark'), true);
    assert.equal(root.dataset.theme, 'dark');

    act(() => useViewerStore.setState({ theme: 'light' }));
    assert.equal(root.classList.contains('dark'), false);
    assert.equal(root.dataset.theme, 'light');
  });

  it('follows a system theme change only while the preference is system', () => {
    let fire: ((event: { matches: boolean }) => void) | undefined;
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_type: string, cb: (event: { matches: boolean }) => void) => { fire = cb; },
      removeEventListener: () => { fire = undefined; },
    })) as unknown as typeof window.matchMedia;
    useViewerStore.setState({ themePreference: 'system', theme: 'dark' });
    render(<Probe />);
    assert.ok(fire, 'subscribed to the system theme');
    assert.equal(document.documentElement.dataset.theme, 'light', 'reconciles the system theme on mount');

    act(() => fire?.({ matches: true }));
    assert.equal(useViewerStore.getState().theme, 'dark');
    assert.equal(document.documentElement.dataset.theme, 'dark');

    act(() => useViewerStore.setState({ themePreference: 'light', theme: 'light' }));
    act(() => fire?.({ matches: true }));
    assert.equal(useViewerStore.getState().theme, 'light', 'a pinned theme ignores the system');
  });
});
