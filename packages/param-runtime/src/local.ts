/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the parametric writer of `@ifc-lite/ifcx` evaluates with, in the thread that calls it: the values with the
 * `ifcx-param` package and the geometry with `@ifc-lite/wasm/ifcx-param`. The caller loads both, and can end its
 * thread to stop an evaluation. The module itself loads neither.
 */

import type { EvaluationFile, Evaluator, ParamFailure, ParamWriterHost } from '@ifc-lite/ifcx';
import type { IfcxParamFile } from '@ifc-lite/wasm/ifcx-param';
import { evaluateOnApi } from './evaluator/evaluator-core.js';

interface Entry { message: string; diagnostic?: { code?: string; path?: string; at?: string; check?: string } }
interface Report { diagnostics: readonly Entry[]; unsupported: readonly Entry[]; pending?: readonly Entry[] }
interface FlexedValues extends Report {
  sourceHash?: string;
  properties?: Readonly<Record<string, unknown>>;
  derived: Readonly<Record<string, unknown>>;
  ports?: Readonly<Record<string, unknown>>;
}
interface ValuesDocument {
  readonly canonical: string;
  flex(values: Readonly<Record<string, unknown>>, options: { representations: string[]; part: 'values' }): FlexedValues;
  free(): void;
}

/** The parts of the `ifcx-param` package that are used, loaded by the caller. */
export interface ValuesEvaluator {
  version(): string;
  load(doc: string | object, documents: readonly string[], options: { meshes: readonly string[] }): { ok: true; document: ValuesDocument } | ({ ok: false } & Report);
}

type KernelFile = Pick<IfcxParamFile, 'evaluate' | 'free'>;
export interface LocalKernel { IfcxParamFile: new (documents: string[], meshes: string[]) => KernelFile }

/** The text of a failed check is in the definition, the rest in the report. */
function describe({ message, diagnostic }: Entry, definition?: string): { message: string; code?: string } {
  const id = diagnostic?.check?.split('/').at(-1);
  if (id === undefined || definition === undefined) return { message, ...(diagnostic?.code && { code: diagnostic.code }) };
  const { checks } = JSON.parse(definition) as { checks?: Record<string, { message?: { en?: string } }> };
  const text = checks?.[id]?.message?.en;
  return { message: text ? `${message}: ${text}` : message, code: 'check' };
}

function failureOf(report: Report, definition?: string): ParamFailure {
  const first = report.diagnostics[0] ?? report.unsupported[0];
  if (first) return { status: 'failed', ...describe(first, definition) };
  const stopped = report.pending?.[0];
  return stopped ? { status: 'pending', message: stopped.message } : { status: 'failed', message: 'The evaluator gave no result' };
}

/** The half of a `ParamWriterHost` that reads values and makes no geometry. */
export type LocalValues = Required<Pick<ParamWriterHost, 'id' | 'values' | 'canonical'>> & {
  /** Free the loaded document for this file and refuse subsequent requests with the same identity. */
  release(file: EvaluationFile): void;
  dispose(): void;
};

function valuesSession(evaluator: ValuesEvaluator) {
  const version = evaluator.version();
  if (version !== '0.6.0') throw new Error(`Expected ifcx-param 0.6.0, got ${version}`);
  const released = new WeakSet<EvaluationFile>();
  let disposed = false;
  function check(file: EvaluationFile): void {
    if (disposed) throw new Error('The local IFCX evaluator is disposed');
    if (released.has(file)) throw new Error('The IFCX evaluation file was released');
  }

  // Keep only the last definition. Its loaded dependencies belong to this file identity.
  let held: { definition: string; file: EvaluationFile; document: ValuesDocument } | undefined;
  function drop(): void {
    const previous = held;
    held = undefined;
    previous?.document.free();
  }
  const api: LocalValues = {
    id: `ifcx-param@${version}`,
    async values({ definition, file, values, profile }) {
      check(file);
      if (held?.definition !== definition || held.file !== file) {
        drop();
        const loaded = evaluator.load(definition, file.documents, { meshes: file.meshes });
        if (!loaded.ok) return failureOf(loaded);
        held = { definition, file, document: loaded.document };
      }
      try {
        const result = held.document.flex(values, { representations: [...profile], part: 'values' });
        const { sourceHash, properties = {}, derived, ports } = result;
        if (sourceHash === undefined || result.diagnostics.length || result.unsupported.length || result.pending?.length) {
          return failureOf(result, definition);
        }
        return { status: 'ok', sourceHash, properties, derived, ...(ports && { ports }) };
      } catch (error) {
        drop();
        throw error;
      }
    },
    async canonical(definition, file) {
      check(file);
      if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
        return { status: 'failed', message: 'It is not a JSON object' };
      }
      const loaded = evaluator.load(definition, file.documents, { meshes: file.meshes });
      if (!loaded.ok) return failureOf(loaded);
      try {
        return { status: 'ok', json: loaded.document.canonical };
      } finally {
        loaded.document.free();
      }
    },
    release(file) {
      released.add(file);
      if (held?.file === file) drop();
    },
    dispose() {
      disposed = true;
      drop();
    },
  };
  return { api, check };
}

export function createLocalValues(evaluator: ValuesEvaluator): LocalValues {
  return valuesSession(evaluator).api;
}

/** Both evaluators share a file lifetime. The writer releases each file and the caller disposes the host. */
export function createLocalParamHost(kernel: LocalKernel, evaluator: ValuesEvaluator): ParamWriterHost & { dispose(): void } {
  const { api, check } = valuesSession(evaluator);
  const files = new Map<EvaluationFile, KernelFile>();
  const geometry: Required<Evaluator> = {
    async evaluate({ file, definitionDigest, nodesJson, profile, occurrence }) {
      check(file);
      try {
        let current = files.get(file);
        if (!current) {
          current = new kernel.IfcxParamFile([...file.documents], [...file.meshes]);
          files.set(file, current);
        }
        return evaluateOnApi(current, { definitionDigest, path: occurrence.node.path, nodesJson, profile });
      } catch (error) {
        geometry.release(file);
        throw error;
      }
    },
    release(file) {
      const current = files.get(file);
      files.delete(file);
      try {
        api.release(file);
      } finally {
        current?.free();
      }
    },
  };
  return {
    id: api.id, values: api.values, canonical: api.canonical, evaluator: geometry,
    dispose() {
      // One failed destructor must not strand the remaining file handles.
      const errors: unknown[] = [];
      try { api.dispose(); } catch (error) { errors.push(error); }
      for (const file of files.keys()) {
        try { geometry.release(file); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, 'Failed to dispose the local IFCX evaluator');
    },
  };
}
