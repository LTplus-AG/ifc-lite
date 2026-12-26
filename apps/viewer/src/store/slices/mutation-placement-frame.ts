/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Display-frame projection for parts whose copy-on-write split hung a new
 * `IfcLocalPlacement` below their original shared placement (#15403).
 *
 * Keeps `readEntityPosition`, `setEntityPosition`, `translateEntity`,
 * `readEntityRotation`, and `GeometryEditCard` in the entity's pre-split
 * parent axes and origin for the entire session — derived purely from the
 * original `dataStore` and current `view` with zero hidden history.
 */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
// Keep imports narrow so parent-axes stays off the heavy placement-edit bundle.
import { readPlacementAttributes } from '../../../../../packages/create/src/in-store/edit/placement-read.js';
import { asExpressIdRef } from '../../../../../packages/create/src/in-store/edit/placement-reference.js';
import { placementInAncestor, type Frame3 } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import {
  directionInLocalFrame,
  pointInLocalFrame,
  type LocalFrame3,
} from '../../../../../packages/create/src/in-store/edit/placement-ownership-frame.js';

export { directionInLocalFrame, pointInLocalFrame };

export interface HungDisplayFrame {
  readonly curLp: number;
  readonly curParent: number;
  readonly origParentLp: number | null;
  /** Frame of `curParent` expressed in `origParentLp`'s native coordinates. */
  readonly parentFrame: LocalFrame3;
  /** Frame of `curLp` expressed in `origParentLp`'s native coordinates. */
  readonly curFrame: Frame3;
}

function asLocalFrame(frame: Frame3): LocalFrame3 {
  const isIdentityAxes = Math.abs(frame.x[0] - 1) <= 1e-12 && Math.abs(frame.x[1]) <= 1e-12 && Math.abs(frame.x[2]) <= 1e-12
    && Math.abs(frame.y[0]) <= 1e-12 && Math.abs(frame.y[1] - 1) <= 1e-12 && Math.abs(frame.y[2]) <= 1e-12
    && Math.abs(frame.z[0]) <= 1e-12 && Math.abs(frame.z[1]) <= 1e-12 && Math.abs(frame.z[2] - 1) <= 1e-12;
  return { ...frame, isIdentityAxes };
}

function readSourceAttributes(dataStore: IfcDataStore, expressId: number): unknown[] | null {
  if (!dataStore.source || !dataStore.entityIndex?.byId) return null;
  // @raw-entity-enumeration-ok point lookup of entity's original pre-split placement in the immutable source file
  const ref = dataStore.entityIndex.byId.get(expressId) ?? dataStore.deferredEntityIndex?.get(expressId);
  if (!ref) return null;
  return new EntityExtractor(dataStore.source).extractEntity(ref)?.attributes ?? null;
}

/**
 * When a session split hung `expressId`'s new placement below its original
 * shared placement (directly or via later owner splits), return the frames
 * mapping between `curParent` and `origParentLp` (all in native file units).
 * Returns `null` when `expressId` is still on its original placement, was
 * created in-session, split as a sibling under `origParentLp`, or moved to an
 * unrelated placement hierarchy.
 */
export function resolveHungDisplayFrame(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor | MutablePropertyView,
  expressId: number,
  curLpOverride?: number,
): HungDisplayFrame | null {
  if (view.hasNewEntity(expressId)) return null;
  const curLp = curLpOverride ?? asExpressIdRef(readPlacementAttributes(dataStore, view, editor, expressId)?.[5]);
  if (curLp === null || !view.hasNewEntity(curLp)) return null;
  const origLp = asExpressIdRef(readSourceAttributes(dataStore, expressId)?.[5]);
  if (origLp === null || origLp === curLp) return null;
  const origLpAttrs = readPlacementAttributes(dataStore, view, editor, origLp) ?? readSourceAttributes(dataStore, origLp);
  const origParentLp = asExpressIdRef(origLpAttrs?.[0]);
  const curParent = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, curLp)?.[0]);
  if (curParent === null || curParent === origParentLp) return null;

  // Verify `curParent` sits inside a session split-hang chain terminating at `origParentLp`:
  // every intermediate LP before `origParentLp` must be `origLp` or a session-created LP.
  let p: number | null = curParent;
  const seen = new Set<number>([curLp]);
  while (p !== origParentLp) {
    if (p === null || seen.has(p)) return null;
    if (p !== origLp && !view.hasNewEntity(p)) return null;
    seen.add(p);
    p = asExpressIdRef(readPlacementAttributes(dataStore, view, editor, p)?.[0]);
  }

  const reader = {
    entity: (id: number) => {
      const attributes = readPlacementAttributes(dataStore, view, editor, id);
      const type = view.getEntityTypeMutation?.(id)?.newType
        ?? view.getNewEntity(id)?.type
        ?? dataStore.getEntity(id)?.type;
      return attributes && type ? { type, attributes } : null;
    },
  };
  const parentFrame = placementInAncestor(reader, curParent, origParentLp);
  const curFrame = placementInAncestor(reader, curLp, origParentLp);
  if (!parentFrame || !curFrame) return null;
  return { curLp, curParent, origParentLp, parentFrame: asLocalFrame(parentFrame), curFrame };
}
