/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The entry-shaping helpers of `analyzeConversionLoss` (`schema-conversion-loss-report.ts`):
 * records an unrooted upgrade omits, and the attributes a carrier restores.
 */

import { attrNameTable, convertEntityType, type IfcSchemaVersion } from './schema-converter.js';
import type { ConversionLossEntry, EntityConversionInfo } from './schema-conversion-loss-report.js';

export function addDependentOmissions(entries: ConversionLossEntry[], omittedByType: Map<string, number[]>, from: IfcSchemaVersion, to: IfcSchemaVersion): void {
  const existing = new Map(entries.map(entry => [entry.sourceType, entry]));
  for (const [sourceType, expressIds] of omittedByType) {
    const group = { targetType: convertEntityType(sourceType, from, to), expressIds, count: expressIds.length,
      droppedAttributes: attrNameTable(from)?.get(sourceType) ?? [] };
    const entry = existing.get(sourceType);
    if (!entry) {
      entries.push({ ...group, sourceType, kind: 'lossy' });
      continue;
    }
    entry.recordGroups = [...(entry.recordGroups ?? [{ ...entry }]), group];
    entry.expressIds = [...entry.expressIds, ...expressIds];
    entry.count = entry.expressIds.length;
    entry.droppedAttributes = [...new Set([...entry.droppedAttributes, ...group.droppedAttributes])];
  }
}

/** Group records by attributes no carrier restores. Records with no loss need no lossy entry. */
export function entryAfterRestoration(
  sourceType: string,
  expressIds: readonly number[],
  info: EntityConversionInfo,
  isRetained: (id: number, attribute: string) => boolean,
): ConversionLossEntry | undefined {
  const groups = new Map<string, { dropped: string[]; ids: number[] }>();
  for (const id of expressIds) {
    const dropped = info.droppedAttributes.filter((attribute) => !isRetained(id, attribute));
    if (info.kind === 'lossy' && !dropped.length) continue;
    const key = dropped.join(',');
    const group = groups.get(key) ?? { dropped, ids: [] };
    group.ids.push(id);
    groups.set(key, group);
  }
  if (!groups.size) return undefined;
  const recordGroups = [...groups.values()].map(({ dropped, ids }) => ({
    droppedAttributes: dropped,
    count: ids.length,
    expressIds: ids,
  }));
  const lost = new Set(recordGroups.flatMap((group) => group.droppedAttributes));
  const omitted = new Set(recordGroups.flatMap((group) => group.expressIds));
  const reportedIds = expressIds.filter((id) => omitted.has(id));
  return {
    ...info,
    droppedAttributes: info.droppedAttributes.filter((attribute) => lost.has(attribute)),
    sourceType,
    count: reportedIds.length,
    expressIds: reportedIds,
    ...(recordGroups.length > 1 ? { recordGroups } : {}),
  };
}
