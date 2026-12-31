/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { paramRecord } from './inputs-hash.js';

export interface DefinitionRequest {
  /** Canonical bytes of the definition. */
  definitionJson: string;
  definitionDigest: string;
  /** Canonical JSON of the definitions and packages it reads, and of the meshes it places, as far as the file has them. */
  documents: readonly string[];
  meshes: readonly string[];
  /** Stored values by input id. What is not among them takes its default. */
  values: Readonly<Record<string, unknown>>;
  representations: readonly string[];
  handedness?: 'normal' | 'mirrored';
}

/** What evaluating one instance gives, before anything is meshed. */
export interface EvaluatedInstance {
  sourceHash: string;
  /** The record set of ifcx-param: `representations`, and `envelopes` when there are any. */
  records: Readonly<Record<string, unknown>>;
  /** The instances that the definition generates, by use site. */
  sharedChildren: Readonly<Record<string, unknown>>;
}

export type DefinitionResult = ({ status: 'ok' } & EvaluatedInstance) | { status: 'failed'; message: string };

/** Evaluates a definition to the records of its solids, for which it needs no geometry kernel. */
export interface DefinitionEvaluator {
  evaluate(request: DefinitionRequest): Promise<DefinitionResult>;
}

/** An evaluated instance as an evaluator returned it, `undefined` when it is none. */
export function readInstance(value: unknown): EvaluatedInstance | undefined {
  const { sourceHash, records, sharedChildren = {} } = paramRecord(value) ?? {};
  const set = paramRecord(records);
  const children = paramRecord(sharedChildren);
  return typeof sourceHash === 'string' && set && children ? { sourceHash, records: set, sharedChildren: children } : undefined;
}

interface Entry { message: string }

interface Report {
  diagnostics: readonly Entry[];
  unsupported: readonly Entry[];
  pending?: readonly Entry[];
  truncated?: Readonly<Record<string, number>>;
}

interface FlexDocument {
  flex(values: Readonly<Record<string, unknown>>, options: {
    representations: string[]; part: 'geometry'; handedness?: 'normal' | 'mirrored'; maxBytes?: number;
  }): Report & { sourceHash?: string };
}

/** The part of the package `ifcx-param` that this uses. Its wasm module has to be loaded first. */
export interface IfcxParamModule {
  load(definition: string, documents: readonly string[], options: { meshes: readonly string[]; maxBytes?: number }):
    { ok: true; document: FlexDocument } | ({ ok: false } & Report);
}

function messageOf({ diagnostics, unsupported, pending = [], truncated }: Report): string {
  const [first, ...others] = [...diagnostics, ...unsupported, ...pending];
  if (truncated && Object.keys(truncated).length) return `${first?.message ?? 'The evaluation'} (truncated report)`;
  return `${first?.message ?? 'no reason given'}${others.length ? `, and ${others.length} more` : ''}`;
}

/** Use the initialized ifcx-param package. Optional maxBytes limits the diagnostic report. */
export function ifcxParamEvaluator({ load }: IfcxParamModule, maxBytes?: number): DefinitionEvaluator {
  const loaded = new Map<string, { read: readonly string[]; result: ReturnType<IfcxParamModule['load']> }>();
  return {
    async evaluate({ definitionJson, definitionDigest, documents, meshes, values, representations, handedness }) {
      const read = [definitionJson, String(documents.length), ...documents, ...meshes];
      let last = loaded.get(definitionDigest);
      // Another file may hold the same definition without all that it reads.
      if (last?.read.length !== read.length || !last.read.every((text, i) => text === read[i])) {
        loaded.set(definitionDigest, last = { read, result: load(definitionJson, documents, { meshes, maxBytes }) });
      }
      const { result } = last;
      if (!result.ok) return { status: 'failed', message: messageOf(result) };
      const flexed = result.document.flex(values, { representations: [...representations], part: 'geometry', handedness, maxBytes });
      // A partial answer can carry records. Never present those as an evaluated solid.
      if (flexed.diagnostics.length || flexed.unsupported.length || flexed.pending?.length || Object.keys(flexed.truncated ?? {}).length) {
        return { status: 'failed', message: messageOf(flexed) };
      }
      const instance = readInstance(flexed);
      return instance ? { status: 'ok', ...instance } : { status: 'failed', message: messageOf(flexed) };
    },
  };
}
