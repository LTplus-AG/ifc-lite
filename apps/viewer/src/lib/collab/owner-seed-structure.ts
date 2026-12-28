/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the room gets of a model besides its geometry: the seed writes it, and a later share is compared with it. */

import type { CollabSession, ModelSlotRef } from '@ifc-lite/collab';
import type { CollabSeedModel, OwnerSeedRuntime } from './owner-seed';
import { restateQuantityTypes } from './room-quantity-types';
import { seedStepSlot } from './step-seed';

export function seedSlotStructure(
  collab: OwnerSeedRuntime, doc: CollabSession['doc'], { store, isIfcx, name }: Pick<CollabSeedModel, 'store' | 'isIfcx' | 'name'>, slot: ModelSlotRef,
): void {
  if (!isIfcx) return seedStepSlot(collab, doc, store, name, slot);
  // IFC5: seed natively from the model's own IFCX bytes. The STEP path
  // (buildStepSeedSource) can't read an IFCX-origin store (no
  // entityIndex.byId / GUIDs) and would seed zero entities.
  // Whole-file consumer: the IFCX seed re-parses the source.
  const bytes = store.source;
  if (bytes.length > 0) collab.seedFromIfcx(doc, bytes.materialize(), { slot });
  restateQuantityTypes(collab, doc, slot, store);
}
