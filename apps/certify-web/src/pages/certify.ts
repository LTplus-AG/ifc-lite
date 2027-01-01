/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sha256Hex } from '@ifc-lite/certify-receipt/browser';
import { certify, health, type Health } from '../api.js';
import { bytes, filePicker, fill, h } from '../dom.js';
import { resultView } from '../certify/result.js';

const SAMPLES = [
  { file: 'clean-ifc4.ifc', title: 'A clean model', text: 'Two walls, a slab, a door and a window. Passes.' },
  { file: 'broken-ifc4.ifc', title: 'Five planted mistakes', text: 'WHERE, INVERSE and UNIQUE rules, a sign, and a placement without an X axis. A valid 45° placement needs √2.' },
  { file: 'step21-strings.ifc', title: 'Strings that hide a duplicate', text: 'Two GlobalIds that are written differently and mean the same.' },
];

export function certifyPage(): HTMLElement {
  const work = h('div', { class: 'work', 'aria-live': 'polite' });
  // Asked once, so a server that is down is known before anyone waits for an upload.
  const state: Promise<Health | Error> = health().catch((error: Error) => error);
  let turn = 0;

  async function check(name: string, source: Uint8Array<ArrayBuffer>, mine: number): Promise<void> {
    fill(work, h('p', { class: 'busy' }, h('span', { class: 'ifl-chip ifl-chip--progress' }, 'Checking'), ` ${name}, ${bytes(source.length)}`));
    try {
      const status = await state;
      if (status instanceof Error) throw status;
      const { receipt } = await certify(source);
      if (mine !== turn) return;
      const view = resultView({ name, source, receipt, health: status });
      fill(work, view);
      view.focus({ preventScroll: true });
      view.scrollIntoView({ block: 'start' });
    } catch (error) {
      if (mine === turn) fill(work, h('p', { class: 'ifl-error', role: 'alert' }, (error as Error).message));
    }
  }

  async function picked(file: File): Promise<void> {
    const mine = ++turn;
    const problem = (text: string) => fill(work, h('p', { class: 'ifl-error', role: 'alert' }, text));
    const status = await state;
    if (mine !== turn) return;
    if (!(status instanceof Error) && file.size > status.maxUploadBytes) return problem(`${file.name} has ${bytes(file.size)}. The limit is ${bytes(status.maxUploadBytes)}. The command line has no limit: ifc-lite validate --verified`);
    fill(work, h('p', {}, `Hashing ${file.name} in this browser.`));
    let source: Uint8Array<ArrayBuffer>;
    try {
      source = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      return problem(`The file cannot be read: ${(error as Error).message}`);
    }
    const hash = await sha256Hex(source);
    if (mine !== turn) return;
    if (!new TextDecoder('latin1').decode(source.subarray(0, 1024)).includes('ISO-10303-21')) return problem(`${file.name} is not an IFC STEP file. Unpack an .ifczip first.`);
    fill(work, h('section', { class: 'stack ready' },
      h('h2', {}, file.name),
      h('p', {}, `${bytes(file.size)}, SHA-256 `, h('span', { class: 'hash' }, hash)),
      h('p', {}, 'Nothing has been sent yet. For the check the file goes to our server, which reads it in memory. We do not save the file or the result. The server may put parts of its memory on its own disk.'),
      h('p', { class: 'actions' },
        h('button', { type: 'button', class: 'ifl-btn ifl-btn--primary', click: () => void check(file.name, source, mine) }, `Send ${bytes(file.size)} and check`),
        h('button', { type: 'button', class: 'ifl-btn ifl-btn--text', click: () => { turn++; fill(work); } }, 'Cancel'))));
  }

  async function sample(name: string): Promise<void> {
    const mine = ++turn;
    try {
      const response = await fetch(`/samples/${name}`);
      if (!response.ok) throw new Error(`The sample cannot be loaded (status ${response.status})`);
      const source = new Uint8Array(await response.arrayBuffer());
      if (mine === turn) await check(name, source, mine);
    } catch (error) {
      if (mine === turn) fill(work, h('p', { class: 'ifl-error', role: 'alert' }, (error as Error).message));
    }
  }

  return h('div', {},
    h('section', { class: 'hero' },
      h('h1', {}, 'Check an IFC file with programs that are proved correct'),
      h('p', { class: 'lead' }, 'You get every violation of the IFC4 or IFC4X3 schema rules we cover, with its exact place in the file, and a signed receipt that anyone can verify.')),
    filePicker({ label: 'Drop an .ifc file here, or choose one', hint: 'It is hashed in your browser first. You decide whether to send it.', accept: '.ifc,.stp,.step', pick: file => void picked(file) }),
    h('h2', { class: 'small' }, 'Or try a sample'),
    h('ul', { class: 'samples' }, ...SAMPLES.map(({ file, title, text }) =>
      h('li', {}, h('button', { type: 'button', click: () => void sample(file) }, h('strong', {}, title), h('span', {}, text))))),
    work);
}
