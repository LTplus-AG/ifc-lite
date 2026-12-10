/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { evaluateIfcxParamSlice } from '@ifc-lite/wasm/ifcx-param';
import type { WorkerInput, WorkerResult } from './evaluator-protocol.js';

export function evaluateOnApi(
  evaluate: typeof evaluateIfcxParamSlice,
  { definitionJson, valuesJson, profile }: WorkerInput,
): WorkerResult {
  const result = evaluate(definitionJson, valuesJson, [...profile]);
  if (result.status === 'ok') {
    const meshes = result.children.map(({ name, mesh }) => ({ name, ...mesh }));
    return { status: 'ok', sourceHash: result.sourceHash, records: result.records, meshes };
  }
  const { message, path } = result;
  const detail = path ? `${message} (${path})` : message;
  if (result.status === 'pending') return { status: 'pending', message: detail };
  return { status: 'failed', message: detail, code: result.code };
}

export function meshTransferables(result: WorkerResult): ArrayBuffer[] {
  if (result.status !== 'ok') return [];
  const buffers = new Set<ArrayBuffer>();
  for (const { positions, indices } of result.meshes) {
    if (positions.buffer instanceof ArrayBuffer) buffers.add(positions.buffer);
    if (indices.buffer instanceof ArrayBuffer) buffers.add(indices.buffer);
  }
  return [...buffers];
}
