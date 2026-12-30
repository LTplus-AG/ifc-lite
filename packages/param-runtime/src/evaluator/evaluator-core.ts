/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxParamFile } from '@ifc-lite/wasm/ifcx-param';
import type { EvaluatorWorkerInbound, EvaluatorWorkerOutbound, WorkerInput, WorkerResult } from './evaluator-protocol.js';

type EvaluateMessage = Extract<EvaluatorWorkerInbound, { type: 'evaluate' }>;
type ParamFile = Pick<IfcxParamFile, 'evaluate' | 'free'>;

export function evaluateOnApi(file: ParamFile, { definitionDigest, path, nodesJson, profile }: WorkerInput): WorkerResult {
  const result = file.evaluate(definitionDigest, path, nodesJson, [...profile]);
  if (result.status === 'ok') {
    const meshes = result.children.map(({ name, invisible, mesh }) => ({ name, invisible, ...mesh }));
    return { status: 'ok', sourceHash: result.sourceHash, bakeProfileDigest: result.bakeProfileDigest, records: result.records, meshes };
  }
  if (result.status === 'pending') {
    // `#` is the whole definition, which says nothing.
    return { status: 'pending', message: result.path === '#' ? result.message : `${result.message} (${result.path})` };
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

/** The open files of a worker. Each keeps its loaded documents and what is left of its per-file limits. */
export function createParamFiles(create: (documents: string[], meshes: string[]) => ParamFile) {
  const files = new Map<number, ParamFile>();
  return {
    /**
     * Answer one evaluation. An engine fault is rethrown: the worker's error event then kills
     * the worker, and the client replaces it and cools down that definition. Any other
     * failure (a binding error, a bad argument) becomes an error reply on a healthy worker.
     */
    evaluate({ id, file, open, input }: EvaluateMessage): { message: EvaluatorWorkerOutbound; transfer: ArrayBuffer[] } {
      try {
        let current = files.get(file);
        if (!current) {
          if (!open) throw new Error('IFCX evaluator worker does not hold this file');
          files.set(file, current = create([...open.documents], [...open.meshes]));
        }
        const result = evaluateOnApi(current, input);
        return { message: { type: 'result', id, result }, transfer: meshTransferables(result) };
      } catch (error) {
        if (isEngineFault(error)) throw error;
        return { message: { type: 'error', id, message: errorMessage(error) }, transfer: [] };
      }
    },
    release(file: number): void {
      files.get(file)?.free();
      files.delete(file);
    },
  };
}
