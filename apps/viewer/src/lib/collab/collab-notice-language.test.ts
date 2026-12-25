/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared-room notices and the two streaming warnings that #15124 left in
 * English (#14777). Each sentence is read in German, and the English copy
 * stays for the tests that already match it.
 */

import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { registerLocale, setLocale } from '@/i18n/registry';
import { requiredModule } from '@/i18n/__tests__/required-module';
import { seedFailureMessage, missingRoomGeometryMessage } from './geometry-seed-signal.js';
import { hydrateGeometryFromRoom, type CollabGeomApi } from './geometry-sync.js';
import { applyRoomSpatialContext } from './room-spatial-context.js';
import { snapshotForRecipient } from './room-property-snapshot.js';
import { loadRoomStepSource } from './room-step-source.js';
import { attemptNewElement } from './remote-write-guard.js';
import { joiner } from '@/test/collab-room-harness.js';
import { shortWrite } from '@/lib/unbounded/opfs-storage-error.js';
import { invalidateHistoryPatch } from '@/store/slices/mutation-redo-remote-guard.js';

before(async () => {
  for (const tag of ['de', 'fr', 'it', 'ru'] as const) {
    registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
  }
});
afterEach(() => { setLocale('en'); });

it('#14777 a failed geometry share is named in the language of the moment', () => {
  const failed = {
    offered: 120, attempted: 120, seeded: 0, failed: 10, abandoned: true,
    skipped: { noPath: 0, noEntity: 0, empty: 0 },
  };
  setLocale('de');
  const german = seedFailureMessage(failed);
  assert.ok(german, 'the owner is told');
  assert.doesNotMatch(german, /Geometry upload failed|People joining/);
  setLocale('en');
  assert.match(seedFailureMessage(failed) ?? '', /Geometry upload failed: the server is refusing uploads/);
});

it('#14777 a joiner without downloaded geometry is told in the language of the moment', () => {
  setLocale('de');
  const german = missingRoomGeometryMessage({ marker: null, geometryRecords: 88, hydratedMeshes: 0 });
  assert.ok(german);
  assert.doesNotMatch(german, /could not be downloaded/);
});

it('#14777 the two streaming warnings are not the words of the worker', async () => {
  const { streamingWarningText } = await requiredModule(
    () => import('@/hooks/ingest/streaming-warning-text.js'),
    'streaming warnings resolve in the active language',
  );
  const framed = await import('@/lib/unbounded/unbounded-framed-tiles.js') as {
    FramedLookupError?: new (cause: unknown) => Error;
  };
  assert.ok(framed.FramedLookupError, 'FramedLookupError tags tile lookup failures');
  const stored = shortWrite('OPFS short write for blocks.bin', 1, 4);
  const quota = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  const gone = shortWrite('OPFS short write for blocks.bin', -4, 4);
  const lookup = new framed.FramedLookupError(new Error('NotReadableError: worker said no'));
  setLocale('de');
  const deStored = streamingWarningText(stored);
  const deQuota = streamingWarningText(quota);
  const deGone = streamingWarningText(gone);
  const deLookup = streamingWarningText(lookup);
  assert.match(deStored, /konnte nicht gespeichert werden/);
  assert.doesNotMatch(deStored, /OPFS short write|could not be stored/);
  assert.match(deQuota, /konnte nicht gespeichert werden/);
  assert.doesNotMatch(deQuota, /quota has been exceeded|could not be stored/);
  assert.match(deGone, /Arbeitsdateien dieses großen IFC-Modells nicht mehr lesen/);
  assert.doesNotMatch(deGone, /OPFS short write|Speicherplatz freigeben|working files/);
  assert.match(deLookup, /konnten nicht nachgeschlagen werden/);
  assert.doesNotMatch(deLookup, /worker said no|NotReadableError|could not be looked up/);
  setLocale('en');
  assert.match(streamingWarningText(stored), /could not be stored/);
  assert.match(streamingWarningText(quota), /could not be stored/);
  assert.match(streamingWarningText(gone), /can no longer read the working files/);
  assert.match(streamingWarningText(lookup), /could not be looked up/);
});

it('#14777 the relay confirmation notice follows the language', async () => {
  const ownerSeed = await import('./owner-seed.js') as { relayUnconfirmedMessage?: () => string };
  assert.ok(ownerSeed.relayUnconfirmedMessage, 'relay confirmation notice resolves dynamically');
  setLocale('de');
  assert.doesNotMatch(ownerSeed.relayUnconfirmedMessage(), /has not confirmed/);
});

it('#14777 failed surface hydration notices follow the active language', async () => {
  const doc = collab.createCollabDoc();
  const path = collab.guidToPath('0aBcDeFgHiJkLmNoPqRsT1');
  collab.seedFromStep(doc, { entities: [{ guid: '0aBcDeFgHiJkLmNoPqRsT1', ifcClass: 'IfcWall' }] });
  collab.createGeometry(doc, 'missing-blob', { type: 'mesh', source: 'mesh-blob', blobHash: 'missing-blob' });
  collab.addGeometryRef(doc, path, 'missing-blob');
  const session = { doc, transact: (fn: () => void) => doc.transact(fn) } as collab.CollabSession;
  const store = new collab.MemoryBlobStore();
  const api: CollabGeomApi = collab;
  const notices: string[] = [];
  setLocale('de');
  await hydrateGeometryFromRoom(api, session, store, undefined, { onFailure: (msg) => notices.push(msg) });
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0], /shared surface|Reconnect to retry/);
  setLocale('en');
  const enNotices: string[] = [];
  await hydrateGeometryFromRoom(api, session, store, undefined, { onFailure: (msg) => enNotices.push(msg) });
  assert.match(enNotices[0] ?? '', /shared surface.*Reconnect to retry/);
  doc.destroy();
});

it('#14777 spatial context notices and fallbacks follow the active language', () => {
  const notices: string[] = [];
  const payload: Parameters<typeof applyRoomSpatialContext>[0] = {
    dataStore: {} as never,
    geometryResult: {} as never,
    schemaVersion: 'IFC4',
  };
  const slot = (spatialContext: Record<string, unknown>) => ({
    slotId: 'm0',
    name: 'A',
    order: 0,
    legacy: false,
    pathPrefix: '/m0',
    spatialContext,
  });
  setLocale('de');
  applyRoomSpatialContext(payload, slot({ version: 99 }), (msg) => notices.push(msg));
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0], /invalid or unsupported spatial metadata/);

  const badContext = { version: 1, georeferencing: null, lengthUnitScale: 1, coordinateInfo: undefined };
  Object.defineProperty(badContext, 'georeferencing', {
    get() { throw new Error('raw english runtime failure'); },
    enumerable: true,
  });
  const fallbackNotices: string[] = [];
  applyRoomSpatialContext(payload, slot(badContext), (msg) => fallbackNotices.push(msg));
  assert.equal(fallbackNotices.length, 1);
  assert.match(fallbackNotices[0], /Raumangaben des gemeinsamen Modells konnten nicht übernommen werden/);
  assert.doesNotMatch(fallbackNotices[0], /raw english runtime failure|Spatial metadata/);
});

it('#14777 portable source load failures and rejected room properties follow the active language', async () => {
  setLocale('de');
  const failingStore: collab.BlobStore = {
    hashBytes: collab.fnv128,
    put: async () => { throw new Error('unused'); },
    get: async () => { throw new Error('relay offline'); },
    has: async () => true,
    delete: async () => false,
    list: async () => [],
  };
  await assert.rejects(
    loadRoomStepSource(failingStore, 'a'.repeat(32)),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /unavailable after|Last error:/);
      assert.match(error.message, /Letzter Fehler: relay offline/);
      return true;
    },
  );

  // Unexpected parser/archive error during room-reconstruct attach is not shown in raw English.
  const doc = collab.createCollabDoc();
  const badZip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const blobs = new collab.MemoryBlobStore();
  const { hash } = await blobs.put(badZip);
  doc.getMap('models').set('m0', { name: 'broken.ifc', order: 0, stepSourceBlobHash: hash, stepSourceFormat: 'ifczip' });
  const guest = joiner(doc, blobs, 'r-lang');
  await guest.reconstructor.reconstruct();
  guest.reconstructor.teardown();
  doc.destroy();
  assert.ok(guest.notices.length >= 1, 'corrupt portable source notifies the recipient');
  assert.match(guest.notices[0], /portable IFC-Quelle des Raums konnte nicht geladen werden/);

  const rejected: string[] = [];
  snapshotForRecipient({
    header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
    imports: [],
    schemas: {},
    data: [{
      path: '/m0/wall',
      attributes: {
        'bsi::ifc::v5a::prop::Pset_WallCommon::ThermalTransmittance': {
          type: 'IfcThermalTransmittanceMeasure',
          value: 'invalid',
        },
      },
    }],
  }, (msg) => rejected.push(msg));
  assert.equal(rejected.length, 1);
  assert.doesNotMatch(rejected[0], /Rejected room property/);

  const patch = invalidateHistoryPatch(
    new Map([['m1', [{ id: 'u1', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'm1', entityId: 1, attributeName: 'Name', oldValue: 'A', newValue: 'B' }]]]),
    new Map(),
    new Map(),
    new Map(),
    'm1',
    1,
  );
  assert.ok(patch.collabGeometryNotice);
  assert.doesNotMatch(patch.collabGeometryNotice, /A collaborator changed an element/);

  const newElemNotices: string[] = [];
  attemptNewElement({ onRejectedWrite: (reason) => newElemNotices.push(reason) }, '/m0/wall', () => {
    throw new Error('boom');
  });
  assert.match(newElemNotices[0] ?? '', /^neues Bauteil \/m0\/wall: boom$/);
});
