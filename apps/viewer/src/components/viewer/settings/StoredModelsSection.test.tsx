/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import { setLocale } from '@/i18n';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog.js';
import { FolderOpfs } from '@/test/folder-opfs.js';
import { cleanup, click, render, renderCommits, waitFor } from '@/test/render.js';
import { StoredModelsSection } from './StoredModelsSection.js';

const MIB = 1024 ** 2;
const [A, B, C] = ['a', 'b', 'c'].map(name => Buffer.from(name).toString('hex').padEnd(64, '0')) as [string, string, string];
let opfs: FolderOpfs;

const button = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(each => each.textContent === label);
const dialog = () => document.querySelector('[role="alertdialog"]');
const says = (text: string) => waitFor(() => document.body.textContent!.includes(text), text);

/** Holds the folder's lock as another tab does that has the file open. */
function openElsewhere(key: string): { close: () => void } {
  const owner = {};
  void opfs.env(owner).locks.request(`ifc-lite:unbounded:m_${key}`, { mode: 'shared' }, () => new Promise(() => {}));
  return { close: () => opfs.release(owner) };
}

/** Opens the page with 3 MiB stored in two folders nobody uses, and 5 MiB in one that another tab has open. */
async function openPage(): Promise<void> {
  opfs.seed(A, MIB, 1); opfs.seed(B, 2 * MIB, 2); opfs.seed(C, 5 * MIB, 3);
  openElsewhere(C);
  render(<><StoredModelsSection /><ConfirmDialogHost /></>);
  await says('8 MB used, 3 MB of it can be cleared');
}
async function pressClear(): Promise<void> {
  click(button('Clear stored models')!);
  await waitFor(() => dialog() !== null, 'the question');
}

beforeEach(() => {
  setLocale('en');
  opfs = new FolderOpfs();
  const page = opfs.env({});
  for (const name of ['storage', 'locks'] as const) Object.defineProperty(navigator, name, { configurable: true, value: page[name] });
});
afterEach(() => {
  cleanup();
  for (const name of ['storage', 'locks']) Reflect.deleteProperty(navigator, name);
});

describe('Settings > Privacy > Stored models (#14851)', () => {
  it('asks with the space it frees, then says what was freed and what stays', async () => {
    await openPage();
    await pressClear();
    assert.match(dialog()!.textContent!, /frees 3 MB\. Your IFC files and unsaved edits are not affected/);
    assert.equal(opfs.removed.length, 0, 'nothing goes before the answer');
    click(button('Clear stored models', dialog()!)!);
    await says('3 MB freed.');
    await says('1 entry stays because its model is open');
    await says('5 MB used, 0 MB of it can be cleared');
    assert.deepEqual(opfs.keys(), [C]);
    assert.equal(button('Clear stored models')!.disabled, true);
  });

  it('Cancel deletes nothing', async () => {
    await openPage();
    await pressClear();
    click(button('Cancel', dialog()!)!);
    await waitFor(() => dialog() === null && !button('Clear stored models')!.disabled, 'the page is ready again');
    assert.deepEqual([opfs.keys(), opfs.removed], [[A, B, C], []]);
  });

  it('asks nothing and deletes nothing when Settings was closed while it still measured', async () => {
    await openPage();
    const { getDirectory } = navigator.storage;
    let goOn = () => {};
    const slow = new Promise<void>(done => { goOn = done; });
    navigator.storage.getDirectory = async () => { await slow; return getDirectory.call(navigator.storage); };
    click(button('Clear stored models')!);
    cleanup();
    render(<ConfirmDialogHost />);
    goOn();
    await act(() => new Promise(done => setTimeout(done, 50)));
    assert.equal(dialog() === null, true, 'no question without its page');
    assert.deepEqual([opfs.keys(), opfs.removed], [[A, B, C], []]);
  });

  it('takes the question back when Settings goes away', async () => {
    opfs.seed(A, MIB, 1);
    const page = (settings: boolean) => <>{settings && <StoredModelsSection />}<ConfirmDialogHost /></>;
    const { rerender } = renderCommits(page(true), () => null);
    await says('1 MB used, 1 MB of it can be cleared');
    await pressClear();
    rerender(page(false));
    await waitFor(() => dialog() === null, 'the question is gone');
    assert.deepEqual([opfs.keys(), opfs.removed], [[A], []]);
  });

  it('says what could not be deleted, and deletes the rest', async () => {
    await openPage();
    opfs.onRemove = path => { if (path.includes(A)) throw new Error('refused'); };
    await pressClear();
    click(button('Clear stored models', dialog()!)!);
    await says('1 entry could not be deleted');
    await says('2 MB freed.');
    assert.deepEqual(opfs.keys(), [A, C]);
  });

  for (const [how, back] of [
    ['the window has the focus again', () => window.dispatchEvent(new Event('focus'))],
    ['the tab is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
  ] as const) it(`offers the space of a model that was closed in another tab, when ${how}`, async () => {
    opfs.seed(A, 5 * MIB, 1);
    const tab = openElsewhere(A);
    render(<StoredModelsSection />);
    await says('5 MB used, 0 MB of it can be cleared');
    assert.equal(button('Clear stored models')!.disabled, true);
    tab.close();
    act(() => { back(); });
    await says('5 MB used, 5 MB of it can be cleared');
    assert.equal(button('Clear stored models')!.disabled, false);
    assert.equal(document.body.textContent!.includes('stays because its model is open'), false);
  });

  for (const [bytes, size] of [[40 * 1024, '40 kB'], [700, '700 byte']] as const) it(`never shows ${bytes} bytes as nothing`, async () => {
    opfs.seed(A, bytes, 1);
    render(<><StoredModelsSection /><ConfirmDialogHost /></>);
    await says(`${size} used, ${size} of it can be cleared`);
    await pressClear();
    assert.ok(dialog()!.textContent!.includes(`frees ${size}.`));
    click(button('Clear stored models', dialog()!)!);
    await says(`${size} freed.`);
  });
});
