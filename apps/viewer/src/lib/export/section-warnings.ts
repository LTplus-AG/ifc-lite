/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StepExportResult, ExportWarningDetail } from '@ifc-lite/export';
import { StepTokenizer } from '@ifc-lite/parser';

/** Which of `ids` the STEP file has a record for. */
function recordsIn(content: Uint8Array, ids: ReadonlySet<number>): Set<number> {
  const found = new Set<number>();
  for (const { expressId } of new StepTokenizer(content).scanEntitiesFast()) if (ids.has(expressId)) found.add(expressId);
  return found;
}

export interface SectionWarningDetail extends ExportWarningDetail {
  section?: { kept: number; total: number; ids: string };
}

/** Kept elements a line names before it only counts the rest. */
const NAMED_ELEMENTS = 3;

function keptElements(kept: readonly number[], all: number): string {
  const more = kept.length - NAMED_ELEMENTS;
  const named = kept.slice(0, NAMED_ELEMENTS).map((id) => `#${id}`).join(', ');
  return `The section kept ${kept.length} of these ${all} elements: ${named}${more > 0 ? ` and ${more} more` : ''}.`;
}

/**
 * `stats` of an export without the warnings about records a section cut removed
 * from it (#14968). A line goes when the cut took away every record it is about.
 * It stays when it is about the whole file, or when none of its records was in
 * the file before the cut, as the cut says nothing about those.
 *
 * A line can be about a group of elements and name only the first few. When the
 * cut removed some of them, it also says which elements are left.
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
  const groupLines = new Set(stats.recordWarnings?.flatMap(({ message, elementGroup }) => elementGroup ? [message] : []));
  /** Each line about records → how it reads after the cut, or `null` when it no longer applies. */
  const lines = new Map<string, string | null>();
  const sections = new Map<string, SectionWarningDetail['section']>();
  for (const [message, records] of recordsByLine) {
    const all = [...records].filter((id) => before.has(id));
    const kept = all.filter((id) => after.has(id));
    if (all.length > 0 && kept.length === 0) lines.set(message, null);
    else if (groupLines.has(message) && kept.length < all.length) {
      const extended = `${message} ${keptElements(kept, all.length)}`;
      lines.set(message, extended);
      const ids = kept.slice(0, NAMED_ELEMENTS).map((id) => `#${id}`).join(', ');
      sections.set(extended, { kept: kept.length, total: all.length, ids: ids + (kept.length > NAMED_ELEMENTS ? ', …' : '') });
    }
  }
  const textsAfter = (messages: readonly string[]) => messages.flatMap((message) => {
    const line = lines.get(message);
    return line === null ? [] : [line ?? message];
  });
  const entriesAfter = <T extends { message: string }>(entries: readonly T[]) => entries.flatMap((entry) => {
    const line = lines.get(entry.message);
    return line === null ? [] : [line === undefined ? entry : { ...entry, message: line }];
  });
  return {
    ...stats,
    warnings: textsAfter(stats.warnings),
    warningDetails: stats.warningDetails && entriesAfter(stats.warningDetails).map((entry): SectionWarningDetail => {
      const section = sections.get(entry.message);
      return section ? { ...entry, section } : entry;
    }),
    unitWarnings: stats.unitWarnings && textsAfter(stats.unitWarnings),
    recordWarnings: stats.recordWarnings && entriesAfter(stats.recordWarnings),
    changedValues: stats.changedValues && entriesAfter(stats.changedValues),
  };
}
