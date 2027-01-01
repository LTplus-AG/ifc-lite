/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Decides whether the projects of a streamed file have to be told apart, and does it (#14634). */

import { sameSize } from '../units/mixed-project-units.js';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { classifyOwners, MAX_OWNERSHIP_EDGES, readOwnershipEdges } from './project-ownership-scan.js';
import { ProductUnits, type UnitScales } from './project-unit-classes.js';
import { MAX_REPLAY_UNIT_IDS } from './replay-unit-decode.js';
import { maskFileReader } from './shadowed-record-file.js';
import { fetchAllStepRecords, fetchStepRecords, UnreadRecordError, type UnboundedFileReader } from './step-record-fetch.js';
import { MAX_HYDRATION_BATCH_BYTES } from './unbounded-hydration-extract.js';
import { readProjectUnits } from './unbounded-project-units.js';
import type { ScanCompletePayload, ScanFrame } from './unbounded-scan-protocol.js';

export const sameScales = (a: UnitScales, b: UnitScales): boolean =>
  sameSize('length', a.lengthScale, b.lengthScale) && sameSize('angle', a.planeAngleToRadians, b.planeAngleToRadians);

/**
 * The unit of every product when the projects do not share one. `first` holds the units of the first project: a later
 * one takes from it what it does not declare, or declares in a way that cannot be read. Equal projects give `undefined`
 * and cost the reading of their units. `null` when the projects cannot be told apart within the limits.
 */
export async function planProductUnits(
  file: UnboundedFileReader, blocks: SerializedEntityBlocks, projectIds: readonly number[], first: UnitScales, maxEdges = MAX_OWNERSHIP_EDGES,
): Promise<ProductUnits | null | undefined> {
  const index = EntityBlockIndex.fromSerialized(blocks);
  const projects = await readProjectUnits({
    fetchStepRecordsBatch: ids => fetchAllStepRecords(ids, rest => fetchStepRecords(file, index, rest, MAX_HYDRATION_BATCH_BYTES)),
  }, projectIds);
  const scales: UnitScales[] = [{ lengthScale: first.lengthScale, planeAngleToRadians: first.planeAngleToRadians }];
  const classes = projects.map(({ length, angle }, i) => {
    if (i === 0) return 0;
    const own = { lengthScale: length?.siScale ?? first.lengthScale, planeAngleToRadians: angle?.siScale ?? first.planeAngleToRadians };
    const known = scales.findIndex(unit => unit.lengthScale === own.lengthScale && unit.planeAngleToRadians === own.planeAngleToRadians);
    return known < 0 ? scales.push(own) - 1 : known;
  });
  if (scales.every(unit => sameScales(unit, first))) return undefined;
  const edges = await readOwnershipEdges(file, maxEdges);
  return edges && ProductUnits.of(classifyOwners(edges, projects.map(({ id }) => id), classes), scales);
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
    const products = await planProductUnits(maskFileReader(watched(file, onRead), shadowedRecords), blocks, [...projectIds], first);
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
