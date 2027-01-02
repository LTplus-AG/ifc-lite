/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ListDefinition } from '@ifc-lite/lists';
import { useViewerStore } from '@/store';
import { apportionmentDrainStateKey } from '@/lib/zones/scene-drain-state';
import { listReadsZoneVolumes } from '@/lib/lists/list-condition-fields';
import { listRunModels } from '@/lib/lists/run-provenance';
import { captureTranslation } from '@/i18n/registry';
import { executeNativeList } from '@/lib/lists/execute-native-list';
import { buildExportModel } from '@/lib/lists/export';
import { downloadBlob } from '@/lib/export/download';
import { autoColumnWidth, detectNumericColumns } from './list-table-utils';
import type { ListProviders } from './useListProviders';

export async function downloadListWorkbook(
  lists: readonly ListDefinition[], pairs: ListProviders['pairs'], modelUnits: ListProviders['modelUnits'], changed: string,
) {
  const initial = useViewerStore.getState();
  const tracksZoneVolumes = lists.some(listReadsZoneVolumes);
  const initialDrainKey = tracksZoneVolumes ? apportionmentDrainStateKey(initial) : null;
  const translate = captureTranslation();
  const generatedAt = new Date().toLocaleString();
  const checkpoint = () => {
    const current = useViewerStore.getState();
    if (current.models !== initial.models || current.ifcDataStore !== initial.ifcDataStore
      || current.mutationVersion !== initial.mutationVersion || current.geometryContentVersion !== initial.geometryContentVersion
      || current.modelTagAssignments !== initial.modelTagAssignments || current.modelTags !== initial.modelTags
      || current.zoneApportionment !== initial.zoneApportionment
      || (tracksZoneVolumes && apportionmentDrainStateKey(current) !== initialDrainKey)
      || current.zoneAssignments !== initial.zoneAssignments || current.zoneSets !== initial.zoneSets) throw new Error(changed);
  };
  async function* sheets() {
    for (const definition of lists) {
      const result = await executeNativeList(definition, { pairs, checkpoint });
      const scope = listRunModels(result);
      if (scope?.omittedModels.length || scope?.unavailableSnapshotModels) {
        throw new Error(`Missing model data for “${definition.name}”.`);
      }
      const { columns, rows } = result;
      yield buildExportModel({
        incompleteMaterials: result.incompleteMaterials,
        title: definition.name, columns, rows, grouping: definition.grouping, generatedAt,
        numericCols: detectNumericColumns(columns, rows),
        columnWidths: columns.map((col, i) => autoColumnWidth(col.label ?? col.propertyName, rows, i)),
        modelUnits, unitDisplayOverrides: initial.unitDisplayOverrides,
      }, translate);
    }
  }

  const { toXlsx } = await import('@/lib/lists/export/xlsx');
  const blob = await toXlsx(sheets());
  checkpoint();
  downloadBlob(blob, 'IFClite Lists.xlsx');
}
