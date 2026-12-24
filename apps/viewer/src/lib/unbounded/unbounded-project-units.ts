/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds projects in different units (#14566) in a streamed file, whose records are read from disk on demand. */

import { findMixedProjectUnits, type MixedProjectUnits, type ProjectDrawnUnits } from '../units/mixed-project-units.js';
import { parseRefList, splitStepArgs, stripStepComments, type DecodedStepRecord } from './step-record-decode.js';
import { collectNextUnitHopRefs, parseExplicitUnitRef, resolveExplicitUnit } from './step-unit-decode.js';

interface StepRecordReader {
  fetchStepRecord(expressId: number): Promise<(DecodedStepRecord & { byteOffset: number }) | null>;
  fetchStepRecordsBatch(ids: readonly number[]): Promise<Map<number, DecodedStepRecord>>;
}

/** What the streaming scout assumes when it finds no declared unit. */
const SCOUT_DEFAULTS = { length: { symbol: 'm', siScale: 1 }, angle: { symbol: '°', siScale: Math.PI / 180 } };

function projectUnits(assignment: DecodedStepRecord | undefined, records: ReadonlyMap<number, DecodedStepRecord>): ProjectDrawnUnits {
  const units: ProjectDrawnUnits = { length: undefined, angle: undefined };
  if (assignment?.upperType !== 'IFCUNITASSIGNMENT') return units;
  for (const id of parseRefList(splitStepArgs(assignment.body)[0])) {
    const record = records.get(id);
    const type = record && stripStepComments(splitStepArgs(record.body)[1] ?? '').toUpperCase();
    const kind = type === '.LENGTHUNIT.' ? 'length' : type === '.PLANEANGLEUNIT.' ? 'angle' : undefined;
    if (!kind || units[kind] !== undefined) continue;
    const resolved = resolveExplicitUnit(id, records);
    units[kind] = resolved?.siScale === undefined ? null : { symbol: resolved.symbol, siScale: resolved.siScale };
  }
  return units;
}

/**
 * The mixed units of the projects the index found. The scout takes the units of
 * the first project in the file that names a unit assignment, so the projects
 * are compared in file order and one without an assignment is left out.
 */
export async function readMixedProjectUnits(store: StepRecordReader, projectIds: readonly number[]): Promise<MixedProjectUnits[]> {
  if (projectIds.length < 2) return [];
  const projects = (await Promise.all(projectIds.map((id) => store.fetchStepRecord(id))))
    .filter((record) => record !== null)
    .sort((a, b) => a.byteOffset - b.byteOffset)
    .flatMap((record) => parseExplicitUnitRef(splitStepArgs(record.body)[8]).refId ?? []);
  if (projects.length < 2) return [];
  const assignments = await store.fetchStepRecordsBatch(projects);
  const records = await store.fetchStepRecordsBatch(
    [...assignments.values()].flatMap((record) => parseRefList(splitStepArgs(record.body)[0])));
  // Unit, then its conversion measure, then the measure's own unit.
  for (let hop = 0; hop < 2; hop++) {
    const next = collectNextUnitHopRefs(records, Number.POSITIVE_INFINITY);
    if (next.length === 0) break;
    for (const [id, record] of await store.fetchStepRecordsBatch(next)) records.set(id, record);
  }
  return findMixedProjectUnits(projects.map((id) => projectUnits(assignments.get(id), records)), SCOUT_DEFAULTS)
    .map((mixed) => ({ ...mixed, streamed: true }));
}
