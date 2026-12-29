/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Eager outbound entity-create and placement-read helpers extracted from
 * `collabSlice.mirrors.ts`.
 *
 * Neither helper requires the lazy `collab-session-runtime` bundle for its
 * synchronous work: `runMirrorEntityCreate` only reads `getRuntime()` inside
 * its optional async mesh-blob upload, and `readRoomEntityPlacement` reads
 * directly from `apis.placement`. Keeping them here lets `collabSlice.mirrors`
 * stay off the eager startup bundle without gating either action on runtime
 * hydration.
 */

import { hostedRecordMeta } from '@/lib/collab/room-hosted';
import type { CollabSession, LocalPlacement } from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { pathForEntity, pathForGuid, registerEntityPath, unregisterEntityPath } from '@/lib/collab/entity-paths';
import type { Vec3 } from '@/lib/collab/placement-point';
import type { CollabAttempt, CollabAttemptApis } from '@/lib/collab/session-attempt';
import type { CollabSessionRuntime } from './collabSlice.types.js';
import { collabNotice } from '@/lib/collab/collab-notices';

export function reportUnpublishedRoomEdit(
  setNotice: ((message: string) => void) | undefined,
  modelId: string,
  entityId: number,
  kind: string,
): boolean {
  console.warn(`[collab] ${kind} edit on ${modelId}#${entityId} could not be published to the room`);
  setNotice?.(collabNotice.editNotShared());
  return false;
}

/** Normalize a builder's STEP-uppercase type ('IFCWALL') to IFC case ('IfcWall'). */
function normalizeIfcClass(stepType: string): string {
  const known = canonicalEntityType(stepType);
  if (known !== known.toUpperCase()) return known;
  if (!stepType.toUpperCase().startsWith('IFC')) return stepType;
  const rest = stepType.slice(3);
  return `Ifc${rest.charAt(0).toUpperCase()}${rest.slice(1).toLowerCase()}`;
}

/** The entity's live placement, else its baseline, else the origin. The result
 *  is returned as stored, so a placement without a `refDirection` yields
 *  `refDirection: undefined` from translate rather than a defaulted +X. */
export function currentPlacement(
  placementApi: CollabAttemptApis['placement'],
  session: CollabSession,
  path: NonNullable<ReturnType<typeof pathForEntity>>,
): LocalPlacement {
  return placementApi.getEntityPlacement(session.doc, path) ??
    placementApi.getPlacementBaseline(session.doc, path) ?? { location: [0, 0, 0] };
}

export function readRoomEntityPlacement(
  session: CollabSession,
  store: IfcDataStore,
  apis: CollabAttemptApis,
  entityId: number,
): LocalPlacement | null {
  const { doc: docApi, placement: placementApi } = apis;
  const path = pathForEntity(store, entityId);
  if (!path || !docApi.hasEntity(session.doc, path)) return null;
  return currentPlacement(placementApi, session, path);
}

export function runMirrorEntityCreate(params: {
  session: CollabSession;
  store: IfcDataStore;
  attempt: CollabAttempt;
  apis: CollabAttemptApis;
  getRuntime: () => CollabSessionRuntime | null;
  setGeometryNotice: (message: string) => void;
  entityId: number;
  ifcType: string;
  guid: string | null;
  mesh: MeshData | null;
  /** Where its own placement stands. */
  point?: Vec3 | null;
  initialAttributes?: Record<string, unknown>;
  sourceExpressId?: number;
  host?: import('@/lib/collab/room-hosted').WallDependency;
}): void {
  const {
    session, store, attempt, apis, getRuntime, setGeometryNotice,
    entityId, ifcType, guid, mesh, point, initialAttributes, sourceExpressId,
  } = params;
  // Register the overlay identity before publication; roll it back if create fails.
  const existingPath = pathForEntity(store, entityId);
  const path = existingPath ?? (guid ? pathForGuid(store, guid) : null);
  if (!path) {
    reportUnpublishedRoomEdit(setGeometryNotice, 'room', entityId, 'create');
    return;
  }
  const generatedPath = !existingPath;
  const ifcClass = normalizeIfcClass(ifcType);
  const api = apis.doc;
  if (generatedPath) registerEntityPath(store, entityId, path);
  try {
    session.transact(() => api.createEntity(session.doc, path, {
      ifcClass,
      attributes: { 'bsi::ifc::class': { code: ifcClass }, ...initialAttributes },
      ...(sourceExpressId === undefined
        ? store.sharedFile ? { meta: { 'ifc-lite::stepRecord': 1, ...hostedRecordMeta(params.host, path) } } : {}
        : { meta: { 'ifc-lite::sourceExpressId': sourceExpressId } }),
    }));
  } catch (error) {
    if (generatedPath) unregisterEntityPath(store, entityId);
    throw error;
  }
  // The mesh blob is baked at the element's world position → identity baseline.
  apis.placement.setPlacementBaseline(session.doc, path, { location: [0, 0, 0] });
  if (point) apis.placement.setPlacementPoint(session.doc, path, point);
  if (mesh && attempt.hasBlobStore()) {
    const geom = apis.geom, superseded = attempt.sendShape(path);
    void (async () => {
      try {
        const blobStore = await attempt.blobStore();
        const rt = getRuntime();
        if (!attempt.live || !rt) return;
        const report = await rt.seedGeometryToRoom(geom, session, blobStore, [mesh], () => path, { superseded });
        if (!attempt.live || superseded()) return;
        if (report.seeded === 0) {
          console.error('[collab] mirror create geometry failed:', report);
          setGeometryNotice(collabNotice.newElementNotShared());
        }
      } catch (err) {
        if (!attempt.live || superseded()) return;
        console.error('[collab] mirror create geometry failed:', err);
        setGeometryNotice(collabNotice.newElementNotShared());
      }
    })();
  }
}
