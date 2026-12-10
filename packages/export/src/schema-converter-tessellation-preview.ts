/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The loss preview of an IFC4 / IFC4X3 -> IFC2X3 conversion, record by record
 * for every tessellation type (#12565). What a face set becomes, and whether
 * a point list, face record or map is written, omitted or refused, depends on
 * the records, so this runs the conversion's own reading of the source rather
 * than classifying types: the preview and the export cannot disagree about
 * what is blocked.
 */
import type { ConversionLossEntry } from './schema-conversion-loss-report.js';
import { slotUnset, type SourceRecords } from './schema-converter-structural-source.js';
import { attrNameTable, type IfcSchemaVersion } from './schema-converter.js';
import { FACE, FACE_WITH_VOIDS, POINTS, POLYGONAL, SHAPE, TRIANGULATED, TessellationConversion, tessellationApplies } from './schema-converter-tessellation.js';
import { MAP_TYPES, TEXTURE_INDICES, TEXTURE_INDICES_WITH_VOIDS } from './schema-converter-tessellation-omit.js';

/** Records of one source type that share one outcome. */
interface TessellationGroup {
  sourceType: string;
  targetType: string;
  kind: 'renamed' | 'lossy' | 'blocked';
  droppedAttributes: readonly string[];
  expressIds: number[];
}

/**
 * One entry per source type and kind, with record groups where its records end differently.
 * Sets written as different types each name their own target in a group, and the entry keeps
 * the source type, as `varyingLossEntries` writes it and the MCP `lossEntryRow` reads it.
 */
function entriesOf(groups: readonly TessellationGroup[]): ConversionLossEntry[] {
  const byKind = new Map<string, TessellationGroup[]>();
  for (const group of groups) {
    const key = `${group.sourceType}|${group.kind}`;
    byKind.set(key, [...byKind.get(key) ?? [], group]);
  }
  return [...byKind.values()].map((same) => {
    const expressIds = same.flatMap((g) => g.expressIds);
    const recordGroups = same.map(({ expressIds: ids, droppedAttributes, targetType }) => ({ expressIds: ids, count: ids.length, droppedAttributes, targetType }));
    const { sourceType, kind } = same[0];
    const targetType = new Set(same.map((g) => g.targetType)).size > 1 ? sourceType : same[0].targetType;
    return {
      sourceType, targetType, kind, droppedAttributes: [...new Set(same.flatMap((g) => g.droppedAttributes))],
      count: expressIds.length, expressIds, ...(same.length > 1 ? { recordGroups } : {}),
    };
  });
}

/** The entries and lossless conversions the preview reports, and every record they speak for (omitted helper records are handled, and not reported). */
export function previewTessellation(
  source: SourceRecords,
  from: IfcSchemaVersion,
  to: IfcSchemaVersion,
  alreadyHandled?: ReadonlySet<number>,
  extraListClaims?: ReadonlyMap<number, number>,
): { entries: ConversionLossEntry[]; converted: ConversionLossEntry[]; handled: ReadonlySet<number> } | undefined {
  if (!tessellationApplies(from, to)) return undefined;
  const conversion = new TessellationConversion();
  conversion.fromSource(source, from, to, extraListClaims);
  const omitted = conversion.omittedIds();
  const handled = new Set<number>();
  const groups = new Map<string, TessellationGroup>();
  const convertedGroups = new Map<string, TessellationGroup>();
  const attributes = (type: string): readonly string[] => attrNameTable(from)?.get(type) ?? [];
  const addGroup = (
    bucket: Map<string, TessellationGroup>,
    sourceType: string,
    id: number,
    targetType: string,
    kind: 'renamed' | 'lossy' | 'blocked',
    droppedAttributes: readonly string[],
  ) => {
    const key = [sourceType, targetType, kind, ...droppedAttributes].join('|');
    const group = bucket.get(key) ?? { sourceType, targetType, kind, droppedAttributes, expressIds: [] };
    group.expressIds.push(id);
    bucket.set(key, group);
  };
  const note = (sourceType: string, id: number, targetType: string, kind: 'renamed' | 'lossy' | 'blocked', droppedAttributes: readonly string[]) => {
    handled.add(id);
    if (kind === 'renamed') {
      // Face-set rewrites report in `converted` without triggering `hasLoss`; omitted helper records stay internal.
      if (targetType !== sourceType) addGroup(convertedGroups, sourceType, id, targetType, kind, droppedAttributes);
      return;
    }
    addGroup(groups, sourceType, id, targetType, kind, droppedAttributes);
  };
  const populated = (id: number, slot: number): boolean => {
    const slots = source.slots(id);
    return slots !== undefined && slots.length > slot && !slotUnset(slots[slot]);
  };
  for (const type of [TRIANGULATED, POLYGONAL]) {
    for (const id of source.ids(type)) {
      const set = conversion.faceSet(id);
      if (set === undefined) { note(type, id, type, 'blocked', attributes(type)); continue; }
      // Faces or inner loops the export leaves out are named by the slot that holds them.
      const lost = set.lossy ? [type === TRIANGULATED ? 'CoordIndex' : 'Faces'] : [];
      // A closed set written as a surface model loses the claim that it bounds a solid; an unset Closed claimed none.
      const closed = set.opened || set.split ? ['Closed'] : [];
      const dropped = [...(type === TRIANGULATED && populated(id, 1) ? ['Normals'] : []), ...closed, ...lost];
      note(type, id, set.kind === 'brep' ? 'IFCFACETEDBREP' : 'IFCFACEBASEDSURFACEMODEL', dropped.length > 0 ? 'lossy' : 'renamed', dropped);
    }
  }
  for (const id of source.ids(SHAPE)) {
    if (conversion.isRefused(id)) note(SHAPE, id, SHAPE, 'blocked', attributes(SHAPE));
  }
  for (const id of source.ids(POINTS)) {
    if (alreadyHandled?.has(id)) continue;
    if (!omitted.has(id)) note(POINTS, id, POINTS, 'blocked', attributes(POINTS));
    else note(POINTS, id, POINTS, populated(id, 1) ? 'lossy' : 'renamed', populated(id, 1) ? ['TagList'] : []);
  }
  for (const type of [FACE, FACE_WITH_VOIDS]) {
    for (const id of source.ids(type)) note(type, id, type, omitted.has(id) ? 'renamed' : 'blocked', omitted.has(id) ? [] : attributes(type));
  }
  for (const type of [...MAP_TYPES, TEXTURE_INDICES, TEXTURE_INDICES_WITH_VOIDS]) {
    for (const id of source.ids(type)) note(type, id, type, omitted.has(id) ? 'lossy' : 'blocked', attributes(type));
  }
  // The lists only an omitted map names go with it.
  for (const id of omitted) {
    const type = source.type(id);
    if (!handled.has(id) && type !== undefined) note(type, id, type, 'lossy', attributes(type));
  }
  return { entries: entriesOf([...groups.values()]), converted: entriesOf([...convertedGroups.values()]), handled };
}
