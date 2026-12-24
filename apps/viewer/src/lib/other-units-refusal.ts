/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The refusal of `@ifc-lite/create` for elements in other units (#14634), in the chosen language. */

import { idInOtherUnits } from '../../../../packages/create/src/in-store/edit/other-units-refusal.js';
import { editRefusal } from './edit-refusals';
import { RefusalError, type Refusal } from './refusal';

export function otherUnitsRefusal(...edited: Parameters<typeof idInOtherUnits>): Refusal | null {
  const id = idInOtherUnits(...edited);
  return id === null ? null : editRefusal('editRefusal.otherUnits', { id });
}

/** Throws {@link otherUnitsRefusal}. */
export function assertFirstProjectUnits(...edited: Parameters<typeof idInOtherUnits>): void {
  const refusal = otherUnitsRefusal(...edited);
  if (refusal) throw new RefusalError(refusal);
}
