/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the recorded version 2 transcripts against `fakeViewer` over a
 * real port, so the fake answers exactly as the real viewer does (the
 * viewer's own tests replay the same files against its bridge).
 */

import { describe, expect, it } from 'vitest';
import type { PortLike } from '../src/index.js';
import { fakeViewer, mismatch } from '../src/testing/index.js';
import { transcripts } from './helpers.js';

const ORIGIN = 'https://viewer.example';

describe('transcripts replayed against fakeViewer', () => {
  for (const transcript of transcripts().filter((t) => t.version === 2)) {
    it(transcript.name, async () => {
      const viewer = fakeViewer({ origin: ORIGIN, handlers: { 'apply-clash-decisions': (list) => ({ written: list.length }) } });
      const channel = new MessageChannel() as unknown as { port1: PortLike; port2: PortLike };
      const inbox: unknown[] = [];
      channel.port1.onmessage = ({ data }) => { inbox.push(data); };
      let read = 0;
      for (const [i, step] of transcript.steps.entries()) {
        if (step.from === 'host') {
          if (step.via === 'window') viewer.window.postMessage(step.message, ORIGIN, [channel.port2]);
          else channel.port1.postMessage(step.message);
          continue;
        }
        for (let n = 0; n < 100 && inbox.length <= read; n++) await new Promise((r) => setTimeout(r, 5));
        expect(mismatch(step.message, inbox[read++]), `step ${i}`).toBeNull();
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(inbox.slice(read), 'nothing more was sent').toEqual([]);
      channel.port1.close();
    });
  }
});
