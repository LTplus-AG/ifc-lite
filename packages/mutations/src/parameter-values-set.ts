/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet } from '@ifc-lite/data';

/** The property set that shows the stored input values of a parametric IFCX object (ifcx-param IFC export mapping). */
export const PARAMETER_VALUES_SET = 'IfcxParam_Values';

/**
 * Why a write that names that set is refused, or null for any other set. Its
 * rows are a view of the object's `ifcxparam::` inputs: an edit would leave the
 * input, and the geometry evaluated from it, as they were.
 */
export function parameterValuesRefusal(setName: string | undefined, action: string): string | null {
  return setName !== PARAMETER_VALUES_SET ? null
    : `Cannot ${action} "${PARAMETER_VALUES_SET}": its values are the inputs of a parametric object, which are read-only because a changed input needs the object to be evaluated again.`;
}

export function refuseDerivedParameterValues(setName: string, action: string, sets: readonly PropertySet[]): void {
  if (!sets.some(set => set.name === setName && set.globalId === PARAMETER_VALUES_SET)) return;
  const refusal = parameterValuesRefusal(setName, action);
  if (refusal) throw new Error(refusal);
}
