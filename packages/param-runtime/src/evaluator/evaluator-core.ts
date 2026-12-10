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
    const meshes = result.children.map(({ name, invisible, mesh }) => ({ name, invisible, ...mesh }));
    return { status: 'ok', sourceHash: result.sourceHash, records: result.records, meshes };
  }
  if (result.status === 'pending') {
    return { status: 'pending', message: result.path ? `${result.message} (${result.path})` : result.message };
  }
  const location = [result.path, result.at && `at ${result.at}`].filter(Boolean).join(' ');
  const message = location ? `${result.message} (${location})` : result.message;
  return { status: 'failed', message, code: result.code };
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
