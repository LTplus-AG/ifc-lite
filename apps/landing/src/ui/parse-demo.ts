/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { World } from '../world/api.js';
import { get, make } from './dom.js';
import { EngineWorker, MESHABLE } from './engine-worker.js';
import { count, size, time } from './length.js';
import { OwnFile } from './own-file.js';
import type { Reply, Request } from './parse-worker.js';

function tooLarge(file: File): HTMLElement {
  const viewer = document.createElement('a');
  viewer.href = 'https://ifclite.com';
  viewer.textContent = 'Open it in the viewer';
  const line = make('p', '', `${file.name} has ${size(file.size)}. This page reads files up to ${size(MESHABLE)}. `);
  line.append(viewer, '.');
  return line;
}

/** `named` when the file is not introduced above the result already. */
function result(reply: Extract<Reply, { kind: 'done' }>, named: boolean): HTMLElement[] {
  return [
    make('p', 'big', time(reply.read + reply.mesh)),
    make('p', '', `${time(reply.read)} to find ${count(reply.entities)} entities, ${time(reply.mesh)} to make ${count(reply.triangles)} triangles for ${count(reply.elements)} elements.`),
    make('p', 'fine', `${named ? `${reply.name}, ${size(reply.bytes)}. ` : ''}Measured on this device, on one thread, engine start not counted. Nothing was uploaded.`),
  ];
}

/**
 * The page reads its own building, or the visitor's, in the visitor's browser. `picture` is there once there is one.
 * What comes back tells whether a file of the visitor's is open.
 */
export function setUpDemo(picture: () => World | undefined): () => boolean {
  const demo = get('#demo');
  const button = get<HTMLButtonElement>('[data-run]', demo);
  const input = get<HTMLInputElement>('[data-file]', demo);
  const out = get('[data-out]', demo);
  const own = new OwnFile();
  const steps = { load: `Loading the engine, ${demo.dataset.engine ?? ''}`, read: 'Reading the file' };
  const engine = new EngineWorker(() => new Worker(new URL('./parse-worker.ts', import.meta.url), { type: 'module' }));
  for (const part of demo.querySelectorAll<HTMLElement>('[data-needs-js]')) part.hidden = false;

  const busy = (on: boolean): void => {
    button.disabled = on;
    input.disabled = on;
  };
  const ask = (request: Request, into: HTMLElement, onEnd?: (made: boolean) => void): void => {
    busy(true);
    engine.ask(request, (reply) => {
      if (reply.kind === 'step') {
        into.textContent = steps[reply.step];
        return;
      }
      busy(false);
      if (reply.kind === 'done') {
        into.replaceChildren(...result(reply, into === out));
        onEnd?.(true);
        return;
      }
      into.textContent = `That did not work: ${reply.reason}`;
      onEnd?.(false);
    });
  };

  button.addEventListener('click', () => {
    own.leave();
    ask({ url: '/world/model/terrace.ifc', name: 'terrace.ifc' }, out);
  });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const world = picture();
    if (world) void own.open(file, { out, picker: input, world, mesh: (chosen, target, onEnd) => ask({ file: chosen }, target, onEnd) });
    else if (file.size > MESHABLE) out.replaceChildren(tooLarge(file));
    else ask({ file }, out);
  });
  return () => own.held;
}
