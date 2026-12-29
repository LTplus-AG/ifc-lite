/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the shapes of a reopened model fit into memory when it is turned or shifted (#14787).
 *
 * Reopened, a model costs no memory for its ordinary shapes. Turned, it costs what a first opening costs, and
 * the unturned copy of its vertices. A tab that runs out of memory is closed without a word, so this is asked first.
 */

import { localIfcBudget } from '@/hooks/ingest/localIfcAdmission';
import type { FederatedModel } from '@/store/types';
import { keepsFlatMeshesStored } from './stored-flat-meshes';

/** Position and normal, as 32-bit floats. */
const VERTEX_BYTES = 24;
/** Three 32-bit indices. */
const TRIANGLE_BYTES = 12;

type Size = { totalVertices: number; totalTriangles: number } | null | undefined;
const shapeBytes = (size: Size) => (size?.totalVertices ?? 0) * VERTEX_BYTES + (size?.totalTriangles ?? 0) * TRIANGLE_BYTES;

/**
 * Whether the shapes of the models in `reading` will probably fit beside those of the other open `models`: the stored
 * file, what is decoded from it, and the unturned vertices. An estimate from the counts of the stored copy, against
 * the budget of `localIfcAdmission.ts`. A browser never reports more than 8 GiB, so that is the most it assumes.
 */
export function shapesProbablyFit(models: Iterable<FederatedModel>, reading: ReadonlySet<string>, deviceMemoryGB?: number): boolean {
  let bytes = 0;
  for (const model of models) {
    const size = model.geometryResult;
    if (reading.has(model.id)) bytes += 2 * shapeBytes(size) + (size?.totalVertices ?? 0) * VERTEX_BYTES;
    else if (!keepsFlatMeshesStored(model)) bytes += shapeBytes(size);
  }
  return bytes <= localIfcBudget(deviceMemoryGB).budget;
}
