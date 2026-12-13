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

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** A fault that leaves the WASM instance unusable: a trap, a stack overflow or out of memory. */
function isEngineFault(error: unknown): boolean {
  return error instanceof WebAssembly.RuntimeError || error instanceof RangeError
    || (error instanceof Error && error.name === 'InternalError')
    // SpiderMonkey throws out-of-memory as a bare string.
    || error === 'out of memory';
}

/**
 * Answer one evaluation. An engine fault is rethrown: the worker's error event then kills
 * the worker, and the client replaces it and cools down that definition. Any other
 * failure (a binding error, a bad argument) becomes an error reply on a healthy worker.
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
    if (isEngineFault(error)) throw error;
    return { message: { type: 'error', id, message: errorMessage(error) }, transfer: [] };
  }
}
