/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { elementLengthUnitScale } from '../element-length-unit.js';
import { placementInAncestor } from '../host-geometry-frame.js';
import type { StoreyInventory, StoreyRecord } from './storey-model.js';

const floors = new WeakMap<StoreyInventory, Map<number, number>>();

/** Physical world Z in metres. Elevation is the fallback for an unplaced floor. */
export function storeyFloorWorld(inventory: StoreyInventory, storey: StoreyRecord): number {
  let known = floors.get(inventory);
  if (!known) { known = new Map(); floors.set(inventory, known); }
  const saved = known.get(storey.expressId);
  if (saved !== undefined) return saved;
  const frame = storey.placementId === null ? null : placementInAncestor(inventory.reader, storey.placementId, null);
  const objectPlacement = inventory.reader.entity(storey.expressId)?.attributes[5];
  const supplied = storey.placementId !== null || objectPlacement !== null && objectPlacement !== undefined;
  if (supplied && !frame) throw new Error(`The placement of storey ${storey.Name} cannot be read; repair it before fitting an attached top`);
  const world = frame ? frame.o[2] * (elementLengthUnitScale(inventory.store, storey.expressId, inventory.scale) ?? 1) : storey.elevation;
  known.set(storey.expressId, world);
  return world;
}
