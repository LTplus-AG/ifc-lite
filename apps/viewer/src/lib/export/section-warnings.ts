/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StepExportResult } from '@ifc-lite/export';
import { StepTokenizer } from '@ifc-lite/parser';

/** Which of `ids` the STEP file has a record for. */
function recordsIn(content: Uint8Array, ids: ReadonlySet<number>): Set<number> {
  const found = new Set<number>();
  for (const { expressId } of new StepTokenizer(content).scanEntitiesFast()) if (ids.has(expressId)) found.add(expressId);
  return found;
}

/**
 * `stats` of an export without the warnings about records a section cut removed
 * from it (#14968). A line goes when the cut took away every record it is about.
 * It stays when it is about the whole file, or when none of its records was in
 * the file before the cut, as the cut says nothing about those.
 *
 * `cropped` is the direct output of `exportSectionedStep`: the cut keeps the ids
 * of the records it keeps, and numbers new geometry above all ids of `content`.
 * A later step may give the id of a removed record to a new one, so a schedule
 * must not be added yet and a merge must not have renumbered the file.
 */
export function statsAfterSectionCut<S extends StepExportResult['stats']>(stats: S, content: Uint8Array, cropped: Uint8Array): S {
  // Without a record to remove, the cut returns the same bytes.
  if (cropped === content) return stats;
  const recordsByLine = new Map<string, Set<number>>();
  const note = (message: string, ids: readonly number[]) => {
    const known = recordsByLine.get(message) ?? new Set();
    for (const id of ids) known.add(id);
    recordsByLine.set(message, known);
  };
  for (const { message, recordId } of stats.recordWarnings ?? []) note(message, [recordId]);
  for (const { message, recordId, entityId } of stats.changedValues ?? []) note(message, [recordId, entityId]);
  if (recordsByLine.size === 0) return stats;

  const ids = new Set([...recordsByLine.values()].flatMap((records) => [...records]));
  const before = recordsIn(content, ids);
  const after = recordsIn(cropped, before);
  const applies = (message: string): boolean => {
    const records = [...recordsByLine.get(message) ?? []].filter((id) => before.has(id));
    return records.length === 0 || records.some((id) => after.has(id));
  };
  return {
    ...stats,
    warnings: stats.warnings.filter(applies),
    recordWarnings: stats.recordWarnings?.filter(({ message }) => applies(message)),
    changedValues: stats.changedValues?.filter(({ message }) => applies(message)),
  };
}
