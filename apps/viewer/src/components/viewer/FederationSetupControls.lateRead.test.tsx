/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reopening a federation setup is two reads: the saved `.federation.json`, then
 * the local model files matched against it. Either read can finish after the
 * user picked a different setup; its answer must not be reviewed or applied
 * against the setup that replaced it.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render';
import { deferred } from '@/test/race.js';
import { resolve } from '@/i18n/registry';
import { FederationSetupControls } from './FederationSetupControls';
import type { FederationSetupFile } from '@/lib/federation/federationSetupFile';

function setupJson(name: string): string {
  const file: FederationSetupFile = {
    formatVersion: 2,
    slots: [{ name, fileSize: 1, fingerprintHex: null, visible: true, collapsed: false, anchor: false, tagIds: [] }],
    tags: [],
  };
  return JSON.stringify(file);
}

/** A File whose `text()` / `arrayBuffer()` the test settles. */
function slowFile(name: string, content: string): { file: File; textRead: ReturnType<typeof deferred<string>>; bytesRead: ReturnType<typeof deferred<ArrayBuffer>> } {
  const textRead = deferred<string>();
  const bytesRead = deferred<ArrayBuffer>();
  const file = new File([content], name);
  Object.defineProperty(file, 'text', { value: () => textRead.promise });
  Object.defineProperty(file, 'arrayBuffer', { value: () => bytesRead.promise });
  return { file, textRead, bytesRead };
}

async function pick(input: HTMLInputElement, files: File[]): Promise<void> {
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}
async function flush(): Promise<void> { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }

const reviewed = (): string[] => [...document.querySelectorAll('[role="dialog"] span.truncate')].map((e) => e.textContent ?? '');

let inputs: HTMLInputElement[];
beforeEach(() => {
  const ui = render(<FederationSetupControls />);
  inputs = [...ui.querySelectorAll<HTMLInputElement>('input[type="file"]')];
});
afterEach(() => cleanup());

describe('Federation setup: a read that finishes after the user picked another setup', () => {
  it('control: one setup, then its model files, reviews that setup', async () => {
    const s = slowFile('one.federation.json', '');
    await pick(inputs[0], [s.file]);
    s.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const m = slowFile('one.ifc', 'x');
    await pick(inputs[1], [m.file]);
    m.bytesRead.resolve(new ArrayBuffer(1));
    await flush();
    assert.deepEqual(reviewed(), ['one.ifc']);
  });

  it('model files matched against setup A are not reviewed once setup B was picked', async () => {
    const a = slowFile('a.federation.json', '');
    await pick(inputs[0], [a.file]);
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const m = slowFile('one.ifc', 'x');
    await pick(inputs[1], [m.file]);               // matching against A is now in flight
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [b.file]);
    b.textRead.resolve(setupJson('two.ifc'));
    await flush();
    m.bytesRead.resolve(new ArrayBuffer(1));       // A's answer lands under B
    await flush();
    assert.deepEqual(reviewed(), [], 'no review of A\'s slots while B is the pending setup');
  });

  it('a slow setup file A that lands after the fast setup file B does not replace B', async () => {
    const a = slowFile('a.federation.json', '');
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [a.file]);
    await pick(inputs[0], [b.file]);
    b.textRead.resolve(setupJson('two.ifc'));
    await flush();
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const m = slowFile('two.ifc', 'x');
    await pick(inputs[1], [m.file]);
    m.bytesRead.resolve(new ArrayBuffer(1));
    await flush();
    assert.deepEqual(reviewed(), ['two.ifc']);
  });

  it('model files picked while setup B is still being read are not reviewed under B', async () => {
    const a = slowFile('a.federation.json', '');
    await pick(inputs[0], [a.file]);
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [b.file]);
    const m = slowFile('one.ifc', 'x');
    await pick(inputs[1], [m.file]);               // matched against A, still the pending setup
    b.textRead.resolve(setupJson('two.ifc'));
    await flush();
    m.bytesRead.resolve(new ArrayBuffer(1));
    await flush();
    assert.deepEqual(reviewed(), []);
  });

  it('a review of setup A that opened while B was being read closes when B is accepted', async () => {
    const a = slowFile('a.federation.json', '');
    await pick(inputs[0], [a.file]);
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const m = slowFile('one.ifc', 'x');
    await pick(inputs[1], [m.file]);
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [b.file]);
    m.bytesRead.resolve(new ArrayBuffer(1));
    await flush();
    assert.deepEqual(reviewed(), ['one.ifc'], 'A is still the pending setup');
    b.textRead.resolve(setupJson('two.ifc'));
    await flush();
    assert.deepEqual(reviewed(), []);
  });

  it('a refused setup file B leaves the match against setup A alone', async () => {
    const a = slowFile('a.federation.json', '');
    await pick(inputs[0], [a.file]);
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    const m = slowFile('one.ifc', 'x');
    await pick(inputs[1], [m.file]);
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [b.file]);
    b.textRead.resolve('not a setup');
    await flush();
    m.bytesRead.resolve(new ArrayBuffer(1));
    await flush();
    assert.deepEqual(reviewed(), ['one.ifc']);
  });

  it('finishing the restore of setup A does not close setup B, accepted meanwhile', async () => {
    const a = slowFile('a.federation.json', '');
    await pick(inputs[0], [a.file]);
    a.textRead.resolve(setupJson('one.ifc'));
    await flush();
    // A's model: matched at once, then its load waits until the test fails it.
    const load = deferred<ArrayBuffer>();
    const reads: string[] = [];
    const held = (name: string, loading: Promise<ArrayBuffer>): File => {
      const file = new File(['x'], name);
      let n = 0;
      Object.defineProperty(file, 'arrayBuffer', { value: () => { reads.push(name); return n++ === 0 ? Promise.resolve(new ArrayBuffer(1)) : loading; } });
      Object.defineProperty(file, 'slice', { value: () => { reads.push(name); return { arrayBuffer: () => loading, stream: () => { throw new Error('no stream'); } }; } });
      Object.defineProperty(file, 'stream', { value: () => { reads.push(name); return new ReadableStream({ start: (c) => { loading.catch((e) => c.error(e)); } }); } });
      return file;
    };
    await pick(inputs[1], [held('one.ifc', load.promise)]);
    await flush();
    assert.deepEqual(reviewed(), ['one.ifc']);
    const restore = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === resolve('federationSetupControls.restoreButton'));
    await act(async () => { restore()!.click(); });
    await flush();
    const b = slowFile('b.federation.json', '');
    await pick(inputs[0], [b.file]);
    b.textRead.resolve(setupJson('two.ifc'));
    await flush();
    const secondLoad = deferred<ArrayBuffer>();
    secondLoad.promise.catch(() => {});
    await pick(inputs[1], [held('two.ifc', secondLoad.promise)]);
    await flush();
    load.reject(new Error('unreadable'));
    for (let k = 0; k < 20; k++) await flush();
    assert.deepEqual(reviewed(), ['two.ifc'], 'B is still under review');
    const before = reads.filter((n) => n === 'two.ifc').length;
    await act(async () => { restore()?.click(); });
    await flush();
    assert.ok(reads.filter((n) => n === 'two.ifc').length > before, 'Restore acts on B');
    secondLoad.reject(new Error('unreadable'));
    for (let k = 0; k < 20; k++) await flush();
  });
});
