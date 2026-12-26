/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Owner → room → recipient harness for the multi-model room tests (#4444).
 *
 * The owner side (`runOwnerSeed`) and the recipient side
 * (`createRoomReconstructor`) are driven for real, against a real collab
 * document, a real `MemoryBlobStore`, the real IFCX importer
 * (`parseIfcxViewerModel`) and the real model/data slices, so a test's
 * assertions are about what a joiner's store ends up holding — not about
 * which functions were called. Used by `room-reconstruct.test.ts` and the
 * multi-model room suites.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as collab from '@ifc-lite/collab';
import type { CollabSession, ModelSlotRef } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from '@ifc-lite/export';
import type { MeshData } from '@ifc-lite/geometry';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { createModelSlice, type ModelSlice } from '../store/slices/modelSlice.js';
import { createDataSlice, type DataSlice, type DataCrossSliceState } from '../store/slices/dataSlice.js';
import type { ViewerState } from '../store/index.js';
import { parseIfcxViewerModel } from '../hooks/ingest/viewerModelIngest.js';
import {
  createRoomReconstructor,
  type RoomReconstructDeps,
  type RoomReconstructState,
} from '../lib/collab/room-reconstruct.js';
import { runOwnerSeed, type CollabSeedModel, type OwnerSeedDeps } from '../lib/collab/owner-seed.js';
import type { CollabGeomApi } from '../lib/collab/geometry-sync.js';
import type { PlacementSweepApi } from '../lib/collab/placement-sweep.js';

export type RoomDoc = ReturnType<typeof collab.createCollabDoc>;

// Yjs' CJS and ESM class identities differ; update transport must use the
// exact runtime consumed by collab, rather than a second viewer dependency.
const collabResolve = createRequire(import.meta.resolve('@ifc-lite/collab'));
const runtimePath = collabResolve.resolve('yjs').replace(/dist[\\/]yjs\.cjs$/, 'dist/yjs.mjs');
export const roomYjs: {
  applyUpdate(doc: RoomDoc, update: Uint8Array): void;
  encodeStateAsUpdate(doc: RoomDoc): Uint8Array;
} = await import(pathToFileURL(runtimePath).href);

export const geomApi: CollabGeomApi = {
  createGeometry: (doc, geomId, opts) => collab.createGeometry(doc, geomId, opts),
  hasEntity: (doc, path) => collab.hasEntity(doc, path),
  addGeometryRef: (doc, path, geomId) => collab.addGeometryRef(doc, path, geomId),
  setGeometryRef: (doc, path, ref) => collab.setGeometryRef(doc, path, ref),
  getGeometryRef: (doc, path) => collab.getGeometryRef(doc, path),
  getGeometry: (doc, geomId) => collab.getGeometry(doc, geomId),
  iterEntities: (doc) => collab.iterEntities(doc),
};
export const sweepApi: PlacementSweepApi = {
  iterEntities: (doc) => collab.iterEntities(doc),
  getEntityPlacement: (doc, path) => collab.getEntityPlacement(doc, path),
  getPlacementBaseline: (doc, path) => collab.getPlacementBaseline(doc, path),
  getPlacementPoint: (doc, path) => collab.getPlacementPoint(doc, path),
  getPlacementMoveFrame: (doc, path) => collab.getPlacementMoveFrame(doc, path),
  placementMoveFrameInvalid: (doc, path) => collab.placementMoveFrameInvalid(doc, path),
};

export function fakeSession(doc: RoomDoc): CollabSession {
  return {
    doc,
    whenSynced: Promise.resolve(),
    transact: (fn: () => void) => doc.transact(fn),
  } as unknown as CollabSession;
}

/** The owner's real seed, one slot per model, phases recorded. */
export async function ownerShare(
  doc: RoomDoc,
  blobStore: collab.MemoryBlobStore,
  models: CollabSeedModel[],
  roomModels: ReadonlyMap<string, ModelSlotRef>,
  /** The viewer's own reader, for models that are loaded in its store. */
  placementPoints?: OwnerSeedDeps['placementPoints'],
) {
  const session = fakeSession(doc);
  const phases: string[] = [];
  const outcome = await runOwnerSeed({
    session,
    seed: { models },
    collab,
    geomApi,
    makeBlobStore: async () => blobStore,
    parseIfcx: () => Promise.reject(new Error('STEP seeds never re-parse')),
    roomModels,
    placementPoints,
    stampBaseline: (path, _inPlace, point) => {
      if (path) {
        const current = collab.getEntityPlacement(doc, path);
        collab.setPlacementBaseline(doc, path, current ?? { location: [0, 0, 0] });
        if (point) collab.setPlacementPoint(doc, path, point);
      }
      return path;
    },
    isCurrent: () => true,
    // No relay in this harness: nothing to confirm (the real poll is unit-tested in relay-confirm.test.ts).
    confirmRelay: async () => true,
    onPhase: (phase) => phases.push(phase),
    onProgress: () => {},
  });
  return { outcome, phases };
}

export type RoomTestState = ModelSlice &
  DataSlice &
  DataCrossSliceState & {
    collabRoomId: string | null;
    collabRoomModels: ReadonlyMap<string, ModelSlotRef>;
    mutationViews: Map<string, MutablePropertyView>;
    clearMutationView: (modelId: string) => void;
    rebuildRoomModel: (modelId: string, install: () => void) => string[];
  };

/** A recipient's store: the real model + data slices, nothing loaded. */
export function recipientState(roomId: string): { get: () => RoomTestState; state: () => RoomTestState } {
  let state: RoomTestState;
  const setState = (partial: unknown) => {
    const updates =
      typeof partial === 'function'
        ? (partial as (s: RoomTestState) => Partial<RoomTestState>)(state)
        : (partial as Partial<RoomTestState>);
    state = { ...state, ...updates };
  };
  const getState = () => state as unknown as ViewerState;
  const modelSlice = createModelSlice(
    setState as Parameters<typeof createModelSlice>[0],
    getState as Parameters<typeof createModelSlice>[1],
    undefined as unknown as Parameters<typeof createModelSlice>[2],
  );
  const dataSlice = createDataSlice(
    setState as Parameters<typeof createDataSlice>[0],
    getState as Parameters<typeof createDataSlice>[1],
    undefined as unknown as Parameters<typeof createDataSlice>[2],
  );
  state = {
    ...modelSlice,
    ...dataSlice,
    collabRoomId: roomId,
    collabRoomModels: new Map(),
    mutationViews: new Map(),
    clearMutationView: (modelId: string) => {
      const next = new Map(state.mutationViews);
      next.delete(modelId);
      state = { ...state, mutationViews: next };
    },
    // This store edits nothing; what a rebuild keeps is tested with the viewer's own (room-unsent-edits.test.ts).
    rebuildRoomModel: (modelId: string, install: () => void) => {
      state.clearMutationView(modelId);
      install();
      return [];
    },
    selectedEntityId: null,
    selectedEntityIds: new Set(),
    selectedStoreys: new Set(),
    hiddenEntities: new Set(),
    isolatedEntities: null,
    ghostExceptEntities: null,
    classFilter: null,
    pinboardEntities: new Set(),
    hierarchyBasketSelection: new Set(),
  } as unknown as RoomTestState;
  return { get: () => state, state: () => state };
}

export function joiner(
  doc: RoomDoc,
  blobStore: collab.BlobStore,
  roomId: string,
  /** `store`: rebuild into this one, as the viewer's own, in place of a small one of the test's. */
  options: { beforeParse?: (call: number) => Promise<void>; reconcile?: RoomReconstructDeps['reconcile'];
    applied?: RoomReconstructDeps['applied']; store?: { get: () => RoomTestState } } = {},
) {
  const { get } = options.store ?? recipientState(roomId);
  const store = { get, state: get };
  const notices: string[] = [];
  /** How many times the reconstruct published `collabRoomModels`. */
  const publishes = { count: 0 };
  let parseCalls = 0;
  const deps: RoomReconstructDeps = {
    roomId,
    session: fakeSession(doc),
    collab,
    geomApi,
    sweepApi,
    blobStore,
    parseIfcx: async (buffer, knownIds) => {
      parseCalls += 1;
      await options.beforeParse?.(parseCalls);
      return parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false, knownIds });
    },
    get: () => store.get() as unknown as RoomReconstructState,
    setRoomModels: (models) => {
      publishes.count += 1;
      store.get().collabRoomModels = models;
    },
    notify: (m) => notices.push(m),
    applied: options.applied ?? (() => ({ loc: new Map(), yaw: new Map() })),
    reconcile: options.reconcile ?? (() => {}),
  };
  return { reconstructor: createRoomReconstructor(deps), store, notices, publishes };
}

/**
 * The recipient's store allocates its own dense express ids in IFCX node
 * order, so the owner's `WALL_ID` means nothing there: find the wall by the
 * one identity that survives the room, its (slot-qualified) path-as-GlobalId.
 */
export function localIdOf(model: { ifcDataStore: IfcDataStore | null; maxExpressId: number }, path: string): number {
  const store = model.ifcDataStore;
  assert.ok(store);
  for (let id = 0; id <= model.maxExpressId; id++) {
    if (store.entities.getGlobalId(id) === path) return id;
  }
  throw new Error(`no entity at ${path}`);
}

export function texturePixel(mesh: MeshData): number[] {
  const tex = mesh.texture;
  assert.ok(tex, 'hydrated mesh carries its texture');
  return Array.from(tex.rgba.slice(0, 3));
}

interface FileNode { path: string; children?: Record<string, string>; attributes?: Record<string, unknown> }
/**
 * The IFCX download: every node by name, with the name of the node that holds it. By default it writes the elements,
 * with what holds each; `everything` includes the rest too.
 */
export function download(store: IfcDataStore, { everything = false } = {}): Map<string, string | undefined> {
  const { data } = JSON.parse(new Ifc5Exporter(store, null).export({ onlyTreeEntities: !everything }).content) as { data: FileNode[] };
  assert.equal(new Set(data.map((node) => node.path)).size, data.length, 'every node is written once');
  const held = data.flatMap((node) => Object.values(node.children ?? {})), paths = new Set(data.map((node) => node.path));
  assert.deepEqual(held.filter((child) => !paths.has(child)), [], 'no edge points at a node that is not there');
  assert.equal(new Set(held).size, held.length, 'nothing is held twice');
  const nameOf = new Map(data.map((node) => [node.path, node.attributes?.['bsi::ifc::prop::Name'] as string | undefined]));
  const holder = new Map(data.flatMap((node) => Object.values(node.children ?? {}).map((child) => [child, nameOf.get(node.path)] as const)));
  return new Map(data.flatMap((node) => {
    const name = nameOf.get(node.path);
    return name ? [[name, holder.get(node.path)] as const] : [];
  }));
}
