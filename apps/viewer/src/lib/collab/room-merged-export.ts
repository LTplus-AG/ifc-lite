/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MergeModelInput } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { omittedQuantitiesWarning } from './room-export-quantities';
import { omittedPropertiesWarning, type RoomStepExportSource } from './room-step-export';
import { stepExportSource } from '@/lib/export/step-records';

export function roomMergeInput(options: {
  id: string;
  name: string;
  store: IfcDataStore;
  roomView?: MutablePropertyView;
  applyMutations: boolean;
  georefMutations?: MergeModelInput['georefMutations'];
}): { input: MergeModelInput; portable?: RoomStepExportSource } {
  const portable = stepExportSource(options.store, options.roomView, options.id, options.name);
  if (portable?.resources?.resources.size) {
    throw new Error(`Shared model "${options.name}" carries texture resources. Export it separately as IFCZIP.`);
  }
  return {
    input: {
      id: options.id,
      name: options.name,
      dataStore: portable?.dataStore ?? options.store,
      // When all edits were omitted, the portable view is empty. Replaying
      // the room view would restore those edits under the wrong owner IDs.
      mutationView: options.applyMutations ? (portable ? portable.mutationView : options.roomView) : undefined,
      georefMutations: options.applyMutations ? options.georefMutations : undefined,
    },
    // Without the edits the file is written as it was shared, so nothing is missing in it.
    portable: portable && !options.applyMutations ? {
      ...portable, omittedPlacements: [], stayedFollowers: [], omittedProperties: [],
      omittedQuantities: [], quantityGroups: [], attributeWarnings: [], attributeOmissions: [],
    } : portable ?? undefined,
  };
}

/** Report property, quantity and attribute omissions separately in merged exports. */
export function mergedOmissionDetails(portableByModel: ReadonlyMap<string, RoomStepExportSource>) {
  const properties: string[] = [];
  const quantities: string[] = [];
  const attributes: string[] = [];
  for (const [model, source] of portableByModel) {
    properties.push(...omittedPropertiesWarning(source.omittedProperties));
    quantities.push(...omittedQuantitiesWarning(source.omittedQuantities));
    for (const warning of source.attributeWarnings) attributes.push(`${model}: ${warning}`);
  }
  return {
    omitted_properties: properties.length ? properties : undefined,
    omitted_quantities: quantities,
    omitted_attributes: attributes.length ? attributes : undefined,
  };
}

export function mergedOmissions(portableByModel: ReadonlyMap<string, RoomStepExportSource>): string[] {
  const details = mergedOmissionDetails(portableByModel);
  return [...(details.omitted_properties ?? []), ...details.omitted_quantities, ...(details.omitted_attributes ?? [])];
}

export function roomMergeVisibility(
  modelIds: Iterable<string>,
  portableByModel: ReadonlyMap<string, RoomStepExportSource>,
  hiddenFor: (modelId: string) => Set<number>,
  isolatedFor: (modelId: string) => Set<number> | null,
): { hidden: Map<string, Set<number>>; isolated: Map<string, Set<number> | null> } {
  const hidden = new Map<string, Set<number>>();
  const isolated = new Map<string, Set<number> | null>();
  for (const id of modelIds) {
    const portable = portableByModel.get(id);
    hidden.set(id, portable?.toSourceIds(hiddenFor(id)) ?? hiddenFor(id));
    const selected = isolatedFor(id);
    isolated.set(id, portable?.toSourceIds(selected) ?? selected);
  }
  return { hidden, isolated };
}
