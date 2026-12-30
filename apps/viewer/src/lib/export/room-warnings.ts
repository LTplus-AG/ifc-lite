/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { omittedPropertiesWarning, type RoomStepExportSource } from '../collab/room-step-export';
import { omittedPlacementsWarning, stayedFollowersWarning } from '../collab/placement-into-file';
import { omittedQuantitiesWarning } from '../collab/room-export-quantities';
import type { Refusal } from '../refusal';
import type { ExportWarning } from './shown-warning';

/** Scripts get the original lines. Render only the labels in the viewer's current locale. */
export function roomPlacementWarnings(source: RoomStepExportSource): Refusal[] {
  const lines: Refusal[] = [];
  const names = (values: readonly string[]) => values.slice(0, 5).join(', ') + (values.length > 5 ? ', …' : '');
  const { omittedPlacements, stayedFollowers } = source;
  if (omittedPlacements?.length) lines.push({
    reason: omittedPlacementsWarning(omittedPlacements)[0],
    message: { labelKey: 'exportWarning.roomPositions', params: { total: omittedPlacements.length, names: names(omittedPlacements) } },
  });
  if (stayedFollowers?.length) lines.push({
    reason: stayedFollowersWarning(stayedFollowers)[0],
    message: { labelKey: 'exportWarning.roomFollowers', params: { total: stayedFollowers.length, names: names(stayedFollowers) } },
  });
  return lines;
}

export function roomQuantityWarnings(source: RoomStepExportSource): ExportWarning[] {
  const [reason] = omittedQuantitiesWarning(source.omittedQuantities);
  if (!reason) return [];
  if (!source.quantityGroups?.length) return [reason];
  const groups = source.quantityGroups.map<Refusal>(({ labelKey, names }) => ({
    reason, message: { labelKey, params: { total: names.length, names: names.join(', ') } },
  }));
  return [groups.reduce((line, next) => ({
    reason, message: { labelKey: 'exportWarning.andAlso', params: { line, next } },
  }))];
}

export function roomAttributeWarnings(source: RoomStepExportSource, model?: string): ExportWarning[] {
  return source.attributeWarnings.map((reason, index) => {
    const attribute = source.attributeOmissions?.[index];
    if (!attribute) return model === undefined ? reason : `${model}: ${reason}`;
    const { id, name, references } = attribute;
    const warning: Refusal = {
      reason,
      message: references
        ? { labelKey: 'exportWarning.roomReferences', params: { id, name } }
        : { labelKey: 'exportWarning.roomAttribute', params: { id, name, reason: attribute.reason } },
    };
    return model === undefined ? warning : {
      reason: `${model}: ${reason}`, message: { labelKey: 'exportWarning.ofModel', params: { model, warning } },
    };
  });
}

/** Match the merge's order: placements, properties, quantities, then attributes labelled by model. */
export function shownRoomWarnings(sources: ReadonlyMap<string, RoomStepExportSource>): ExportWarning[] {
  const models = [...sources.values()];
  return [
    ...models.flatMap(roomPlacementWarnings),
    ...models.flatMap(source => omittedPropertiesWarning(source.omittedProperties)),
    ...models.flatMap(roomQuantityWarnings),
    ...[...sources].flatMap(([model, source]) => roomAttributeWarnings(source, model)),
  ];
}
