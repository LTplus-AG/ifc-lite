/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { SiteContextWorkerRequest, SiteContextWorkerResponse } from '@/lib/site-context/site-context-job';

const posted: SiteContextWorkerResponse[] = [];
let onmessage: ((event: MessageEvent<SiteContextWorkerRequest>) => void) | null = null;

beforeEach(async () => {
  posted.length = 0;
  (globalThis as { self?: unknown }).self = {
    postMessage: (msg: SiteContextWorkerResponse) => {
      posted.push(msg);
    },
  };
  await import(`./siteContext.worker.js?t=${Date.now()}${Math.random()}`);
  onmessage = (globalThis as { self?: { onmessage?: typeof onmessage } }).self!.onmessage!;
});

afterEach(() => {
  onmessage = null;
  delete (globalThis as { self?: unknown }).self;
});

test('siteContext.worker posts an error reply when planSwissContextAtSite rejects instead of hanging', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const request: SiteContextWorkerRequest = {
      type: 'build',
      id: 7,
      request: {
        // Coordinates outside Switzerland trigger SiteContextCoverageError inside planSwissContextAtSite.
        centre: { x: 0, y: 0 },
        radius: 100,
        categories: ['terrain'],
      },
    };
    onmessage!({ data: request } as MessageEvent<SiteContextWorkerRequest>);

    const deadline = Date.now() + 5_000;
    while (posted.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(unhandled.length, 0, 'planning rejection must not escape as an unhandledRejection');
    assert.equal(posted.length, 1);
    const reply = posted[0]!;
    assert.equal(reply.type, 'error');
    assert.equal(reply.id, 7);
    if (reply.type === 'error') {
      assert.equal(reply.coverage, true);
      assert.match(reply.message, /Switzerland|coverage|outside/i);
    }
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
