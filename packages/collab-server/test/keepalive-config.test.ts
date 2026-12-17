/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `keepaliveIntervalMs` is validated at startup: a period that cannot clear
 * the client's 30 s watchdog with margin (over 25 s), or one `setInterval`
 * would coerce to ~1 ms (0, negative, non-finite), refuses to start instead
 * of looking configured while connections drop (the ceiling came with #2793).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCollabServer, type CollabServerHandle } from '../src/server.js';
import { MemoryPersistence } from '../src/persistence.js';

let handle: CollabServerHandle | null = null;
afterEach(async () => {
  await handle?.stop();
  handle = null;
});

const start = (keepaliveIntervalMs: number) =>
  startCollabServer({ port: 0, persistence: new MemoryPersistence(), keepaliveIntervalMs });

describe('startCollabServer keepaliveIntervalMs', () => {
  it('starts with the 25 s ceiling itself', async () => {
    handle = await start(25_000);
    expect(handle.url).toMatch(/^ws:\/\//);
  });

  it.each([25_001, 0, -1, Number.NaN])('refuses %d without leaving an expiry sweep (#13796)', async (ms) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      // Keep any server that does start (a regression) so afterEach stops it.
      const started = start(ms).then((h) => (handle = h));
      await expect(started).rejects.toThrow(/keepaliveIntervalMs must be a finite number in \(0, 25000\]/);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
