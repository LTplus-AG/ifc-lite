/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loading model B over model A, without closing A first, must mark the swap in
 * the transcript: expressIds from A's turns mean nothing in B (#2471).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearApiKeys, updateApiKeys } from '@/services/api-keys';
import { cleanup, click, renderCommits, type, waitFor } from '@/test/render.js';
import { PlaygroundChat } from './PlaygroundChat.js';
import { parsePlaygroundModel, type LoadedPlaygroundModel } from './playground-dispatcher.js';

const originalFetch = globalThis.fetch;
let bodies: string[] = [];

beforeEach(() => {
  bodies = [];
  updateApiKeys({ anthropicKey: 'sk-ant-test' });
  // A refused request is enough of a conversation: both turns stay in the transcript.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(typeof init?.body === 'string' ? init.body : await new Request(input, init).text());
    return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'refused' } }), {
      status: 400, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  cleanup();
  clearApiKeys();
  globalThis.fetch = originalFetch;
});

function load(filename: string): Promise<LoadedPlaygroundModel> {
  const step = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    "#1=IFCWALL('0WallA0000000000000001',$,'Wall A',$,$,$,$,$,.STANDARD.);",
    'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
  return parsePlaygroundModel(new TextEncoder().encode(step).buffer as ArrayBuffer, filename);
}

/** Send `text` and wait until its request has failed and the composer is free again. */
async function send(root: HTMLElement, text: string): Promise<void> {
  const before = bodies.length;
  const input = root.querySelector('textarea');
  assert.ok(input);
  type(input, text);
  const button = root.querySelector('button[type="submit"]');
  assert.ok(button);
  click(button);
  await waitFor(() => bodies.length > before && !input.disabled, 'the request is refused');
}

const notices = (root: HTMLElement, name: string) =>
  [...root.querySelectorAll('li')].filter((item) => item.textContent?.includes(`The loaded model changed to "${name}"`));

it('#2471 switching straight from one model to another marks the swap once, for the user and the agent', async () => {
  const [a, b] = await Promise.all([load('a.ifc'), load('b.ifc')]);
  const { container, rerender } = renderCommits(<PlaygroundChat model={a} />, () => null);
  await send(container, 'Which walls are there?');
  assert.equal(container.querySelectorAll('li').length, 2, 'the question and its failed answer');

  rerender(<PlaygroundChat model={b} />);
  assert.equal(notices(container, b.name).length, 1, 'the transcript marks where the model changed');

  await send(container, 'And now?');
  assert.ok(bodies.at(-1)?.includes('The loaded model changed to'), 'the next request tells the agent');
  assert.equal(notices(container, b.name).length, 1);
});
