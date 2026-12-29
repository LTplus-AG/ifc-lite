/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14702: a menu or dialog whose code is missing from the site says so each time it is opened, not only the first time. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import { act, Suspense } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { resolve as translate } from '@/i18n/registry';
import { useBcfDraftLibrary } from '@/lib/bcf-drafts/draft-library';
import { setCollabEnabledOverride } from '@/lib/collab/config';
import { ChunkHostContext, lazyChunk } from '@/lib/lazy-chunk';
import { dismissMissingFile, __resetStaleDeploymentForTests } from '@/lib/stale-deployment';
import { useViewerStore } from '@/store';
import { cleanup, click, render, settle, type } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const pressSearch = () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); };
const MISSING = /^\.\.?\/(EntityContextMenu|SearchModal|ShareDialog|BCFDraftsDialog|anonymized-export\/AnonymizedExportDialog)$/;

registerHooks({ resolve(specifier, context, nextResolve) {
  if (/\/(ViewerLayoutLazyHosts|BCFDraftsControl|useFileCommands)\.tsx/.test(context.parentURL ?? '') && MISSING.test(specifier)) {
    throw new TypeError(`Failed to fetch dynamically imported module: /assets/${specifier.replace(/^\.+\//, '')}.js`);
  }
  return nextResolve(specifier, context);
} });
const hosts = await import('./ViewerLayoutLazyHosts.js');
const { DeferredPanel } = await import('@/lib/panels/DeferredPanel.js');
const { loadBcfPanel } = await import('@/lib/panels/deferred-panel-modules.js');
const { useFileCommands } = await import('./toolbar/useFileCommands.js');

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

const SAYS = translate('viewerShell.missingFile.message');
/** The app-wide notice, which stands outside the part `ui` holds. */
const notices = (ui: HTMLElement) => [...ui.querySelectorAll('[role="alert"]')].filter((alert) => alert.textContent?.includes(SAYS)).length;

it('#14702 the BCF drafts are missing: the panel says so on every opening and keeps the topic being written', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  useViewerStore.setState({ ...fixtureModels(fixtureModel('m')), bcfAuthor: 'user@example.com' });
  await loadBcfPanel();
  const ui = render(<><StaleDeploymentNotice /><DeferredPanel id="bcf" onClose={() => {}} load={loadBcfPanel} /></>);
  await settle();
  const create = ui.querySelector(`button[aria-label="${translate('bcf.topicList.newTopicAria')}"]`);
  assert.ok(create);
  click(create);
  const title = ui.querySelector<HTMLInputElement>('#title');
  assert.ok(title);
  type(title, 'Check beam clash');
  for (let i = 1; i <= 3; i++) {
    act(() => useBcfDraftLibrary.setState({ dialogOpen: true }));
    await settle();
    assert.equal(notices(ui), 1, `opening ${i} is answered`);
    assert.equal(useBcfDraftLibrary.getState().dialogOpen, false);
    assert.equal(ui.querySelector<HTMLInputElement>('#title')?.value, 'Check beam clash');
    act(dismissMissingFile);
  }
});

it('#14702 the share dialog is missing: the File tab says so on every opening and stays', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  setCollabEnabledOverride(true);
  t.after(() => setCollabEnabledOverride(null));
  const FileTab = () => <>{useFileCommands().fileInputs}</>;
  const ui = render(<><StaleDeploymentNotice /><ChunkErrorBoundary label="File tab"><FileTab /></ChunkErrorBoundary></>);
  for (let i = 1; i <= 3; i++) {
    act(() => { window.dispatchEvent(new CustomEvent('ifc-lite:open-share-dialog')); });
    await settle();
    assert.equal(notices(ui), 1, `opening ${i} is answered`);
    assert.ok(ui.querySelector('#file-input-add'), 'the tab still works');
    act(dismissMissingFile);
  }
});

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
