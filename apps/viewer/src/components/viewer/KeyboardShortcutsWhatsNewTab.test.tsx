/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@/test/render.js';

type ReleaseHistoryEntry = {
  name: string;
  releases: Array<{
    version: string;
    highlights: Array<{ type: 'feature' | 'fix' | 'perf'; text: string }>;
  }>;
};

type PackageVersionEntry = { name: string; version: string };

const DEFINE_KEYS = [
  '__APP_VERSION__',
  '__BUILD_DATE__',
  '__RELEASE_HISTORY__',
  '__PACKAGE_VERSIONS__',
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();

function setGlobalDefine(key: (typeof DEFINE_KEYS)[number], descriptor: PropertyDescriptor): void {
  if (!savedDescriptors.has(key)) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
}

afterEach(() => {
  cleanup();
  for (const [key, prev] of savedDescriptors.entries()) {
    if (prev) {
      Object.defineProperty(globalThis, key, prev);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  }
  savedDescriptors.clear();
});

it('#13291 hoists __RELEASE_HISTORY__ out of WhatsNewTab render so fresh Vite define literals cannot trigger React #301', async () => {
  let historyReads = 0;
  setGlobalDefine('__APP_VERSION__', { value: '7.7.0', writable: true, enumerable: true });
  setGlobalDefine('__RELEASE_HISTORY__', {
    enumerable: true,
    get(): ReleaseHistoryEntry[] {
      historyReads += 1;
      return [
        {
          name: '@ifc-lite/viewer',
          releases: [
            {
              version: '7.7.0',
              highlights: [{ type: 'feature', text: 'First highlight' }],
            },
            {
              version: '7.6.0',
              highlights: [{ type: 'fix', text: 'Older fix' }],
            },
          ],
        },
      ];
    },
  });

  const { WhatsNewTab } = await import('./KeyboardShortcutsWhatsNewTab.js');
  const readsAfterImport = historyReads;

  const container = render(<WhatsNewTab />);
  assert.ok(
    (container.textContent ?? '').includes('First highlight'),
    'latest release should be expanded on initial render',
  );
  assert.equal(
    historyReads,
    readsAfterImport,
    'WhatsNewTab must not re-read __RELEASE_HISTORY__ during initial render',
  );

  const toggle770 = Array.from(container.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').includes('7.7.0'),
  );
  assert.ok(toggle770, 'expected release toggle button for 7.7.0');

  act(() => {
    toggle770.click();
  });
  assert.equal(
    (container.textContent ?? '').includes('First highlight'),
    false,
    'clicking 7.7.0 toggle should collapse highlights cleanly',
  );
  assert.equal(
    historyReads,
    readsAfterImport,
    'WhatsNewTab must not re-read __RELEASE_HISTORY__ on collapse re-render',
  );

  act(() => {
    toggle770.click();
  });
  assert.ok(
    (container.textContent ?? '').includes('First highlight'),
    'clicking 7.7.0 toggle again should re-expand highlights cleanly',
  );
  assert.equal(
    historyReads,
    readsAfterImport,
    'WhatsNewTab must not re-read __RELEASE_HISTORY__ on expand re-render',
  );
});

it('#13291 hoists __PACKAGE_VERSIONS__ out of AboutTab render so fresh Vite define literals are read once', async () => {
  let pkgReads = 0;
  setGlobalDefine('__APP_VERSION__', { value: '7.7.0', writable: true, enumerable: true });
  setGlobalDefine('__BUILD_DATE__', { value: '2026-12-11T00:00:00Z', writable: true, enumerable: true });
  setGlobalDefine('__PACKAGE_VERSIONS__', {
    enumerable: true,
    get(): PackageVersionEntry[] {
      pkgReads += 1;
      return [{ name: '@ifc-lite/parser', version: '7.7.0' }];
    },
  });

  const { AboutTab } = await import('./KeyboardShortcutsDialogTabs.js');
  const readsAfterImport = pkgReads;

  const container = render(<AboutTab />);
  const toggleBtns = container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]');
  const toggleBtn = toggleBtns[toggleBtns.length - 1];
  assert.ok(toggleBtn, 'expected package versions disclosure button');

  act(() => {
    toggleBtn.click();
  });
  assert.ok(
    (container.textContent ?? '').includes('parser'),
    'expanding package list should display parser package version',
  );

  act(() => {
    toggleBtn.click();
  });
  assert.equal(
    (container.textContent ?? '').includes('parser'),
    false,
    'collapsing package list should hide parser package version',
  );
  assert.equal(
    pkgReads,
    readsAfterImport,
    'AboutTab must not re-read __PACKAGE_VERSIONS__ across renders',
  );
});
