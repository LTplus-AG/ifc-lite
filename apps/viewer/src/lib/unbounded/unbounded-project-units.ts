/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds projects in different units (#14566) in a streamed file, whose records are read from disk on demand. */

import { findMixedProjectUnits, type MixedProjectUnits, type ProjectDrawnUnits } from '../units/mixed-project-units.js';
import { parseRefList, splitStepArgs, stripStepComments, type DecodedStepRecord } from './step-record-decode.js';
import type { LocatedStepRecord } from './step-record-fetch.js';
import { collectNextUnitHopRefs, parseExplicitUnitRef, resolveExplicitUnit } from './step-unit-decode.js';
import type { TileFrame } from './unbounded-sparse-tile.js';

type DrawnScales = Pick<TileFrame, 'lengthScale' | 'planeAngleToRadians'>;

interface StepRecordReader {
  fetchStepRecordsBatch(ids: readonly number[]): Promise<Map<number, LocatedStepRecord>>;
}

/** The units a streamed file is drawn in, named by their scale: no project may declare them. */
function drawnUnits({ lengthScale, planeAngleToRadians }: DrawnScales): ProjectDrawnUnits {
  return {
    length: { symbol: lengthScale === 1 ? 'm' : `${Number(lengthScale.toPrecision(7))} m`, siScale: lengthScale },
    angle: {
      symbol: planeAngleToRadians === Math.PI / 180 ? '°' : `${Number(planeAngleToRadians.toPrecision(7))} rad`,
      siScale: planeAngleToRadians,
    },
  };
}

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
 * The mixed units of the projects the index found, in file order; one without a
 * unit assignment is left out. `drawn` is the scale the scout read. It only looks
 * at the start and the end of the file, so that can be the unit of a later
 * project, or metres and degrees, which no project may declare.
 */
export async function readMixedProjectUnits(
  store: StepRecordReader, projectIds: readonly number[], drawn: DrawnScales,
): Promise<MixedProjectUnits[]> {
  if (projectIds.length < 2) return [];
  // As one batch: a file can hold thousands of projects, many in one block.
  const projects = [...(await store.fetchStepRecordsBatch(projectIds)).values()]
    .sort((a, b) => a.byteOffset - b.byteOffset)
    .flatMap((record) => parseExplicitUnitRef(splitStepArgs(record.body)[8]).refId ?? []);
  if (projects.length < 2) return [];
  const assignments = await store.fetchStepRecordsBatch(projects);
  const records = await store.fetchStepRecordsBatch(
    [...assignments.values()].flatMap((record) => parseRefList(splitStepArgs(record.body)[0])));
  // A unit leads to its conversion measure, and that to the measure's own unit. A
  // furlong given in chains, rods and feet does so four times, as far as
  // `resolveExplicitUnit` follows.
  for (let hop = 0; hop < 8; hop++) {
    const next = collectNextUnitHopRefs(records, Number.POSITIVE_INFINITY);
    if (next.length === 0) break;
    for (const [id, record] of await store.fetchStepRecordsBatch(next)) records.set(id, record);
  }
  return findMixedProjectUnits(projects.map((id) => projectUnits(assignments.get(id), records)), drawnUnits(drawn));
}
