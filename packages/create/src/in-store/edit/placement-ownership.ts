/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copy-on-write ownership for IFC placement chains (#15403).
 *
 * Clones only the shared records along
 * `IfcProduct → IfcLocalPlacement → IfcAxis2Placement(3D|2D) → Point / Direction`
 * before the caller writes, using both live and historical referencers so
 * undoing a sibling move never exposes another sibling's edit on a shared
 * record. All ownership and format checks run before any write.
 */

import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import {
  directionInLocalFrame,
  extractLocalFrame,
  hasVerticalZAxis,
  pointInLocalFrame,
} from './placement-ownership-frame.js';
import { createOwnedDescendantsLookup } from './placement-ownership-graph.js';
import { readPlacementAttributes } from './placement-read.js';
import { asExpressIdRef } from './placement-reference.js';
import { prefetchHolders } from './record-holder-classes.js';
import {
  hasOtherHistoricalReferencer,
  hasSourceIndex,
  historicalDirectPlacementUsers,
  historicalReferencers,
  isKnownNonProductType,
  isObjectPlacementType,
} from './record-ownership.js';
export { createOwnedDescendantsLookup } from './placement-ownership-graph.js';
export { ensureOwnedRecord, isKnownNonProductType, isObjectPlacementType, type OwnedRecordResult } from './record-ownership.js';

export interface OwnedPlacementChain {
  localPlacementId: number;
  axisPlacementId: number;
  cartesianPointId: number;
  coordinates: [number, number, number];
}

export interface OwnedPlacementOptions {
  /** Ensure `IfcAxis2Placement.Location` (`IfcCartesianPoint`) is owned exclusively. */
  readonly point?: boolean;
  /** Ensure `IfcAxis2Placement3D.RefDirection` (`IfcDirection`, if present) is owned exclusively. */
  readonly refDirection?: boolean;
  /** Ensure `IfcAxis2Placement3D.Axis` (`IfcDirection`, if present) is owned exclusively. */
  readonly axisDirection?: boolean;
  /** Target coordinates when moving; used to refuse Z moves on 2D placements before writing. */
  readonly targetCoordinates?: readonly [number, number, number];
  /** Target direction when resizing a wall; converted into the relative frame when hung below an owning ancestor. */
  readonly targetDirection?: readonly [number, number, number];
  /** Optional shared referencer lookup across a multi-step batch. */
  readonly referencers?: (id: number) => readonly number[];
}

export type OwnedPlacementResult =
  | {
      readonly ok: true;
      readonly chain: OwnedPlacementChain;
      readonly axisDirectionId: number | null;
      readonly refDirectionId: number | null;
      readonly pointDimensions: 2 | 3;
      readonly copied: boolean;
      readonly hungUnderOriginalLp: boolean;
      readonly yawSign: 1 | -1;
      readonly targetCoordinates?: [number, number, number];
      readonly targetDirection?: [number, number, number];
      readonly rehung: readonly number[];
      readonly carriedIds: readonly number[];
      readonly leftBehindIds: readonly number[];
    }
  | { readonly ok: false; readonly reason: string };

function asRatios(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const nums = value.map(Number);
  return nums.every(Number.isFinite) ? nums : null;
}

/**
 * Ensure the records a placement edit is about to write belong solely to
 * `expressId`, cloning any shared `IfcLocalPlacement`, `IfcAxis2Placement3D`,
 * `IfcAxis2Placement2D`, `IfcCartesianPoint`, or `IfcDirection` first.
 *
 * All ownership checks run before any write so a refusal writes nothing.
 */
export function ensureOwnedPlacement(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  chain: OwnedPlacementChain,
  options: OwnedPlacementOptions,
): OwnedPlacementResult {
  const axisAttrs = readPlacementAttributes(dataStore, view, editor, chain.axisPlacementId);
  const lpAttrs = readPlacementAttributes(dataStore, view, editor, chain.localPlacementId);
  const pointAttrs = readPlacementAttributes(dataStore, view, editor, chain.cartesianPointId);
  if (!axisAttrs || !lpAttrs || !pointAttrs) {
    return { ok: false, reason: 'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain' };
  }

  const { typeOf, liveRefs, directOwnedChildren, ownedDescendants } = createOwnedDescendantsLookup(dataStore, view, editor, options.referencers);

  const axisType = typeOf(chain.axisPlacementId);
  const is2D = axisType === 'IFCAXIS2PLACEMENT2D';
  if (!is2D && axisType !== 'IFCAXIS2PLACEMENT3D') {
    return { ok: false, reason: `Unsupported placement axis type ${axisType || 'unknown'}` };
  }
  if (is2D && (options.refDirection || options.axisDirection)) {
    return { ok: false, reason: 'Cannot rotate a 2D IfcAxis2Placement2D about Z' };
  }
  const pointDimensions: 2 | 3 = Array.isArray(pointAttrs[0]) && pointAttrs[0].length === 2 ? 2 : 3;
  if ((is2D || pointDimensions === 2) && options.targetCoordinates && Math.abs(options.targetCoordinates[2]) > 1e-12) {
    return { ok: false, reason: 'Cannot move a 2D placement along Z' };
  }

  let localPlacementId = chain.localPlacementId;
  let axisPlacementId = chain.axisPlacementId;
  let cartesianPointId = chain.cartesianPointId;
  let axisDirectionId = is2D ? null : asExpressIdRef(axisAttrs[1]);
  let refDirectionId = is2D ? asExpressIdRef(axisAttrs[1]) : asExpressIdRef(axisAttrs[2]);

  const prefetch = (ids: Parameters<typeof prefetchHolders>[2]): void => {
    if (!options.referencers && hasSourceIndex(dataStore)) prefetchHolders(dataStore, view, ids);
  };
  prefetch([
    [localPlacementId], [expressId], [axisPlacementId, localPlacementId],
    [options.point ? cartesianPointId : null, axisPlacementId],
    [options.refDirection ? refDirectionId : null, axisPlacementId],
    [options.axisDirection ? axisDirectionId : null, axisPlacementId],
  ]);
  const histRefs = historicalReferencers(dataStore, view, options.referencers);

  const isRelToChild = (candidateId: number, parentLpId: number): boolean =>
    isObjectPlacementType(typeOf(candidateId))
    && asExpressIdRef(readPlacementAttributes(dataStore, view, editor, candidateId)?.[0]) === parentLpId;

  const isDirectPlacementOwner = (refId: number, lpId: number): boolean => {
    if (view.isDeleted?.(refId)) return false;
    const t = typeOf(refId);
    if (isObjectPlacementType(t) || isKnownNonProductType(t)) return false;
    const attrs = readPlacementAttributes(dataStore, view, editor, refId);
    if (!attrs || !t || getInheritanceChainAcrossSchemas(t).length === 0) return true;
    return asExpressIdRef(attrs[5]) === lpId;
  };

  /** Every live direct owner of `lpId` and all of its transitive `PlacementRelTo` descendants. */
  const subtreeOwners = (rootLpId: number): number[] => {
    const owners: number[] = [];
    const seen = new Set<number>([rootLpId]);
    const queue = [rootLpId];
    while (queue.length > 0) {
      const lpId = queue.pop()!;
      for (const refId of liveRefs(lpId)) {
        if (isRelToChild(refId, lpId)) {
          if (!seen.has(refId)) { seen.add(refId); queue.push(refId); }
        } else if (isDirectPlacementOwner(refId, lpId)) {
          owners.push(refId);
        }
      }
    }
    return owners;
  };

  // 1. Collect live dependent child placements and live direct co-owners, then answer
  //    the three separate ownership questions (#15403):
  //    - Moved group = `expressId` + live direct co-owners belonging to `expressId` (counts as one user).
  //    (a) stayingDirectUsersEver -> any direct user EVER outside the live moved group (strangers, former
  //        users, or deleted owned/unowned/authored users) -> copy-on-write isolation (`needLpCopy`).
  //    (b) activeUnrelatedUsers   -> non-deleted direct users outside the moved group -> unowned relative
  //        followers stay on `localPlacementId` with a non-silent notice.
  //    (c) ownedByMoved           -> live parts belonging to `expressId` -> repoint and carry along.
  const childLpIds: number[] = [];
  const liveDirectCoOwners: number[] = [];
  for (const refId of liveRefs(localPlacementId)) {
    if (refId === expressId) continue;
    if (isRelToChild(refId, localPlacementId)) childLpIds.push(refId);
    else if (isDirectPlacementOwner(refId, localPlacementId)) liveDirectCoOwners.push(refId);
  }

  const directUsersEver = historicalDirectPlacementUsers(
    dataStore, view, expressId, localPlacementId, liveDirectCoOwners, typeOf, options.referencers,
  );
  const hasCompany = directUsersEver.size > 0 || childLpIds.length > 0;
  // Read the parts and their placements level by level: a pass per nesting level, not one per window (#15459).
  const warmed = new Set<number>([expressId, localPlacementId]);
  for (let level = hasCompany ? [...childLpIds, ...directOwnedChildren(expressId)] : []; level.length > 0;) {
    for (const id of level) warmed.add(id);
    prefetch(level.map((id): [number] => [id]));
    level = level.flatMap((id) => (isObjectPlacementType(typeOf(id))
      ? liveRefs(id).filter((ref) => isObjectPlacementType(typeOf(ref))) : directOwnedChildren(id))).filter((id) => !warmed.has(id));
  }
  const ownedByMoved = hasCompany
    ? ownedDescendants(expressId)
    : new Set<number>();
  const ownedLiveCoOwners = liveDirectCoOwners.filter((id) => ownedByMoved.has(id));
  const movingDirectSet = new Set<number>([expressId, ...ownedLiveCoOwners]);

  const stayingDirectUsersEver = [...directUsersEver].filter((id) => !movingDirectSet.has(id));
  const needLpCopy = stayingDirectUsersEver.length > 0;

  const activeUnrelatedUsers = [...directUsersEver].filter((id) => !view.isDeleted?.(id) && !ownedByMoved.has(id));
  const hasActiveUnrelatedSharing = activeUnrelatedUsers.length > 0;

  const toRehang: number[] = [];
  const toRepointOwners: number[] = [expressId];
  const carriedSet = new Set<number>();
  const leftBehindSet = new Set<number>();

  // 2. Plan repoints, rehangs, carried followers, and left-behind notices before any write.
  // Ancestor co-owners (site/building/storey/wall/assembly) are not competing owners for `expressId`'s children.
  const competingOwned = new Set<number>();
  const anyCompetingOwned = new Set<number>();
  if (hasActiveUnrelatedSharing && (ownedLiveCoOwners.length > 0 || childLpIds.length > 0)) {
    for (const co of activeUnrelatedUsers) {
      const desc = ownedDescendants(co);
      for (const id of desc) anyCompetingOwned.add(id);
      if (desc.has(expressId)) continue;
      for (const id of desc) competingOwned.add(id);
    }
  }
  if (needLpCopy) {
    for (const coId of ownedLiveCoOwners) {
      if (competingOwned.has(coId)) {
        return { ok: false, reason: `Cannot split shared IfcLocalPlacement #${localPlacementId}: co-owner #${coId} has ambiguous ownership` };
      }
      toRepointOwners.push(coId);
    }
  }
  for (const coId of ownedLiveCoOwners) carriedSet.add(coId);

  for (const childLpId of childLpIds) {
    const owners = subtreeOwners(childLpId);
    if (!hasActiveUnrelatedSharing) {
      if (needLpCopy) toRehang.push(childLpId);
      for (const id of owners) if (id !== expressId) carriedSet.add(id);
      continue;
    }
    const hasOwned = owners.some((id) => ownedByMoved.has(id));
    if (!hasOwned) {
      for (const id of owners) if (id !== expressId && !anyCompetingOwned.has(id)) leftBehindSet.add(id);
      continue;
    }
    if (owners.some((id) => !ownedByMoved.has(id) || competingOwned.has(id))) {
      return { ok: false, reason: `Cannot split shared IfcLocalPlacement #${localPlacementId}: dependent placement #${childLpId} has ambiguous ownership` };
    }
    if (needLpCopy) toRehang.push(childLpId);
    for (const id of owners) if (id !== expressId) carriedSet.add(id);
  }
  // When splitting a part off an LP shared with a live owning ancestor (wall on storey,
  // opening on wall, part on assembly), hang the new LP below `localPlacementId` so later
  // owner moves and rotations still carry the part while preserving its offset (#15403).
  const owningLiveAncestors = needLpCopy
    ? liveDirectCoOwners.filter((id) => !movingDirectSet.has(id) && !ownedByMoved.has(id) && ownedDescendants(id).has(expressId))
    : [];
  const hasSingleAncestorChain = owningLiveAncestors.length > 0 && owningLiveAncestors.every((a, i) =>
    owningLiveAncestors.every((b, j) => i === j || ownedDescendants(a).has(b) || ownedDescendants(b).has(a)));
  const parentAxisRatios = hasSingleAncestorChain && axisDirectionId !== null
    ? asRatios(readPlacementAttributes(dataStore, view, editor, axisDirectionId)?.[0]) : null;
  const parentRefRatios = hasSingleAncestorChain && refDirectionId !== null
    ? asRatios(readPlacementAttributes(dataStore, view, editor, refDirectionId)?.[0]) : null;
  const parentFrame = hasSingleAncestorChain
    && (axisDirectionId === null || parentAxisRatios !== null)
    && (refDirectionId === null || parentRefRatios !== null)
    ? extractLocalFrame(is2D, chain.coordinates, parentAxisRatios, parentRefRatios) : null;
  if (hasSingleAncestorChain && !parentFrame) {
    return { ok: false, reason: `Cannot split shared IfcLocalPlacement #${localPlacementId}: owner placement frame cannot be read` };
  }
  const hangUnderOriginalLp = hasSingleAncestorChain;
  if (hangUnderOriginalLp && !is2D && (options.refDirection || options.axisDirection) && !options.targetDirection && !hasVerticalZAxis(parentFrame!)) {
    return { ok: false, reason: `Cannot split shared IfcLocalPlacement #${localPlacementId}: cannot rotate relative to a tilted owner placement` };
  }
  const yawSign: 1 | -1 = hangUnderOriginalLp && parentFrame!.z[2] < 0 ? -1 : 1;
  const targetCoordinates = options.targetCoordinates
    ? (hangUnderOriginalLp ? pointInLocalFrame(parentFrame!, options.targetCoordinates) : [...options.targetCoordinates] as [number, number, number])
    : undefined;
  const targetDirection = options.targetDirection
    ? (hangUnderOriginalLp ? directionInLocalFrame(parentFrame!, options.targetDirection) : [...options.targetDirection] as [number, number, number])
    : undefined;
  if (targetCoordinates && !targetCoordinates.every(Number.isFinite)) {
    return { ok: false, reason: 'Placement translation overflow: derived coordinates must be finite' };
  }
  if (targetDirection && !targetDirection.every(Number.isFinite)) {
    return { ok: false, reason: 'Placement rotation overflow: derived direction must be finite' };
  }
  if (hangUnderOriginalLp && !is2D && options.refDirection && targetDirection) {
    const dirNorm = Math.hypot(targetDirection[0], targetDirection[1], targetDirection[2]);
    if (Math.hypot(targetDirection[0], targetDirection[1]) <= 1e-9 * dirNorm) {
      return { ok: false, reason: `Cannot split shared IfcLocalPlacement #${localPlacementId}: rotated direction is parallel to the owner's tilted axis` };
    }
  }
  let effectivePointDims: 2 | 3 = pointDimensions;
  if (hangUnderOriginalLp && targetCoordinates && effectivePointDims === 2 && Math.abs(targetCoordinates[2]) > 1e-12) {
    if (is2D) return { ok: false, reason: 'Cannot move a 2D placement along Z' };
    effectivePointDims = 3;
  }

  const hasOther = (targetId: number, knownHolderId: number): boolean => (
    hasOtherHistoricalReferencer(dataStore, view, targetId, knownHolderId, options.referencers, histRefs)
  );
  const needAxisCopy = needLpCopy || hasOther(axisPlacementId, localPlacementId);
  const needPointCopy = hangUnderOriginalLp || (Boolean(options.point)
    && (needAxisCopy || hasOther(cartesianPointId, axisPlacementId)));
  const needRefDirCopy = !hangUnderOriginalLp && Boolean(options.refDirection) && refDirectionId !== null
    && (needAxisCopy || axisDirectionId === refDirectionId || hasOther(refDirectionId, axisPlacementId));
  const needAxisDirCopy = !hangUnderOriginalLp && Boolean(options.axisDirection) && axisDirectionId !== null
    && (needAxisCopy || axisDirectionId === refDirectionId || hasOther(axisDirectionId, axisPlacementId));

  const refDirRatios = needRefDirCopy && refDirectionId !== null
    ? asRatios(readPlacementAttributes(dataStore, view, editor, refDirectionId)?.[0])
    : null;
  if (needRefDirCopy && !refDirRatios) {
    return { ok: false, reason: 'Entity placement RefDirection cannot be read for copy-on-write' };
  }
  const axisDirRatios = needAxisDirCopy && axisDirectionId !== null
    ? asRatios(readPlacementAttributes(dataStore, view, editor, axisDirectionId)?.[0])
    : null;
  if (needAxisDirCopy && !axisDirRatios) {
    return { ok: false, reason: 'Entity placement Axis direction cannot be read for copy-on-write' };
  }

  let copied = false;

  // 3. Apply copy-on-write bottom-up so cloned containers point directly to
  // their fresh children and only the highest existing owner gets repointed.
  if (needPointCopy) {
    const initialCoords = hangUnderOriginalLp
      ? (effectivePointDims === 2 ? [0, 0] : [0, 0, 0])
      : (effectivePointDims === 2 ? [chain.coordinates[0], chain.coordinates[1]] : [...chain.coordinates]);
    cartesianPointId = editor.addEntity('IfcCartesianPoint', [initialCoords]).expressId;
    copied = true;
  }
  if (hangUnderOriginalLp) {
    if (!is2D && (options.refDirection || options.axisDirection || refDirectionId !== null)) {
      axisDirectionId = editor.addEntity('IfcDirection', [[0, 0, 1]]).expressId;
      refDirectionId = editor.addEntity('IfcDirection', [[1, 0, 0]]).expressId;
    } else if (is2D && refDirectionId !== null) {
      axisDirectionId = null;
      refDirectionId = editor.addEntity('IfcDirection', [[1, 0]]).expressId;
    } else {
      axisDirectionId = null;
      refDirectionId = null;
    }
    copied = true;
  } else {
    if (needRefDirCopy && refDirRatios) {
      refDirectionId = editor.addEntity('IfcDirection', [[...refDirRatios]]).expressId;
      copied = true;
    }
    if (needAxisDirCopy && axisDirRatios) {
      axisDirectionId = editor.addEntity('IfcDirection', [[...axisDirRatios]]).expressId;
      copied = true;
    }
  }
  if (needAxisCopy) {
    axisPlacementId = is2D
      ? editor.addEntity('IfcAxis2Placement2D', [`#${cartesianPointId}`, refDirectionId === null ? null : `#${refDirectionId}`]).expressId
      : editor.addEntity('IfcAxis2Placement3D', [
          `#${cartesianPointId}`,
          axisDirectionId === null ? null : `#${axisDirectionId}`,
          refDirectionId === null ? null : `#${refDirectionId}`,
        ]).expressId;
    copied = true;
  } else {
    if (needPointCopy) editor.setPositionalAttribute(axisPlacementId, 0, `#${cartesianPointId}`);
    if (needAxisDirCopy && axisDirectionId !== null) editor.setPositionalAttribute(axisPlacementId, 1, `#${axisDirectionId}`);
    if (needRefDirCopy && refDirectionId !== null) editor.setPositionalAttribute(axisPlacementId, is2D ? 1 : 2, `#${refDirectionId}`);
  }
  if (needLpCopy) {
    const parentRef = hangUnderOriginalLp ? localPlacementId : asExpressIdRef(lpAttrs[0]);
    localPlacementId = editor.addEntity('IfcLocalPlacement', [parentRef === null ? null : `#${parentRef}`, `#${axisPlacementId}`]).expressId;
    for (const ownerId of toRepointOwners) editor.setPositionalAttribute(ownerId, 5, `#${localPlacementId}`);
    for (const childLpId of toRehang) editor.setPositionalAttribute(childLpId, 0, `#${localPlacementId}`);
    copied = true;
  } else if (needAxisCopy) {
    editor.setPositionalAttribute(localPlacementId, 1, `#${axisPlacementId}`);
  }
  return {
    ok: true,
    chain: {
      localPlacementId, axisPlacementId, cartesianPointId,
      coordinates: hangUnderOriginalLp ? [0, 0, 0] : chain.coordinates,
    },
    axisDirectionId, refDirectionId, pointDimensions: effectivePointDims, copied,
    hungUnderOriginalLp: hangUnderOriginalLp, yawSign,
    ...(targetCoordinates ? { targetCoordinates } : {}),
    ...(targetDirection ? { targetDirection } : {}),
    rehung: toRehang, carriedIds: [...carriedSet], leftBehindIds: [...leftBehindSet],
  };
}
