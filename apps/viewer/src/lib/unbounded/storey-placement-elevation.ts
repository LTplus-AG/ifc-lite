/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityBlockIndex } from './entity-block-index.js';
import { maskFileReader } from './shadowed-record-file.js';
import { splitStepArgs } from './step-record-decode.js';
import { fetchStepRecords, type UnboundedFileReader } from './step-record-fetch.js';
import { MAX_HYDRATION_BATCH_BYTES } from './unbounded-hydration-extract.js';
import type { ScanCompletePayload } from './unbounded-scan-protocol.js';
import { SPATIAL_STOREY } from './unbounded-spatial-tree.js';

/** Storey -> ObjectPlacement -> RelativePlacement -> Location: the attribute that leads to the next record. */
const PLACEMENT_STEPS = [5, 1, 0];

/** Z of a 3D point, 0 for a 2D one, NaN for anything else. */
function pointHeight(coordinates: string | undefined): number {
  const values = splitStepArgs(coordinates ?? '').map((value) => (value ? Number(value) : Number.NaN));
  if ((values.length !== 2 && values.length !== 3) || !values.every(Number.isFinite)) return Number.NaN;
  return values[2] ?? 0;
}

/**
 * Give each storey without `Elevation` the height of its placement, in file
 * units, by the same rule as `extractPlacementElevation` in the normal loader
 * (#14578). Reads only the records on the way, and nothing at all when every
 * storey has an elevation. The saved index keeps the file's own values, so an
 * index saved before this rule needs no new scan. Closing the model aborts
 * `signal`, which stops the reading. `unreadStoreys` counts those whose height
 * stays unknown because the reading reached its limits.
 */
export async function addPlacementElevations(
  file: UnboundedFileReader,
  index: Pick<ScanCompletePayload, 'spatialTree' | 'blocks' | 'unreadStoreys' | 'shadowedRecords'>,
  signal: AbortSignal,
): Promise<void> {
  const { nodes } = index.spatialTree;
  /** Storey id to the record it has reached. */
  let at = new Map(nodes
    .filter((node) => node.kind === SPATIAL_STOREY && !Number.isFinite(node.elevation))
    .map((node) => [node.expressId, node.expressId]));
  if (at.size === 0) return;
  const blocks = EntityBlockIndex.fromSerialized(index.blocks);
  const reader = maskFileReader(file, index.shadowedRecords);
  let unreadStoreys = 0;
  const readArgs = async () => {
    const { records, unread } = await fetchStepRecords(reader, blocks, [...at.values()], MAX_HYDRATION_BATCH_BYTES, signal);
    for (const id of at.values()) if (unread.has(id)) unreadStoreys++;
    return [...at].flatMap(([storey, id]) => {
      const record = records.get(id);
      return record ? [[storey, splitStepArgs(record.body)] as const] : [];
    });
  };
  for (const attribute of PLACEMENT_STEPS) {
    at = new Map((await readArgs()).flatMap(([storey, args]) => {
      const reference = /^#(\d+)$/.exec(args[attribute] ?? '');
      return reference ? [[storey, Number(reference[1])] as const] : [];
    }));
  }
  const heights = new Map((await readArgs()).map(([storey, args]) => [storey, pointHeight(args[0])]));
  index.unreadStoreys = unreadStoreys;
  index.spatialTree = {
    ...index.spatialTree,
    nodes: nodes.map((node) => ({ ...node, elevation: heights.get(node.expressId) ?? node.elevation })),
  };
}
