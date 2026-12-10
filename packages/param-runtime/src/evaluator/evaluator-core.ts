/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { evaluateIfcxParamSlice } from '@ifc-lite/wasm/ifcx-param';
import type { EvaluatorWorkerOutbound, WorkerInput, WorkerResult } from './evaluator-protocol.js';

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

/**
 * Answer one evaluation. The binding raises its deliberate failures as strings, which
 * become an error reply. An `Error` is an engine fault (a WASM trap, a stack overflow)
 * that leaves the instance unusable, so it is rethrown: the worker's error event then
 * kills the worker, and the client replaces it and cools down that definition.
 */
export function answerEvaluation(
  evaluate: typeof evaluateIfcxParamSlice,
  id: number,
  input: WorkerInput,
): { message: EvaluatorWorkerOutbound; transfer: ArrayBuffer[] } {
  try {
    const result = evaluateOnApi(evaluate, input);
    return { message: { type: 'result', id, result }, transfer: meshTransferables(result) };
  } catch (error) {
    if (error instanceof Error) throw error;
    return { message: { type: 'error', id, message: String(error) }, transfer: [] };
  }
}
