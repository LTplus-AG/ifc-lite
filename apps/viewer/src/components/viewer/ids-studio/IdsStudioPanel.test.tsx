/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS-030 … IDS-032 through the mounted panel: create a document, add a
 * specification from the outline, edit it in the inspector, move through the
 * outline with the keyboard, and undo. Every assertion reads the Studio
 * document, which only ops can change.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { clearDownloads, downloadedNames } from '@/test/download-capture.js';
import { installLayout } from '@/test/dom-layout.js';
installLayout();
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advance, blur, cleanup, click, press, render, type, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { deferred } from '@/test/race.js';
import { loadStudioContexts } from '@/lib/ids-studio/context';
import { exportIds } from '@/lib/ids-studio/export';
import { encodeIdsStudioDraft } from '@/lib/ids-studio/draft-codec';
import { idsStudioDraftLibrary } from '@/lib/ids-studio/draft-library';
import { wallFixture } from '@/test/ids-studio-fixture';
import { getToasts } from '@/components/ui/toast-store';
import { IdsStudioPanel } from './IdsStudioPanel';

const doc = () => useViewerStore.getState().idsStudioState?.doc;
const byText = (root: HTMLElement, selector: string, text: string) =>
  [...root.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim() === text || el.textContent?.includes(text));
const labelled = (root: HTMLElement, label: string) => {
  const forId = [...root.querySelectorAll('label')].find((l) => l.textContent?.trim() === label)?.getAttribute('for');
  const control = forId ? root.querySelector<HTMLInputElement>(`[id="${forId}"]`) : null;
  assert.ok(control, `no control labelled "${label}"`);
  return control;
};

beforeEach(async () => {
  useViewerStore.getState().idsStudioClose();
  useViewerStore.getState().idsStudioSetContexts(await loadStudioContexts());
});
afterEach(cleanup);

describe('IdsStudioPanel (IDS-030 … IDS-032)', () => {
  it('creates a document from the empty state and adds a specification from the outline', () => {
    const ui = render(<IdsStudioPanel />);
    type(labelled(ui, 'Title'), 'Fire safety');
    click(byText(ui, 'button', 'New IDS') as HTMLElement);
    assert.equal(doc()?.ids.info.title, 'Fire safety');
    assert.ok(ui.querySelector('[data-tour="ids-studio-panel"]'), 'the tour anchor is rendered');

    click(byText(ui, 'button', 'Add specification') as HTMLElement);
    assert.equal(doc()?.ids.specifications.length, 1);
    assert.deepEqual(doc()?.ids.specifications[0].ifcVersions, ['IFC4']);
    const row = ui.querySelector('[role="treeitem"][aria-level="1"]');
    assert.ok(row?.textContent?.includes('New specification'), 'the outline shows the new spec');
    assert.equal(row?.getAttribute('aria-selected'), 'true', 'and selects it');
    assert.ok(byText(ui, 'h3', 'Specification'), 'the inspector shows the specification');
  });

  it('commits a renamed specification as one op and undo restores it', async () => {
    const fixture = await wallFixture();
    useViewerStore.getState().idsStudioOpen(fixture.doc);
    useViewerStore.getState().idsStudioSelect(fixture.specId);
    const ui = render(<IdsStudioPanel />);
    const name = labelled(ui, 'Name');
    type(name, 'Walls');
    assert.equal(doc()?.ids.specifications[0].name, 'Walls – fire rating', 'typing alone writes nothing');
    blur(name);
    assert.equal(doc()?.ids.specifications[0].name, 'Walls');
    assert.equal(useViewerStore.getState().idsStudioState?.history.past.length, 1);
    click(ui.querySelector('[aria-label="Undo (Ctrl+Z)"]') as HTMLElement);
    assert.equal(doc()?.ids.specifications[0].name, 'Walls – fire rating');
  });

  it('sets the specification cardinality and explains what it means', async () => {
    const fixture = await wallFixture();
    useViewerStore.getState().idsStudioOpen(fixture.doc);
    useViewerStore.getState().idsStudioSelect(fixture.specId);
    const ui = render(<IdsStudioPanel />);
    const prohibited = [...ui.querySelectorAll('label')].find((l) => l.textContent === 'Prohibited')?.querySelector('input');
    assert.ok(prohibited);
    click(prohibited);
    assert.equal(doc()?.ids.specifications[0].maxOccurs, 0);
    assert.ok(ui.textContent?.includes('No element may match the applicability'));
  });

  it('moves through the outline with the arrow keys and selects with Enter', async () => {
    const fixture = await wallFixture();
    useViewerStore.getState().idsStudioOpen(fixture.doc);
    const ui = render(<IdsStudioPanel />);
    const tree = ui.querySelector('[role="tree"]') as HTMLElement;
    const rows = () => [...tree.querySelectorAll('[role="treeitem"]')];
    assert.equal(rows().length, 5, 'spec, Applies to, the entity, Requires, the property');
    press(tree, 'ArrowDown');
    press(tree, 'ArrowDown');
    press(tree, 'ArrowDown');
    assert.equal(tree.getAttribute('aria-activedescendant'), `outline-${fixture.entityId}`);
    press(tree, 'Enter');
    assert.equal(useViewerStore.getState().idsStudioSelection, fixture.entityId);
    press(tree, 'Home');
    press(tree, 'ArrowLeft');
    assert.equal(rows().length, 1, 'ArrowLeft on an open spec collapses it');
    press(tree, 'ArrowRight');
    assert.equal(rows().length, 5, 'ArrowRight expands it again');
  });

  it('saves the document as .ids and .idsz, and closes it (IDS-040)', async () => {
    const fixture = await wallFixture();
    const exported = { ...fixture.doc, ids: { ...fixture.doc.ids, info: { title: 'Exported draft' } } };
    useViewerStore.getState().idsStudioOpen(exported);
    clearDownloads();
    const ui = render(<IdsStudioPanel />);
    click(ui.querySelector('[aria-label="Save as IDS (.ids)"]') as HTMLElement);
    click(ui.querySelector('[aria-label="Save as Studio bundle (.idsz)"]') as HTMLElement);
    assert.deepEqual(downloadedNames(), ['Exported-draft.ids', 'Exported-draft.idsz']);
    assert.equal(ui.querySelector('[role="alert"]'), null, 'no save error');
    click(ui.querySelector('[aria-label="Close the document"]') as HTMLElement);
    await waitFor(() => useViewerStore.getState().idsStudioState === null, 'closing flushes its scheduled draft');
    assert.ok(byText(ui, 'button', 'New IDS'), 'the empty state is back');
    const summary = byText(ui, 'summary', 'IDS drafts');
    assert.ok(summary, 'export and close preserve the recoverable draft');
    click(summary);
    const savedDraft = [...ui.querySelectorAll('li')].find(row => row.textContent?.includes('Exported draft'));
    assert.ok(savedDraft);
    click(byText(savedDraft, 'button', 'Restore draft') as HTMLElement);
    assert.deepEqual(doc(), exported);
    assert.ok(byText(ui, '[role="status"]', 'Draft saved in this browser'));
    click(byText(ui, 'button', 'Add specification') as HTMLElement);
    assert.ok(byText(ui, '[role="status"]', 'Saving IDS draft…'));
    assert.equal(byText(ui, '[role="status"]', 'Draft saved in this browser'), undefined);
  });

  it('resumes autosaving after browser storage refuses a draft write (#10585)', async ({ mock }) => {
    const fixture = await wallFixture();
    useViewerStore.getState().idsStudioOpen(fixture.doc);
    const ui = render(<IdsStudioPanel />);
    const status = (message: string) => byText(ui, '[role="status"]', message) !== undefined;
    await waitFor(() => status('Draft saved in this browser'), 'the first snapshot commits');
    const transaction = IDBDatabase.prototype.transaction;
    const refusal = mock.method(IDBDatabase.prototype, 'transaction', function (this: IDBDatabase,
      stores: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (stores === 'items' && mode === 'readwrite') throw new DOMException('Storage full', 'QuotaExceededError');
      return transaction.call(this, stores, mode, options);
    });
    try {
      click(byText(ui, 'button', 'Add specification') as HTMLElement);
      await waitFor(() => !!byText(ui, '[role="alert"]', 'The IDS draft could not be saved'), 'quota refusal reaches the editor');
    } finally {
      refusal.mock.restore();
    }
    click(byText(ui, 'button', 'Add specification') as HTMLElement);
    await waitFor(() => status('Draft saved in this browser'), 'the next edit saves after quota recovers');
    assert.equal(doc()?.ids.specifications.length, 3);
  });

  it('undoes and redoes with the panel keyboard shortcuts', async () => {
    const fixture = await wallFixture();
    useViewerStore.getState().idsStudioOpen(fixture.doc);
    useViewerStore.getState().idsStudioSelect(fixture.specId);
    const ui = render(<IdsStudioPanel />);
    const name = labelled(ui, 'Name');
    type(name, 'Walls');
    blur(name);
    const tree = ui.querySelector('[role="tree"]') as HTMLElement;
    press(tree, 'z', { ctrlKey: true });
    assert.equal(doc()?.ids.specifications[0].name, 'Walls – fire rating', 'Ctrl+Z undoes');
    press(tree, 'z', { ctrlKey: true, shiftKey: true });
    assert.equal(doc()?.ids.specifications[0].name, 'Walls', 'Ctrl+Shift+Z redoes');
  });

  it('keeps the restored draft when an earlier file import finishes (#11091)', async ({ mock }) => {
    const { doc: fixture } = await wallFixture();
    const restored = { ...fixture, ids: { ...fixture.ids, info: { title: 'Draft to restore' } } };
    const encoded = encodeIdsStudioDraft('draft-11091', restored);
    assert.ok(encoded.ok);
    assert.equal(await idsStudioDraftLibrary.put(encoded.draft.id, encoded.draft), true);
    const exported = exportIds(fixture);
    assert.ok(exported.ok);

    const ui = render(<IdsStudioPanel />);
    const file = new File([exported.content], 'slow.ids');
    const { promise, resolve } = deferred<string>();
    const read = mock.method(file, 'text', () => promise);
    const drop = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
    const zone = ui.querySelector('[data-tour="ids-studio-panel"] > div');
    assert.ok(zone);
    zone.dispatchEvent(drop);
    assert.equal(read.mock.callCount(), 1, 'the import is waiting on the file');

    const summary = byText(ui, 'summary', 'IDS drafts');
    assert.ok(summary);
    click(summary);
    const row = byText(ui, 'li', 'Draft to restore');
    assert.ok(row);
    const restore = byText(row, 'button', 'Restore draft');
    assert.ok(restore);
    click(restore);
    await waitFor(() => doc()?.ids.info.title === 'Draft to restore', 'the saved draft opens');

    resolve(exported.content);
    await advance(0);
    assert.equal(useViewerStore.getState().idsStudioDraftId, encoded.draft.id);
    assert.deepEqual(doc(), restored);
  });

  it('opens an IDS-Light file with its history entry, and saves its notes when the clipboard refuses (#13369)', async () => {
    clearDownloads();
    const ui = render(<IdsStudioPanel />);
    const drop = (file: File) => {
      const event = new window.Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
      (ui.querySelector('[data-tour="ids-studio-panel"] > div') as HTMLElement).dispatchEvent(event);
    };
    // No title: the import names the document after the file, with a note.
    drop(new File(['ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcWall\n'], 'doors:01-building-requirements-for-phase-two-final.yaml'));
    await waitFor(() => doc() !== undefined, 'the dropped file opens');
    const past = useViewerStore.getState().idsStudioState?.history.past ?? [];
    assert.deepEqual(past.map((entry) => entry.source), [{ by: 'import', format: 'yaml', ref: 'doors:01-building-requirements-for-phase-two-final.yaml' }], 'the import is the one history entry');
    const notes = getToasts().find((item) => item.message.includes('Imported with notes'));
    const action = notes && (Array.isArray(notes.action) ? notes.action[0] : notes.action);
    assert.ok(action, 'the notes toast offers to copy them');
    const clipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    try {
      // No clipboard at all, then one that refuses: either way the notes are saved as a file.
      Object.defineProperty(window.navigator, 'clipboard', { value: undefined, configurable: true });
      action.onClick();
      await waitFor(() => downloadedNames().length === 1, 'the notes download without a clipboard');
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });
      action.onClick();
      await waitFor(() => downloadedNames().length === 2, 'the notes download when the clipboard refuses');
      Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: () => { throw new Error('no document focus'); } }, configurable: true });
      action.onClick();
      await waitFor(() => downloadedNames().length === 3, 'the notes download when the clipboard throws');
      // The file name is a safe one, with no `:` from the source name, and keeps its suffix when the name is long.
      const [name] = downloadedNames();
      assert.deepEqual(downloadedNames(), Array(3).fill(name));
      assert.match(name, /^doors-01-building-[^:]*-import-notes\.txt$/);
    } finally {
      if (clipboard) Object.defineProperty(window.navigator, 'clipboard', clipboard);
      else delete (window.navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('opens an IDS file dropped on the empty state (IDS-040)', async () => {
    const fixture = await wallFixture();
    const saved = exportIds(fixture.doc);
    assert.ok(saved.ok);
    if (!saved.ok) return;
    const ui = render(<IdsStudioPanel />);
    const file = new File([saved.content], 'walls.ids');
    const drop = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
    const zone = ui.querySelector('[data-tour="ids-studio-panel"] > div') as HTMLElement;
    zone.dispatchEvent(drop);
    await waitFor(() => doc() !== undefined, 'the dropped file opens');
    assert.equal(drop.defaultPrevented, true, 'the browser does not navigate to the file');
    assert.equal(doc()?.ids.specifications[0].name, 'Walls – fire rating');
  });
});
