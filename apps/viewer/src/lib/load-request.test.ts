/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { noteReplaceAnswer, OpenModelsKept, requestReplacingLoad } from './load-request.js';

const EVENT = 'ifc-lite:load-file';
let listener: ((event: Event) => void) | null = null;
function listen(next: (event: Event) => void): void {
  listener = next;
  window.addEventListener(EVENT, next);
}
afterEach(() => { if (listener) window.removeEventListener(EVENT, listener); listener = null; });

describe('requestReplacingLoad (#14927)', () => {
  it('rejects when the open models stay, so a tour or a demo does not go on with them', async () => {
    listen(() => noteReplaceAnswer(Promise.resolve(false)));
    await assert.rejects(requestReplacingLoad(EVENT, new File([], 'demo.ifc')), OpenModelsKept);
  });

  it('waits for the answer, and an earlier refusal does not count', async () => {
    noteReplaceAnswer(Promise.resolve(false));
    let agree!: (agreed: boolean) => void, started = false, detail: unknown;
    listen((event) => { detail = (event as CustomEvent).detail; noteReplaceAnswer(new Promise((resolve) => { agree = resolve; })); });
    const file = new File([], 'demo.ifc');
    const request = requestReplacingLoad(EVENT, file).then(() => { started = true; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    assert.equal(detail, file);
    assert.equal(started, false);
    agree(true);
    await request;
    assert.equal(started, true);
  });

  it('rejects when the request was refused without a question, as while a workflow runs', async () => {
    noteReplaceAnswer(Promise.resolve(true));
    listen(() => {});
    await assert.rejects(requestReplacingLoad(EVENT, new File([], 'demo.ifc')), OpenModelsKept);
  });
});
