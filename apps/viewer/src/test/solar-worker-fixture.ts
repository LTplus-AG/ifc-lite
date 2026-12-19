/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createStudyHandler } from '@/workers/solar.worker';
import type { Job, Update } from '@/lib/solar-analysis/run';
import type { Study } from '@/lib/solar-analysis/types';

/**
 * Replaces the global `Worker` with one that runs the study worker's own handler in this
 * process, until the returned function restores it. The test initialises the WASM module.
 * `hold` can delay the replies of the worker with this number, counted from zero.
 */
export function installSolarWorker({ onReply, hold }: {
  onReply?: () => void; hold?: (worker: number) => Promise<void> | undefined;
} = {}): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  let started = 0;
  class InProcessSolarWorker {
    onmessage: ((event: MessageEvent<Update>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    private readonly held = hold?.(started++);
    private readonly receive = createStudyHandler(update => {
      const reply = () => {
        this.onmessage?.(new MessageEvent('message', { data: structuredClone(update) }));
        onReply?.();
      };
      if (this.held) void this.held.then(reply);
      else reply();
    }, async () => undefined as never);

    postMessage(job: Job) { void this.receive(structuredClone(job)); }
    terminate() { this.onmessage = null; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: InProcessSolarWorker });
  return () => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  };
}

/** Surroundings without buildings, which the solver accepts. */
export function emptySurroundings({ latitude, longitude }: { latitude: number; longitude: number }): NonNullable<Study['context']> {
  const heights = Array<number>(9).fill(0);
  return {
    snapshot: {
      latitude, longitude, acquired: '2026-01-01T00:00:00.000Z', osm: '{"elements":[]}', hash: 'f'.repeat(64),
      settings: { radius: 100, terrainRadius: 5000, horizonRadius: 80_000, origin: [0, 0, 0], excluded: [], overrides: {} },
      terrain: { near: { size: 3, step: 10, heights }, far: { size: 3, step: 100, heights }, elevation: 420, attribution: 'Terrain credits' },
    },
    count: 0, estimated: 0, duplicates: 0, observerHeight: 10, horizon: Array<number>(720).fill(0),
  };
}
