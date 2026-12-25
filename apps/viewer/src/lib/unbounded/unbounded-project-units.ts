/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds projects in different units (#14566) in a streamed file, whose records are read from disk on demand. */

import {
  findMixedProjectUnits, type DrawnUnitKind, type MixedProjectUnits, type ProjectDrawnUnits, type ProjectUnit,
} from '../units/mixed-project-units.js';
import { declaredUnitScale, nextInChain, sizeByName, type UnitRecord } from './scout-unit-scales.js';
import { parseRefList, splitStepArgs, stripStepComments, type DecodedStepRecord } from './step-record-decode.js';
import type { LocatedStepRecord } from './step-record-fetch.js';
import { collectNextUnitHopRefs, conversionUnitSymbol, parseExplicitUnitRef, resolveExplicitUnit } from './step-unit-decode.js';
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
      symbol: planeAngleToRadians === 1 ? 'rad' : planeAngleToRadians === Math.PI / 180 ? '°' : `${Number(planeAngleToRadians.toPrecision(7))} rad`,
      siScale: planeAngleToRadians,
    },
  };
}

/** The size of the project's unit of one kind when it has the units `ids`, read by the rules of the geometry. */
function scaleOf(ids: readonly number[], kind: DrawnUnitKind, records: ReadonlyMap<number, UnitRecord>): number | undefined {
  const found = new Map<number, UnitRecord>();
  for (const unit of ids) {
    for (let id: number | undefined = unit; id !== undefined && !found.has(id);) {
      const record = records.get(id);
      if (!record) break;
      found.set(id, record);
      id = nextInChain(record);
    }
  }
  // Two numbers that none of the units has, and none names.
  const taken = new Set([...found.values()].flatMap((record) => [record.expressId, ...parseRefList(record.body)]));
  const [project, assignment] = Array.from({ length: taken.size + 2 }, (_, i) => i + 1).filter((id) => !taken.has(id)) as [number, number];
  found.set(project, { expressId: project, upperType: 'IFCPROJECT', body: `($,$,$,$,$,$,$,$,#${assignment})` });
  found.set(assignment, { expressId: assignment, upperType: 'IFCUNITASSIGNMENT', body: `((${ids.map((id) => `#${id}`).join(',')}))` });
  return declaredUnitScale(found, project, kind);
}

function projectUnit(kind: DrawnUnitKind, assignment: UnitRecord, records: ReadonlyMap<number, DecodedStepRecord>): ProjectUnit {
  const type = kind === 'length' ? '.LENGTHUNIT.' : '.PLANEANGLEUNIT.';
  const ids = parseRefList(splitStepArgs(assignment.body)[0])
    .filter((id) => stripStepComments(splitStepArgs(records.get(id)?.body ?? '()')[1] ?? '').toUpperCase() === type);
  if (ids.length === 0) return undefined;
  const read = scaleOf(ids, kind, records);
  // Of several, the one that was taken. With none that can be used, one whose name tells its size.
  const used = read === undefined ? ids.find((id) => sizeByName(records.get(id)!))
    : ids.length === 1 ? ids[0] : ids.find((id) => scaleOf([id], kind, records) === read);
  if (used === undefined) return null;
  const record = records.get(used)!, siScale = read ?? sizeByName(record)!.size;
  const symbol = record.upperType === 'IFCSIUNIT' ? resolveExplicitUnit(used, records)?.symbol : conversionUnitSymbol(splitStepArgs(record.body)[2]);
  return { symbol: symbol || `${Number(siScale.toPrecision(7))} ${kind === 'length' ? 'm' : 'rad'}`, siScale };
}

function projectUnits(assignment: DecodedStepRecord | undefined, records: ReadonlyMap<number, DecodedStepRecord>): ProjectDrawnUnits {
  if (assignment?.upperType !== 'IFCUNITASSIGNMENT') return { length: undefined, angle: undefined };
  return { length: projectUnit('length', assignment, records), angle: projectUnit('angle', assignment, records) };
}

/**
 * The mixed units of the projects the index found, in file order. `drawn` is the
 * scale the scout read. It only looks at the start and the end of the file, so
 * that can be the unit of a later project, or metres and degrees, which no
 * project may declare.
 */
export async function readMixedProjectUnits(
  store: StepRecordReader, projectIds: readonly number[], drawn: DrawnScales,
): Promise<MixedProjectUnits[]> {
  if (projectIds.length < 2) return [];
  // As one batch: a file can hold thousands of projects, many in one block.
  const projects = [...(await store.fetchStepRecordsBatch(projectIds)).values()]
    .sort((a, b) => a.byteOffset - b.byteOffset)
    .map((record) => parseExplicitUnitRef(splitStepArgs(record.body)[8]).refId);
  const assignments = await store.fetchStepRecordsBatch(projects.filter((id) => id !== null));
  const records = await store.fetchStepRecordsBatch(
    [...assignments.values()].flatMap((record) => parseRefList(splitStepArgs(record.body)[0])));
  // A unit leads to its conversion measure, and that to the measure's own unit. The geometry follows eight units
  // below the project's own. A record that the file lacks is asked for once.
  const asked = new Set<number>();
  for (let hop = 0; hop < 18; hop++) {
    const next = collectNextUnitHopRefs(records, Number.POSITIVE_INFINITY).filter((id) => !asked.has(id));
    if (next.length === 0) break;
    for (const id of next) asked.add(id);
    for (const [id, record] of await store.fetchStepRecordsBatch(next)) records.set(id, record);
  }
  return findMixedProjectUnits(projects.map((id) => projectUnits(id === null ? undefined : assignments.get(id), records)), drawnUnits(drawn));
}
