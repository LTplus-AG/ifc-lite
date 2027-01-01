/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Decides whether the projects of a streamed file have to be told apart, and does it (#14634). */

import { sameSize } from '../units/mixed-project-units.js';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { classifyOwners, readOwnershipEdges, readPartialEdges } from './project-ownership-scan.js';
import { ProductUnits, type UnitScales } from './project-unit-classes.js';
import { MAX_REPLAY_UNIT_IDS } from './replay-unit-decode.js';
import { maskFileReader } from './shadowed-record-file.js';
import type { DecodedStepRecord } from './step-record-decode.js';
import { fetchAllStepRecords, fetchStepRecords, UnreadRecordError, type UnboundedFileReader } from './step-record-fetch.js';
import { MAX_HYDRATION_BATCH_BYTES } from './unbounded-hydration-extract.js';
import { readProjectUnits, type ProjectWithUnits, type StepRecordReader } from './unbounded-project-units.js';
import type { ScanCompletePayload, ScanFrame } from './unbounded-scan-protocol.js';

export const sameScales = (a: UnitScales, b: UnitScales): boolean =>
  sameSize('length', a.lengthScale, b.lengthScale) && sameSize('angle', a.planeAngleToRadians, b.planeAngleToRadians);

const recordsOf = (file: UnboundedFileReader, blocks: SerializedEntityBlocks): StepRecordReader => {
  const index = EntityBlockIndex.fromSerialized(blocks);
  return { fetchStepRecordsBatch: ids => fetchAllStepRecords(ids, rest => fetchStepRecords(file, index, rest, MAX_HYDRATION_BATCH_BYTES)) };
};

/** The class of each project: the place of its units in `scales`. A later one takes from `first` what it lacks. */
function classesOf(projects: readonly ProjectWithUnits[], { lengthScale, planeAngleToRadians }: UnitScales) {
  const first = { lengthScale, planeAngleToRadians }, scales: UnitScales[] = [first];
  const classes = projects.map(({ length, angle }, i) => {
    if (i === 0) return 0;
    const own = { lengthScale: length?.siScale ?? lengthScale, planeAngleToRadians: angle?.siScale ?? planeAngleToRadians };
    const known = scales.findIndex(unit => unit.lengthScale === own.lengthScale && unit.planeAngleToRadians === own.planeAngleToRadians);
    return known < 0 ? scales.push(own) - 1 : known;
  });
  return { scales, classes, equal: scales.every(unit => sameScales(unit, first)) };
}

/**
 * The unit of every product when the projects do not share one. `first` holds the units of the first project: a later
 * one takes from it what it does not declare, or declares in a way that cannot be read. Equal projects give `undefined`
 * and cost the reading of their units. `null` when the projects cannot be told apart within the limits.
 */
async function planProductUnits(
  file: UnboundedFileReader, blocks: SerializedEntityBlocks, projectIds: readonly number[], first: UnitScales, onProgress: (() => void) | undefined,
): Promise<ProductUnits | null | undefined> {
  const projects = await readProjectUnits(recordsOf(file, blocks), projectIds, 'draw');
  const { scales, classes, equal } = classesOf(projects, first);
  if (equal) return undefined;
  const edges = await readOwnershipEdges(file);
  return edges && ProductUnits.of(classifyOwners(edges, projects.map(({ id }) => id), classes, { onProgress }), scales);
}

/** The start of a file, and its end if that is not all of it. */
export interface ScoutedBytes {
  head: Uint8Array;
  tail: Uint8Array;
  /** The three bytes before `tail`. */
  preceding: Uint8Array;
  blocks: SerializedEntityBlocks;
  /** The projects and units in both, in the order of the file. */
  unitRecords: ReadonlyMap<number, DecodedStepRecord>;
}

/**
 * The same from what the scout has read, for the first picture. Then only products that are known to belong to a project
 * with known units count as owned. Nothing tells of a project that stands between the start and the end.
 */
export async function planScoutedUnits(
  { head, tail, preceding, blocks, unitRecords }: ScoutedBytes, projectIds: readonly number[], first: UnitScales,
): Promise<ProductUnits | null | undefined> {
  const file: UnboundedFileReader = {
    size: head.length, slice: (start = 0, end = head.length) => ({ arrayBuffer: async () => head.slice(start, end).buffer }),
  };
  if (!tail.length) return planProductUnits(file, blocks, projectIds, first, undefined);
  const order = new Map([...unitRecords.keys()].map((id, i) => [id, i])), rest = recordsOf(file, blocks);
  const projects = await readProjectUnits({
    async fetchStepRecordsBatch(ids) {
      const records = await rest.fetchStepRecordsBatch(ids.filter(id => !unitRecords.has(id)));
      for (const id of ids) if (unitRecords.has(id)) records.set(id, { ...unitRecords.get(id)!, byteOffset: order.get(id)! });
      return records;
    },
  }, projectIds, 'draw');
  const unknown = ({ length, angle, incomplete }: ProjectWithUnits, i: number) =>
    i > 0 && (length === null || angle === null || (incomplete && (length === undefined || angle === undefined)));
  const { scales, classes, equal } = classesOf(projects, first);
  if (equal && !projects.some(unknown)) return undefined;
  return ProductUnits.of(classifyOwners(readPartialEdges(head, tail, preceding), projects.map(({ id }) => id),
    classes.map((unit, i) => unknown(projects[i]!, i) ? undefined : unit), { partial: true }), scales);
}

/** Every project is drawn in one unit then, and the load report says so if they declare different ones. */
export const keepsOneUnit = (reason: unknown) => console.warn('[unbounded-scan] could not tell the projects of the file apart; it is drawn in one unit:', reason);

/** Tells the driver that the worker still reads. */
function watched(file: File, onRead: (() => void) | undefined): UnboundedFileReader {
  return {
    size: file.size,
    slice: (start, end) => ({
      async arrayBuffer() {
        const bytes = await file.slice(start, end).arrayBuffer();
        onRead?.();
        return bytes;
      },
    }),
  };
}

/**
 * The units of a file with several projects (#14634): those of its first project, and the one of each product when they
 * differ. `undefined` when the first scan was right for all of them, or when they cannot be told apart.
 */
export async function unitsOfProjects(
  file: File, frame: ScanFrame, shadowedRecords: File | undefined, blocks: ScanCompletePayload['blocks'],
  projectIds: ReadonlySet<number>, first: UnitScales, onRead: (() => void) | undefined,
): Promise<{ products?: ProductUnits } | undefined> {
  if (projectIds.size > MAX_REPLAY_UNIT_IDS) { keepsOneUnit('too many projects'); return undefined; }
  try {
    const products = await planProductUnits(maskFileReader(watched(file, onRead), shadowedRecords), blocks, [...projectIds], first, onRead);
    if (products) return { products };
    if (products === null) { keepsOneUnit('too many relations, or the ids of the projects alternate'); return undefined; }
  } catch (error) {
    if (!(error instanceof UnreadRecordError)) throw error;
    keepsOneUnit(error);
    return undefined;
  }
  // All projects agree. The scout may still have read another unit, as it sees only the start and the end.
  const scanned = { lengthScale: frame.lengthScale, planeAngleToRadians: frame.planeAngleToRadians ?? first.planeAngleToRadians };
  return sameScales(first, scanned) ? undefined : {};
}
