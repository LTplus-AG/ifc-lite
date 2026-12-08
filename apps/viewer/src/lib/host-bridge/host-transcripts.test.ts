/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the recorded transcripts of `@ifc-lite/host-protocol` against the
 * real bridge and the real handle calls: the host's messages go in, and the
 * viewer must send exactly the recorded messages back, nothing more. Host
 * code replays the same files against `fakeViewer` and `connectViewer`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PortLike } from '@ifc-lite/host-protocol';
import { mismatch, type Transcript } from '@ifc-lite/host-protocol/testing';
import { useViewerStore } from '@/store';
import { applyView, captureView, onViewSaved, resetHostViewsForTests } from '@/lib/host-view/host-view-bridge';
import { onClashRunComplete } from '@/lib/clash/host-run-listeners';
import { onClashDecision, resetClashDecisionsForTests } from '@/lib/clash/host-decisions';
import { applyClashDecisions } from '@/lib/clash/host-decisions-apply';
import { startHostBridge, type BridgeEnvironment } from './post-message-bridge';

const HOST = 'https://host.example';
const DIR = fileURLToPath(new URL('../../../../../packages/host-protocol/transcripts/', import.meta.url));
const handle = { applyView, captureView, onViewSaved, onClashRunComplete, onClashDecision, applyClashDecisions };
const TRANSCRIPTS = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(DIR + f, 'utf8')) as Transcript);

let posted: unknown[];
/** Every port a test opened; an open MessagePort keeps Node's event loop (and the test file) alive. */
const opened: Array<{ close(): void }> = [];
let deliver: (event: { origin: string; source: unknown; data: unknown; ports?: readonly PortLike[] }) => void;
let stop: () => void = () => {};
const parent = { postMessage: (message: unknown) => { posted.push(message); } };
const env: BridgeEnvironment = { target: parent, listen: (listener) => { deliver = listener; return () => {}; } };

beforeEach(() => {
  posted = [];
  resetHostViewsForTests();
  useViewerStore.setState({ models: new Map(), clashReviews: new Map(), clashResult: null });
});
afterEach(() => { for (const port of opened.splice(0)) port.close(); stop(); stop = () => {}; resetHostViewsForTests(); resetClashDecisionsForTests(); });

describe('recorded host transcripts, replayed against the real bridge', () => {
  it('finds the transcripts', () => { assert.ok(TRANSCRIPTS.length >= 4, DIR); });

  for (const transcript of TRANSCRIPTS) {
    it(`${transcript.name}: ${transcript.description}`, async () => {
      const { port1, port2 } = new MessageChannel();
      opened.push(port1, port2);
      const onPort: unknown[] = [];
      port1.onmessage = (event) => { onPort.push(event.data); };
      stop = startHostBridge({ origin: HOST }, handle, undefined, () => null, env);
      // The viewer's `ready` is posted at start; a version 2 transcript begins after it.
      const windowOut = transcript.version === 1 ? posted : posted.slice(1);
      let windowRead = transcript.version === 1 ? 0 : 1;
      let portRead = 0;
      for (const [i, step] of transcript.steps.entries()) {
        if (step.from === 'host') {
          if (step.via === 'window') deliver({ origin: HOST, source: parent, data: step.message, ...(transcript.version === 2 ? { ports: [port2 as unknown as PortLike] } : {}) });
          else port1.postMessage(step.message);
          continue;
        }
        const inbox = step.via === 'window' ? posted : onPort;
        const at = step.via === 'window' ? windowRead++ : portRead++;
        for (let n = 0; n < 200 && inbox.length <= at; n++) await new Promise((r) => setTimeout(r, 5));
        assert.equal(mismatch(step.message, inbox[at]), null, `step ${i}`);
      }
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(posted.slice(windowRead), [], 'nothing more on the window');
      assert.deepEqual(onPort.slice(portRead), [], 'nothing more on the port');
      void windowOut;
      port1.close();
    });
  }
});
