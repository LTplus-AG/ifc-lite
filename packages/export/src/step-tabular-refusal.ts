/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';

/**
 * Refusal thrown when a STEP writer is asked to export a tabular model
 * (server-opened, IFCX, GLB, etc.) that has no STEP source records (#15311).
 * Kept separate from `source.byteLength === 0`: overlay-only stores without
 * `sourceKind: 'tabular'` still export their session-created records.
 */
export const TABULAR_STEP_EXPORT_REFUSAL =
  'Cannot export to IFC STEP: this model has no IFC STEP source records. Export as IFC5 (IFCX) instead.';

export function assertStepRecordsAvailable(dataStore: IfcDataStore, modelName?: string): void {
  if (dataStore.sourceKind !== 'tabular') return;
  throw new Error(
    modelName
      ? `Cannot export "${modelName}" to IFC STEP: this model has no IFC STEP source records. Export as IFC5 (IFCX) instead.`
      : TABULAR_STEP_EXPORT_REFUSAL,
  );
}
