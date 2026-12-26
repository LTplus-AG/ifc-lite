/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The browser database cache keeps the drop census of the parse (#14738), and
 * an entry written before it did reads as "no census", never as an empty one.
 * The real hook writes and reads a really parsed store through fake-indexeddb.
 */

import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Blob as NativeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { GeometryData } from '@ifc-lite/cache';
import { useViewerStore } from '../store/index.js';
import { fixtureModel, fixtureModels } from '../test/store-fixture.js';
import { useIfcCache, getCached, type CacheResult } from './useIfcCache.js';

const TEXT = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;
#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'W',$,$,$,$,$,$);
#11=IFCCARTESIANPOINT((0.,0.,0.));
#12=IFCNOTACLASS('x');
ENDSEC;\nEND-ISO-10303-21;\n`;
const point = { x: 0, y: 0, z: 0 };
const box = { min: point, max: point };
const GEOMETRY: GeometryData = {
  meshes: [], totalVertices: 0, totalTriangles: 0,
  coordinateInfo: { originShift: point, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
};

// The stored value must survive the database's structured clone, which happy-dom's Blob does not.
const priorBlob = globalThis.Blob;
Reflect.set(globalThis, 'Blob', NativeBlob);

const bytes = () => new TextEncoder().encode(TEXT).buffer as ArrayBuffer;
let cache: ReturnType<typeof useIfcCache>;
let root: Root;
let parsed: IfcDataStore;

function Probe(): null {
  cache = useIfcCache();
  return null;
}

async function storedEntry(): Promise<CacheResult> {
  const entry = await getCached('key');
  assert.ok(entry, 'the entry must have been written');
  return entry;
}

async function reopened(entry: CacheResult): Promise<IfcDataStore> {
  // As in useIfcLoader, which registers the primary model before it reads the cache (#14847).
  useViewerStore.setState({ ifcDataStore: null, geometryResult: null, ...fixtureModels(fixtureModel('m')) });
  await act(async () => {
    const { success } = await cache.loadFromCache(entry, 'm.ifc', 'm', undefined, bytes(), () => false);
    assert.equal(success, true, 'the cache hit must be served');
  });
  const store = useViewerStore.getState().ifcDataStore;
  assert.ok(store, 'the cache hit must publish its store');
  return store;
}

describe('the drop census of a model from the browser database cache (#14738)', () => {
  before(async () => {
    parsed = await new IfcParser().parseColumnar(bytes(), { disableWorkerScan: true });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(<Probe />));
    await act(async () => { await cache.saveToCache('key', parsed, GEOMETRY, bytes(), 'm.ifc'); });
  });
  after(async () => {
    await act(async () => root.unmount());
    useViewerStore.setState({ ifcDataStore: null, geometryResult: null, activeModelId: null, models: new Map() });
    Reflect.set(globalThis, 'Blob', priorBlob);
  });

  it('is the one of the parse', async () => {
    const { dropCensus } = await reopened(await storedEntry());
    assert.deepEqual(dropCensus?.unknownClasses.map(({ type }) => type), ['IFCNOTACLASS']);
    assert.deepEqual(dropCensus, parsed.dropCensus);
  });

  it('is absent for an entry written before the cache kept it', async () => {
    const { buffer, createdAt, sourceContentKey } = await storedEntry();
    assert.equal((await reopened({ buffer, createdAt, sourceContentKey })).dropCensus, undefined);
  });

  it('keeps ownFrame alongside the drop census', async () => {
    await act(async () => { await cache.saveToCache('key-both', parsed, GEOMETRY, bytes(), 'm.ifc', { ownFrame: true }); });
    const entry = await getCached('key-both');
    assert.ok(entry, 'the entry must have been written');
    assert.equal(entry.ownFrame, true);
    assert.deepEqual(entry.dropCensus, parsed.dropCensus);
    assert.deepEqual((await reopened(entry)).dropCensus, parsed.dropCensus);
  });
});
