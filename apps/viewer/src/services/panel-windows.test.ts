/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// happy-dom must be registered before anything (including `@/store`, which
// this module and its store subscription touch) evaluates its module body.
import '../test/setup-dom.js';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { getViewerStoreApi } from '@/store';
import { registerLocale, setLocale } from '@/i18n';
import { resetFeaturesForTest } from '@/lib/features';
import { enforcePanelAvailability } from '@/store/panel-availability-sync';
import {
  closeAllPanelWindows,
  closePanelWindow,
  getPanelWindowsSnapshot,
  openPanelWindow,
  subscribePanelWindows,
  syncPanelWindowsTheme,
} from './panel-windows.js';

/** Minimal fake `Window` covering only what panel-windows.ts touches. */
function fakeWindow() {
  const listeners = new Map<string, Array<() => void>>();
  let closed = false;
  const win = {
    get closed() {
      return closed;
    },
    close: () => {
      closed = true;
    },
    focus: () => {},
    addEventListener: (type: string, cb: () => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(cb);
      listeners.set(type, arr);
    },
    removeEventListener: (type: string, cb: () => void) => {
      const arr = listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(cb);
      if (i >= 0) arr.splice(i, 1);
    },
    document: {
      title: '',
      documentElement: {
        className: '',
        dataset: {} as Record<string, string>,
        style: {
          props: {} as Record<string, string>,
          setProperty(name: string, value: string) { this.props[name] = value; },
        },
      },
      head: { appendChild: () => {} },
      body: { style: {} as Record<string, string> },
      createElement: () => ({}),
    },
  };
  return win as unknown as Window & { close: () => void; readonly closed: boolean };
}

describe('panel-windows', () => {
  let originalOpen: typeof window.open;
  let openedWindows: ReturnType<typeof fakeWindow>[];

  beforeEach(() => {
    // Fresh store slate: poppedOutIds must not leak between tests.
    const api = getViewerStoreApi();
    for (const id of [...api.getState().poppedOutIds]) {
      api.getState().setPanelPoppedOut(id, false);
    }
    closeAllPanelWindows();

    originalOpen = window.open;
    openedWindows = [];
    window.open = (() => {
      const w = fakeWindow();
      openedWindows.push(w);
      return w;
    }) as typeof window.open;
  });

  afterEach(() => {
    closeAllPanelWindows();
    window.open = originalOpen;
    setLocale('en');
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
  });

  it('uses the active registry panel name for a popped-out window (#5858)', async () => {
    registerLocale('panel-window-name-5858', { 'clashPanel.title': 'Shared clash name' });
    setLocale('panel-window-name-5858');
    await openPanelWindow('clash');
    assert.equal(openedWindows[0].document.title, 'Shared clash name — ifc-lite');
  });

  it('opens a popup window and records it in the snapshot', async () => {
    const kind = await openPanelWindow('clash');
    assert.equal(kind, 'popup');
    const snap = getPanelWindowsSnapshot();
    assert.equal(snap.length, 1);
    assert.equal(snap[0].id, 'clash');
  });

  it('returns null when window.open is blocked by a popup blocker', async () => {
    window.open = (() => null) as unknown as typeof window.open;
    const kind = await openPanelWindow('clash');
    assert.equal(kind, null);
    assert.equal(getPanelWindowsSnapshot().length, 0);
  });

  it('focuses (and does not re-open) an already-popped-out panel', async () => {
    await openPanelWindow('clash');
    assert.equal(openedWindows.length, 1);
    const kind = await openPanelWindow('clash');
    assert.equal(kind, 'popup');
    assert.equal(openedWindows.length, 1, 'must reuse the existing window, not open a second one');
  });

  it('closePanelWindow removes only the closed entry — an unrelated open panel survives', async () => {
    await openPanelWindow('clash');
    await openPanelWindow('bcf');
    assert.equal(getPanelWindowsSnapshot().length, 2);

    closePanelWindow('clash');

    const snap = getPanelWindowsSnapshot();
    assert.equal(snap.length, 1, 'exactly one entry should remain');
    assert.equal(snap[0].id, 'bcf', 'the unrelated panel must survive the close');
    assert.equal(openedWindows[0].closed, true, 'the closed panel\'s OS window must actually be closed');
    assert.equal(openedWindows[1].closed, false, 'the surviving panel\'s OS window must NOT be closed');
  });

  it('closePanelWindow re-docks the panel in the store', async () => {
    await openPanelWindow('clash');
    assert.ok(getViewerStoreApi().getState().poppedOutIds.includes('clash'));
    closePanelWindow('clash');
    assert.ok(!getViewerStoreApi().getState().poppedOutIds.includes('clash'));
  });

  it('closeAllPanelWindows closes every open window and clears the map', async () => {
    await openPanelWindow('clash');
    await openPanelWindow('bcf');
    closeAllPanelWindows();
    assert.equal(getPanelWindowsSnapshot().length, 0);
    assert.ok(openedWindows.every((w) => w.closed));
  });

  it('subscribePanelWindows stops notifying after unsubscribe, while an unrelated listener keeps firing', async () => {
    let countA = 0;
    let countB = 0;
    const unsubA = subscribePanelWindows(() => {
      countA += 1;
    });
    const unsubB = subscribePanelWindows(() => {
      countB += 1;
    });

    await openPanelWindow('clash');
    assert.equal(countA, 1);
    assert.equal(countB, 1);

    unsubA();
    await openPanelWindow('bcf');
    assert.equal(countA, 1, 'unsubscribed listener must not fire again');
    assert.equal(countB, 2, 'the still-subscribed listener must keep firing');

    unsubB();
  });

  it('syncPanelWindowsTheme updates only windows that are still open', async () => {
    await openPanelWindow('clash');
    await openPanelWindow('bcf');
    openedWindows[0].close(); // simulate the child window having been closed out-of-band

    document.documentElement.className = 'dark';
    document.documentElement.dataset.theme = 'dark';
    syncPanelWindowsTheme();

    assert.equal(
      (openedWindows[1].document as unknown as { documentElement: { className: string } }).documentElement
        .className,
      'dark',
    );
    assert.equal(
      (openedWindows[1].document as unknown as { documentElement: { dataset: Record<string, string> } }).documentElement
        .dataset.theme,
      'dark',
      'the brand tokens follow data-theme, so it is mirrored with the class',
    );
    // The closed window's class must be left alone (guarded by `!win.closed`).
    assert.notEqual(
      (openedWindows[0].document as unknown as { documentElement: { className: string } }).documentElement
        .className,
      'dark',
    );
  });

  it('syncPanelWindowsTheme carries the overlay tokens, not just the class (#5490)', async () => {
    await openPanelWindow('clash');
    document.documentElement.style.setProperty('--overlay-clash-a', '#e0af68');
    document.documentElement.style.setProperty('--unrelated', 'red');
    try {
      syncPanelWindowsTheme();
      const props = (openedWindows[0].document as unknown as {
        documentElement: { style: { props: Record<string, string> } };
      }).documentElement.style.props;
      assert.equal(props['--overlay-clash-a'], '#e0af68');
      assert.equal(props['--unrelated'], undefined, 'only overlay tokens are mirrored');
    } finally {
      document.documentElement.style.removeProperty('--overlay-clash-a');
      document.documentElement.style.removeProperty('--unrelated');
    }
  });

  it('re-docking a panel via the store (poppedOutIds no longer includes it) closes its window', async () => {
    await openPanelWindow('clash');
    assert.equal(getPanelWindowsSnapshot().length, 1);

    getViewerStoreApi().getState().setPanelPoppedOut('clash', false);

    assert.equal(getPanelWindowsSnapshot().length, 0, 'store-driven re-dock must detach the window');
    assert.equal(openedWindows[0].closed, true);
  });

  it('closePanelWindow on a window the user already closed re-docks without touching it (#10147)', async () => {
    await openPanelWindow('clash');
    openedWindows[0].close(); // gone out-of-band; no pagehide reached us
    let closeCalls = 0;
    openedWindows[0].close = () => { closeCalls += 1; };
    closePanelWindow('clash');
    closePanelWindow('clash'); // a second close is a no-op
    assert.equal(closeCalls, 0, 'a closed window is not closed again');
    assert.equal(getPanelWindowsSnapshot().length, 0);
    assert.ok(!getViewerStoreApi().getState().poppedOutIds.includes('clash'));
  });

  describe('a panel the host switched off (#10147)', () => {
    afterEach(() => resetFeaturesForTest());

    it('is never popped out', async () => {
      resetFeaturesForTest({ default: 'all', disable: ['check.bcf'] });
      const stop = enforcePanelAvailability(getViewerStoreApi());
      try {
        assert.equal(await openPanelWindow('bcf'), null);
        assert.equal(openedWindows.length, 0, 'no OS window opens');
        assert.equal(getPanelWindowsSnapshot().length, 0);
      } finally {
        stop();
      }
    });

    it('has its open window closed when availability is enforced', async () => {
      await openPanelWindow('bcf');
      resetFeaturesForTest({ default: 'all', disable: ['check.bcf'] });
      const stop = enforcePanelAvailability(getViewerStoreApi());
      try {
        assert.equal(openedWindows[0].closed, true);
        assert.equal(getPanelWindowsSnapshot().length, 0);
        assert.ok(!getViewerStoreApi().getState().poppedOutIds.includes('bcf'));
      } finally {
        stop();
      }
    });
  });
});
