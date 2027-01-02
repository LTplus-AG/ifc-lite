/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Classify an axis split's hosted openings in native units (#6232, #15603).
 * Uses each opening's placed body span along the host axis (local X for walls,
 * local Z for beams/columns/members) so crossing cuts refuse atomically before
 * writing, and linear hosts carry voids onto the matching piece. */
import type { IfcDataStore } from '@ifc-lite/parser';
import { iterateEffectiveEntityIds, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import { readHostedFill } from '../hosted-fill-read.js';
import { reassignHostedOpeningsInStore, type HostedOpeningReassignment } from '../hosted-placement-edit.js';
import { placedBodyExtent } from '../resolve-host.js';
import { asExpressIdRef, readAttributes } from './placement-core.js';

export interface OpeningReassignSummary {
  /** Openings moved onto the left half when it is not the source. */
  toLeft: number;
  /** Openings moved onto the right half when it is not the source. */
  toRight: number;
  /** Openings whose placement is unreadable stay attached to the source. */
  skipped: number;
  skipReasons: Map<string, number>;
}

/** The caller records the shared batch in the split's undo transaction.
 * A kept right piece also shifts its openings because its origin moved.
 * `axis` is `0` (local X) for walls and `2` (local Z) for linear elements. */
export function reassignWallOpenings(
  dataStore: IfcDataStore, view: MutablePropertyView, editor: StoreEditor,
  sourceWallId: number, leftWallId: number, rightWallId: number, splitDistance: number,
  axis: 0 | 2 = 0,
): OpeningReassignSummary {
  const summary: OpeningReassignSummary = { toLeft: 0, toRight: 0, skipped: 0, skipReasons: new Map() };
  const moves: HostedOpeningReassignment[] = [];
  const skip = (reason: string) => {
    summary.skipped++;
    summary.skipReasons.set(reason, (summary.skipReasons.get(reason) ?? 0) + 1);
  };
  const eps = 1e-6 * Math.max(1, Math.abs(splitDistance));
  for (const { expressId } of iterateEffectiveEntityIds(dataStore, view, ['IFCRELVOIDSELEMENT'])) {
    const rel = readAttributes(dataStore, view, editor, expressId);
    if (!rel) { skip('unreadable rel'); continue; }
    if (asExpressIdRef(rel[4]) !== sourceWallId) continue;
    const openingId = asExpressIdRef(rel[5]);
    if (openingId === null) { skip('missing opening ref'); continue; }
    const read = readHostedFill(dataStore, openingId, view);
    if (!read || read.hostId !== sourceWallId) { skip('opening not placed relative to source wall'); continue; }
    // Only the reach along the axis counts here, so a round hole's bounding square is enough.
    const bounds = placedBodyExtent(dataStore, openingId, view, { allowCircleBoundingBox: true });
    let onLeft: boolean;
    if (!bounds) {
      if (axis !== 0) {
        throw new Error('An unreadable linear element opening cannot be carried safely');
      }
      onLeft = read.location[0] < splitDistance;
    } else {
      const min = bounds.min[axis];
      const max = bounds.max[axis];
      if ((min < splitDistance - eps && max > splitDistance + eps)
        || (min >= splitDistance - eps && max <= splitDistance + eps)) {
        throw new Error(axis === 0
          ? 'The wall split crosses a hosted opening'
          : 'The linear element split crosses a hosted opening');
      }
      onLeft = max <= splitDistance + eps;
    }
    const hostId = onLeft ? leftWallId : rightWallId;
    if (hostId !== sourceWallId) {
      if (onLeft) summary.toLeft++;
      else summary.toRight++;
    }
    if (hostId !== sourceWallId || !onLeft) {
      const location: [number, number, number] = [read.location[0], read.location[1], read.location[2]];
      if (!onLeft) location[axis] -= splitDistance;
      moves.push({ openingId, hostId, location });
    }
  }
  reassignHostedOpeningsInStore(dataStore, editor, sourceWallId, moves);
  return summary;
}
