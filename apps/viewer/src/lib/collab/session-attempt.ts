/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One `startCollab` call: the per-attempt token and everything that join
 * wires up (doc helpers, render bookkeeping, blob store, cleanups, session).
 *
 * `startCollab` awaits a dozen times between "the user asked to join" and
 * "the session is live", and the user can Leave and rejoin the SAME room in
 * any of those gaps. A room id cannot tell the two joins apart, so a stale
 * continuation used to pass every `collabRoomId === roomId` re-check, wire
 * its listeners into the module-level slots the live join was using, and
 * commit a second session. Each join now owns one `CollabAttempt`:
 * `attempt.live` is the only currency check, a retired attempt can only
 * touch its own object, and anything it registers after retirement is torn
 * down on the spot.
 */

import type { CollabSession, LocalPlacement, PlacementMoveFrame } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { AnnotationDocApi } from './annotation-sync';
import type { createSharedBlobStore } from './blob-store';
import type { CollabGeomApi } from './geometry-sync';
import type { CollabDocApi } from './mutation-bridge';
import type { RoomTreeApi } from './room-tree-moves';

type CollabModule = typeof import('@ifc-lite/collab');
type CollabDoc = CollabSession['doc'];
export type SharedBlobStore = Awaited<ReturnType<typeof createSharedBlobStore>>;

/** Placement (move/rotate) helpers captured from the lazy-loaded runtime. */
export interface PlacementApi {
  getEntityPlacement: (doc: CollabDoc, path: string) => LocalPlacement | null;
  setEntityPlacement: (doc: CollabDoc, path: string, p: LocalPlacement) => void;
  getPlacementBaseline: (doc: CollabDoc, path: string) => LocalPlacement | null;
  setPlacementBaseline: (doc: CollabDoc, path: string, p: LocalPlacement) => void;
  getPlacementPoint: (doc: CollabDoc, path: string) => [number, number, number] | null;
  setPlacementPoint: (doc: CollabDoc, path: string, point: readonly [number, number, number]) => void;
  getPlacementMoveFrame?: (doc: CollabDoc, path: string, options?: { includeInvalid?: boolean }) => PlacementMoveFrame | null;
  placementMoveFrameInvalid?: (doc: CollabDoc, path: string) => 'unknown' | 'turned' | 'plain' | false;
  setPlacementMoveFrame?: (doc: CollabDoc, path: string, carrierYaw: number, framedMove?: readonly [number, number, number] | null) => boolean;
  clearPlacementMoveFrame?: (doc: CollabDoc, path: string) => void;
}

/** Doc helpers captured from the lazy-loaded collab runtime. */
export interface CollabAttemptApis {
  /** Mutation mirror helpers, so synchronous actions can write without re-importing. */
  doc: CollabDocApi;
  placement: PlacementApi;
  /** Annotation (markup) CRDT helpers for the sync bridge. */
  annotation: AnnotationDocApi;
  /** Geometry helpers, so a local create can push its mesh blob into the room. */
  geom: CollabGeomApi;
  /** Where an element hangs in the room's tree. */
  tree: RoomTreeApi;
}

export function collabAttemptApis(collab: CollabModule): CollabAttemptApis {
  return {
    doc: {
      hasEntity: collab.hasEntity,
      setPropertyValue: collab.setPropertyValue,
      deletePropertyValue: collab.deletePropertyValue,
      setAttribute: collab.setAttribute,
      deleteAttribute: collab.deleteAttribute,
      setEntityPlacement: collab.setEntityPlacement,
      deleteEntity: collab.deleteEntity,
      createEntity: (doc, path, options) => {
        collab.createEntity(doc, path, options);
      },
      XFORMOP_KEY: collab.USD_XFORMOP,
      placementFromXformOp: (value) => {
        const xform = value as { transform?: number[][] } | undefined;
        if (!xform || !Array.isArray(xform.transform)) return null;
        return collab.matrixToPlacement(xform.transform);
      },
      PROPERTY_TYPE_NAMES: collab.PROPERTY_TYPE_NAMES,
    },
    tree: { setChild: collab.setChild, removeChild: collab.removeChild },
    placement: {
      getEntityPlacement: collab.getEntityPlacement,
      setEntityPlacement: collab.setEntityPlacement,
      getPlacementBaseline: collab.getPlacementBaseline,
      setPlacementBaseline: collab.setPlacementBaseline,
      getPlacementPoint: collab.getPlacementPoint,
      setPlacementPoint: collab.setPlacementPoint,
      getPlacementMoveFrame: collab.getPlacementMoveFrame,
      placementMoveFrameInvalid: collab.placementMoveFrameInvalid,
      setPlacementMoveFrame: collab.setPlacementMoveFrame,
      clearPlacementMoveFrame: collab.clearPlacementMoveFrame,
    },
    annotation: {
      annotationsMap: (doc) => collab.annotationsMap(doc),
      createAnnotation: (doc, id, fields) => collab.createAnnotation(doc, id, fields),
      deleteAnnotation: (doc, id) => collab.deleteAnnotation(doc, id),
      iterAnnotations: (doc) => collab.iterAnnotations(doc),
    },
    geom: {
      createGeometry: (doc, geomId, opts) => collab.createGeometry(doc, geomId, opts),
      hasEntity: (doc, path) => collab.hasEntity(doc, path),
      addGeometryRef: (doc, path, geomId) => collab.addGeometryRef(doc, path, geomId),
      setGeometryRef: (doc, path, ref) => collab.setGeometryRef(doc, path, ref),
      getGeometryRef: (doc, path) => collab.getGeometryRef(doc, path),
      getGeometry: (doc, geomId) => collab.getGeometry(doc, geomId),
      iterEntities: (doc) => collab.iterEntities(doc),
    },
  };
}

function runCleanup(cleanup: () => void): void {
  try {
    cleanup();
  } catch (err) {
    console.error('[collab] session cleanup failed:', err);
  }
}

/** Cumulative room placement applied to a model's own IFC file (model axes, Y-up). */
export interface FilePlacement {
  /** Framed total currently in the IFC file at `carrierYaw` (model axes, Y-up). */
  move: [number, number, number];
  /** Plain unrotated room total corresponding to what is in the file (model axes, Y-up). */
  plainMove?: [number, number, number];
  yaw: number;
  /** Ancestor carrier yaw (radians, model +Z CCW) in the file when `move` was written (#14913). */
  carrierYaw?: number;
  /** Monotonic count of yaw writes to this entity in the owner's file (#14913). */
  turnCount?: number;
  /** Sum of ancestor `turnCount` values when this entity was last synced into the owner's file (#14913). */
  ancestorTurnCount?: number;
  /** Yjs `xformClock` of the last `placementMoveFrame` note whose state this file entry already incorporated (#14913). */
  seenNoteClock?: readonly [number, number];
}

/**
 * Per-room placement totals kept with a loaded `IfcDataStore` (keyed by local
 * `entityId`) so stopping and restarting the same room on the same open model
 * does not replay already-applied file or screen moves (#14949).
 */
export interface StoreRoomPlacements {
  file: Map<number, FilePlacement>;
  loc: Map<number, [number, number, number]>;
  yaw: Map<number, number>;
}

/** Snapshot of file placements captured when a remesh reads the IFC store. */
export type BakedFilePlacement = (roomId: string, entityId: number) => FilePlacement;

const ZERO_FILE_PLACEMENT: FilePlacement = { move: [0, 0, 0], yaw: 0 };
const rememberedByStore = new WeakMap<IfcDataStore, Map<string, StoreRoomPlacements>>();

/**
 * Snapshot what room moves are currently in `store`'s file for `entityIds` so
 * a remesh worker finishing later strips only the moves actually serialized
 * into its input, not peer moves that arrived while it ran (#14949).
 */
function cloneFilePlacement(entry: FilePlacement): FilePlacement {
  return {
    move: [...entry.move],
    ...(entry.plainMove ? { plainMove: [...entry.plainMove] } : {}),
    yaw: entry.yaw,
    ...(entry.carrierYaw !== undefined ? { carrierYaw: entry.carrierYaw } : {}),
  };
}

export function snapshotFilePlacements(
  store: IfcDataStore,
  entityIds: Iterable<number>,
): BakedFilePlacement {
  const rooms = rememberedByStore.get(store);
  if (!rooms || rooms.size === 0) return () => ({ move: [0, 0, 0], plainMove: [0, 0, 0], yaw: 0 });
  const ids = [...entityIds];
  const captured = new Map<string, Map<number, FilePlacement>>();
  for (const [roomId, entry] of rooms) {
    const map = new Map<number, FilePlacement>();
    for (const id of ids) {
      const current = entry.file.get(id);
      if (current) map.set(id, cloneFilePlacement(current));
    }
    if (map.size > 0) captured.set(roomId, map);
  }
  return (roomId, entityId) => {
    const found = captured.get(roomId)?.get(entityId);
    return found ? cloneFilePlacement(found) : { move: [...ZERO_FILE_PLACEMENT.move], plainMove: [0, 0, 0], yaw: 0 };
  };
}

export class CollabAttempt {
  /**
   * Renderer-frame translation (Y-up) currently baked into each entity's live
   * mesh, RELATIVE to its baked baseline, for reconstructed room stores
   * without an IFC file of their own. Keyed by federation GLOBAL id
   * (`toGlobalIdFromModels`). Models with their own file keep their totals on
   * `placementsFor(store)` so restarting the same room preserves them (#14949).
   */
  readonly placementAppliedLoc = new Map<number, [number, number, number]>();
  /** Companion to `placementAppliedLoc`: renderer-frame yaw (radians). */
  readonly placementAppliedYaw = new Map<number, number>();
  /** The names of the elements (keyed by globalId) whose placement by others is not in that file. */
  readonly placementLeftOut = new Map<number, string>();
  /** How many shapes were sent for each entity path. Uploads can end in another order: only the newest is published. */
  private readonly shapesSent = new Map<string, number>();
  apis: CollabAttemptApis | null = null;
  private sessionRef: CollabSession | null = null;
  private retired = false;
  private readonly cleanups: (() => void)[] = [];
  private blobStoreFactory: (() => Promise<SharedBlobStore>) | null = null;
  private blobStorePromise: Promise<SharedBlobStore> | null = null;

  constructor(readonly roomId: string) {}

  /** File and screen placement totals for a model's live store in this room, surviving same-room restarts. */
  placementsFor(store: IfcDataStore): StoreRoomPlacements {
    let rooms = rememberedByStore.get(store);
    if (!rooms) rememberedByStore.set(store, rooms = new Map());
    let entry = rooms.get(this.roomId);
    if (!entry) rooms.set(this.roomId, entry = { file: new Map(), loc: new Map(), yaw: new Map() });
    return entry;
  }

  /** False once a Leave, a failed start, or a newer join retired this attempt. */
  get live(): boolean {
    return !this.retired;
  }

  get session(): CollabSession | null {
    return this.sessionRef;
  }

  /**
   * Take ownership of the session this attempt created. A retired attempt
   * disposes it on the spot and answers false: nothing still tracks it.
   */
  adopt(session: CollabSession): boolean {
    if (this.retired) {
      runCleanup(() => session.dispose());
      return false;
    }
    this.sessionRef = session;
    return true;
  }

  /** Note that a shape is sent for `path`. The answer tells whether a newer one was sent since. */
  sendShape(path: string): () => boolean {
    const number = (this.shapesSent.get(path) ?? 0) + 1;
    this.shapesSent.set(path, number);
    return () => this.shapesSent.get(path) !== number;
  }

  /** Run `cleanup` when this attempt retires — at once if it already has. */
  onRetire(cleanup: () => void): void {
    if (this.retired) runCleanup(cleanup);
    else this.cleanups.push(cleanup);
  }

  setBlobStoreFactory(factory: () => Promise<SharedBlobStore>): void {
    this.blobStoreFactory = factory;
    this.blobStorePromise = null;
  }

  hasBlobStore(): boolean {
    return this.blobStoreFactory !== null;
  }

  /** This attempt's shared blob store, created once on first use. */
  blobStore(): Promise<SharedBlobStore> {
    const factory = this.blobStoreFactory;
    if (!factory) return Promise.reject(new Error('[collab] no blob store for this session'));
    if (!this.blobStorePromise) {
      const created = factory();
      this.blobStorePromise = created;
      // A failed creation must not be cached: the next push retries.
      created.catch(() => {
        if (this.blobStorePromise === created) this.blobStorePromise = null;
      });
    }
    return this.blobStorePromise;
  }

  /** Tear down everything this attempt wired, then its session. Idempotent. */
  retire(): void {
    if (this.retired) return;
    this.retired = true;
    if (liveAttempt === this) liveAttempt = null;
    for (const cleanup of this.cleanups.splice(0).reverse()) runCleanup(cleanup);
    const session = this.sessionRef;
    if (session) runCleanup(() => session.dispose());
    this.apis = null;
    this.blobStoreFactory = null;
    this.blobStorePromise = null;
  }
}

let liveAttempt: CollabAttempt | null = null;

/** Start a new join attempt, retiring whichever one was live. */
export function beginCollabAttempt(roomId: string): CollabAttempt {
  liveAttempt?.retire();
  const attempt = new CollabAttempt(roomId);
  liveAttempt = attempt;
  return attempt;
}

/** The attempt the store's collab state belongs to, if any. */
export function liveCollabAttempt(): CollabAttempt | null {
  return liveAttempt;
}
