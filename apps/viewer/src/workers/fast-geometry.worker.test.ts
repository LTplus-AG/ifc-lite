/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The fast-path worker's own side: the pool's entity index leaves it as one message, or not at all. */

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeometryProcessor } from '@ifc-lite/geometry';

const COLUMNS = [Uint32Array.from([1]), Uint32Array.from([10]), Uint32Array.from([20])] as const;
const TYPES = Uint16Array.from([0]);
const FILE = new Blob(['ISO-10303-21;']);

interface Scope { onmessage: ((event: { data: unknown }) => Promise<void>) | null; postMessage(message: unknown): void }

describe('fast-geometry.worker entity index', () => {
  const previousSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  let posted: Array<{ type?: string }> = [];
  const scope: Scope = { onmessage: null, postMessage: (message) => { posted.push(message as { type?: string }); } };
  const settings = new GeometryProcessor().meshingSettings();
  const run = () => scope.onmessage?.({ data: { type: 'run', file: FILE, settings } });

  before(async () => {
    Object.defineProperty(globalThis, 'self', { value: scope, configurable: true, writable: true });
    await import('./fast-geometry.worker.js');
  });
  after(() => {
    if (previousSelf) Object.defineProperty(globalThis, 'self', previousSelf);
    else Reflect.deleteProperty(globalThis, 'self');
  });
  beforeEach(() => { posted = []; });

  it('posts the index with every field before the geometry that follows it', async (t) => {
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', () => {});
    t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
      ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
    ) {
      options?.onEntityIndex?.(...COLUMNS, 3, 1, TYPES, ['IFCWALL']);
      yield { type: 'model-open' as const, modelID: 0 };
    });

    await run();

    assert.deepEqual(posted, [
      { type: 'entity-index', index: {
        ids: COLUMNS[0], starts: COLUMNS[1], lengths: COLUMNS[2], oversizedIdCount: 3, malformedRecordCount: 1, typeIndices: TYPES, typeStrings: ['IFCWALL'],
      } },
      { type: 'event', event: { type: 'model-open', modelID: 0 } },
      { type: 'end' },
    ]);
  });

  it('posts no index once the run is cancelled', async (t) => {
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'enableGeometryHashes', () => {});
    t.mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (
      ...[, options]: Parameters<GeometryProcessor['processAdaptive']>
    ) {
      await scope.onmessage?.({ data: { type: 'cancel' } });
      options?.onEntityIndex?.(...COLUMNS);
      yield { type: 'model-open' as const, modelID: 0 };
    });

    await run();

    assert.deepEqual(posted, []);
  });
});
