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
import type { UnitFrame, UnitScales } from './project-unit-classes.js';

export interface StepRecordReader {
  fetchStepRecordsBatch(ids: readonly number[]): Promise<Map<number, LocatedStepRecord>>;
}

/** The units a streamed file is drawn in, named by their scale: no project may declare them. */
function drawnUnits({ lengthScale, planeAngleToRadians }: UnitScales): ProjectDrawnUnits {
  return {
    length: { symbol: lengthScale === 1 ? 'm' : `${Number(lengthScale.toPrecision(7))} m`, siScale: lengthScale },
    angle: {
      symbol: planeAngleToRadians === 1 ? 'rad' : planeAngleToRadians === Math.PI / 180 ? '°' : `${Number(planeAngleToRadians.toPrecision(7))} rad`,
      siScale: planeAngleToRadians,
    },
  };
}

/** The size of the project's unit of one kind when it has the units `ids`, read by the rules of the geometry. */
function scaleOf(ids: readonly number[], kind: DrawnUnitKind, records: ReadonlyMap<number, UnitRecord>): ReturnType<typeof declaredUnitScale> {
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

/**
 * What the units are read for. `draw`: the size the geometry takes, and `null` where it refuses the unit, whatever its
 * name says. `compare`: with everything in one unit, a size that the file only suggests still tells whether that is right.
 */
type UnitUse = 'draw' | 'compare';

function projectUnit(kind: DrawnUnitKind, assignment: UnitRecord, records: ReadonlyMap<number, DecodedStepRecord>, use: UnitUse): ProjectUnit {
  const type = kind === 'length' ? '.LENGTHUNIT.' : '.PLANEANGLEUNIT.';
  const assigned = parseRefList(splitStepArgs(assignment.body)[0]);
  const ids = assigned
    .filter((id) => stripStepComments(splitStepArgs(records.get(id)?.body ?? '()')[1] ?? '').toUpperCase() === type);
  // A unit that the file lacks can be the length. The geometry passes over such an angle.
  if (ids.length === 0) return kind === 'length' && assigned.some((id) => !records.has(id)) ? null : undefined;
  const found = scaleOf(ids, kind, records);
  const read = found && (use === 'draw' || !found.guessed) ? found.scale : undefined;
  // Of several, the one that was taken. With none that can be used, one whose name tells its size, for a comparison.
  const used = read === undefined ? (use === 'compare' ? ids.find((id) => sizeByName(records.get(id)!)) : undefined)
    : ids.length === 1 ? ids[0] : ids.find((id) => scaleOf([id], kind, records)?.scale === read);
  if (used === undefined) return null;
  const record = records.get(used)!, siScale = read ?? sizeByName(record)!.size;
  const symbol = record.upperType === 'IFCSIUNIT' ? resolveExplicitUnit(used, records)?.symbol : conversionUnitSymbol(splitStepArgs(record.body)[2]);
  return { symbol: symbol || `${Number(siScale.toPrecision(7))} ${kind === 'length' ? 'm' : 'rad'}`, siScale };
}

/** A project and the units it declares. */
export interface ProjectWithUnits extends ProjectDrawnUnits {
  id: number;
  /** A record of its units was not found, so there may be more to them. */
  incomplete: boolean;
}

/** The projects the index found with the units each one declares, in the order of the file. */
export async function readProjectUnits(store: StepRecordReader, projectIds: readonly number[], use: UnitUse): Promise<ProjectWithUnits[]> {
  // As one batch: a file can hold thousands of projects, many in one block.
  const projects = [...(await store.fetchStepRecordsBatch(projectIds)).values()]
    // A repeated record can have put something else in the place of one.
    .filter((record) => record.upperType === 'IFCPROJECT')
    .sort((a, b) => a.byteOffset - b.byteOffset)
    .map((record) => ({ id: record.expressId, assignment: parseExplicitUnitRef(splitStepArgs(record.body)[8]).refId }));
  const assignments = await store.fetchStepRecordsBatch(projects.flatMap(({ assignment }) => assignment ?? []));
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
  return projects.map(({ id, assignment: ref }): ProjectWithUnits => {
    if (ref === null) return { id, length: undefined, angle: undefined, incomplete: false };
    const assignment = assignments.get(ref);
    // Declared, but nobody knows what.
    if (assignment?.upperType !== 'IFCUNITASSIGNMENT') return { id, length: null, angle: undefined, incomplete: !assignment };
    return {
      id, length: projectUnit('length', assignment, records, use), angle: projectUnit('angle', assignment, records, use),
      incomplete: parseRefList(splitStepArgs(assignment.body)[0]).some((unit) => !records.has(unit)),
    };
  });
}

/**
 * What the user has to know about the units of the projects the index found. `drawn` is the frame of the scan. With
 * `projectUnits`, each project is drawn in its own unit, and only one whose unit cannot be read is named (#14634).
 * Without, the scan could not tell which element belongs to which project, and everything is in one unit, which can
 * then be metres and degrees that no project declares.
 */
export async function readMixedProjectUnits(
  store: StepRecordReader, projectIds: readonly number[], drawn: UnitFrame,
): Promise<MixedProjectUnits[]> {
  if (projectIds.length < 2) return [];
  const projects = await readProjectUnits(store, projectIds, drawn.projectUnits ? 'draw' : 'compare'), scales = drawnUnits(drawn);
  if (!drawn.projectUnits) return findMixedProjectUnits(projects, scales);
  return (['length', 'angle'] as const).filter((kind) => projects.some((project) => project[kind] === null)).map((kind) => {
    const named = projects.find((project) => project[kind]?.siScale === scales[kind]!.siScale)?.[kind] ?? scales[kind]!;
    return { kind, units: [null], drawn: named.symbol, separate: true };
  });
}
