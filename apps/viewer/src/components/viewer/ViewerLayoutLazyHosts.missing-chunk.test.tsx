/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14702: a menu or dialog whose code is missing from the site says so each time it is opened, not only the first time. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import { act, Suspense } from 'react';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve as translate } from '@/i18n/registry';
import { useBcfDraftLibrary } from '@/lib/bcf-drafts/draft-library';
import { ChunkHostContext, lazyChunk } from '@/lib/lazy-chunk';
import { dismissMissingFile, __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { useViewerStore } from '@/store';
import { cleanup, render, settle } from '@/test/render.js';

const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const pressSearch = () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); };
const MISSING = /^\.\/(EntityContextMenu|SearchModal|BCFDraftsDialog|anonymized-export\/AnonymizedExportDialog)$/;

registerHooks({ resolve(specifier, context, nextResolve) {
  if (/\/(ViewerLayoutLazyHosts|BCFDraftsControl)\.tsx/.test(context.parentURL ?? '') && MISSING.test(specifier)) {
    throw new TypeError(`Failed to fetch dynamically imported module: /assets/${specifier.slice(2)}.js`);
  }
  return nextResolve(specifier, context);
} });
const hosts = await import('./ViewerLayoutLazyHosts.js');
const { useBcfDraftsAction } = await import('./bcf/BCFDraftsControl.js');
const BcfDrafts = () => useBcfDraftsAction().dialog;

afterEach(async () => {
  await settle();
  cleanup();
  __resetStaleDeploymentForTests();
  useViewerStore.setState(initial, true);
});

for (const [what, { Host, open, close, isOpen }] of Object.entries({
  'the context menu': {
    Host: hosts.EntityContextMenuHost, open: () => state().openContextMenu(1, 10, 10), close: () => state().closeContextMenu(),
    isOpen: () => state().contextMenu.isOpen,
  },
  'the search window': {
    Host: hosts.SearchModalHost, open: () => state().setSearchModalOpen(true), close: () => state().setSearchModalOpen(false),
    isOpen: () => state().searchModalOpen,
  },
  'the anonymized export': {
    Host: hosts.AnonymizedExportDialogHost, open: () => state().setAnonymizedExportRequested(true), close: () => state().setAnonymizedExportRequested(false),
    isOpen: () => state().anonymizedExportRequested,
  },
  'the search window, by its shortcut': {
    Host: hosts.SearchModalHost, open: pressSearch, close: () => state().setSearchModalOpen(false),
    isOpen: () => state().searchModalOpen,
  },
  // It has no host: it is told by its own `open`, as every dialog is.
  'the BCF drafts': {
    Host: BcfDrafts, open: () => useBcfDraftLibrary.setState({ dialogOpen: true }), close: () => useBcfDraftLibrary.setState({ dialogOpen: false }),
    isOpen: () => useBcfDraftLibrary.getState().dialogOpen,
  },
})) {
  describe(`#14702 ${what} is missing from the site`, () => {
    const mount = (t: { mock: typeof import('node:test').mock }) => {
      t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
      return render(<><StaleDeploymentNotice /><Host /></>);
    };
    const said = (ui: HTMLElement) => ui.querySelector('[role="alert"]')?.textContent?.includes(translate('viewerShell.missingFile.message')) === true;

    it('says so on every opening, also when nothing closed it in between', async (t) => {
      const ui = mount(t);
      for (let i = 1; i <= 3; i++) {
        act(open);
        await settle();
        assert.ok(said(ui), `opening ${i} is answered`);
        assert.equal(isOpen(), false, 'it does not count as open: there is nothing to close');
        act(dismissMissingFile);
      }
    });

    it('closing it says nothing, and opening it after it failed while closed does', async (t) => {
      const ui = mount(t);
      act(open);
      act(close);
      await settle();
      act(dismissMissingFile);
      act(open);
      await settle();
      assert.ok(said(ui));
      act(dismissMissingFile);
      act(close);
      await settle();
      assert.equal(said(ui), false);
    });
  });
}

it('#14702 a missing part inside an open dialog leaves the dialog open', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  const Part = lazyChunk<() => null>(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/part.js')));
  const Dialog = lazyChunk(async () => ({ default: () => <Suspense fallback={null}><Part /></Suspense> }));
  let closed = 0;
  const host = { chunk: Dialog, open: true, close: () => { closed += 1; } };
  const ui = render(<><StaleDeploymentNotice /><ChunkHostContext.Provider value={host}><Suspense fallback={null}><Dialog /></Suspense></ChunkHostContext.Provider></>);
  await settle();
  assert.ok(ui.querySelector('[role="alert"]')?.textContent?.includes(translate('viewerShell.missingFile.message')));
  assert.equal(closed, 0);
});
