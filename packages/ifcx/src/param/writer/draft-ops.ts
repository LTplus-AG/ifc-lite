/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Places, moves, changes and deletes parametric occurrences in a draft layer. The caller gives what the draft lies on
 * and what it holds, and gets back the nodes to write; nothing here writes a file or publishes a layer.
 */

import type { IfcxFile, IfcxNode, IfcxSchema } from '../../types.js';
import { CarrierError } from '../inputs-hash.js';
import { DraftDocuments, type ParamWriterHost } from './bake-occurrence.js';
import { ParamDraftError, ParamWriteError } from './errors.js';
import { DraftScene } from './draft-scene.js';
import { DraftWriter } from './draft-writer.js';
import { schemasFor } from './schemas.js';

export { ParamDraftError };
export type ParamPoint = readonly [number, number, number];

/** Values by input id: a number in SI, `{q, u}`, a member id, or `{ref}` or `{uri}` of a material. Null unsets one. */
export type ParamInputs = Readonly<Record<string, unknown>>;

export type ParamDraftOp =
  | {
    op: 'place';
    /** Path of the storey it is in. */
    storey: string;
    /** Path of a type node. */
    type?: string;
    /** Without a type: `<id>@<version>` of a definition the file holds, or a definition document. */
    definition?: unknown;
    /** Metres in the frame of the storey, Z up. */
    position: ParamPoint;
    /** Degrees about the vertical axis, counter-clockwise from above. */
    rotation?: number;
    inputs?: ParamInputs;
    name?: string;
    /** Path of the new node; a UUID by default. */
    path?: string;
  }
  /** `position` and `rotation` as for `place`. What is not given stays as it is in the frame of the storey, and without `storey` also the parent. */
  | { op: 'move'; path: string; position?: ParamPoint; rotation?: number; storey?: string }
  | { op: 'set_inputs'; path: string; inputs: ParamInputs }
  | { op: 'delete'; path: string };

export interface ParamDraftContent {
  /** The layers below the draft, weakest first. */
  stack: readonly IfcxFile[];
  /** What the draft adds to them, or `state`: all it holds, the stack included. */
  draft?: readonly IfcxNode[];
  state?: IfcxFile;
  /** Compare the captured stack and draft revision to the live ones. Check again before committing. */
  isCurrent?: () => boolean;
}

export interface ParamDraftResult {
  /** What each operation wrote to. `type` is the type node of a placed occurrence. */
  applied: { op: ParamDraftOp['op']; path: string; type?: string }[];
  /** What the draft has to state now, a null taking a member away. */
  nodes: IfcxNode[];
  /** Nodes the draft alone holds and no longer needs. */
  removed: string[];
  /** Everything the draft states over its stack, or [] when the caller supplied a full state. */
  layer: IfcxNode[];
  /** Schemas of the keys in `nodes` that the stack does not have. */
  schemas: Record<string, IfcxSchema>;
}

function checkRevision(content: ParamDraftContent, index: number): void {
  if (content.isCurrent && !content.isCurrent()) {
    throw new ParamDraftError(index, 'The model or draft has changed', 'stale');
  }
}

function batchError(index: number, error: unknown): ParamDraftError {
  if (error instanceof ParamDraftError) return error;
  if (error instanceof ParamWriteError || error instanceof CarrierError) return new ParamDraftError(index, error.message, error.code);
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Draft evaluation failed';
  return new ParamDraftError(index, message, 'evaluation');
}

/** Applies operations in order, all or none. Only place and set_inputs need an evaluation host. */
export async function applyParamDraftOps(
  content: ParamDraftContent, ops: readonly ParamDraftOp[], host?: ParamWriterHost,
): Promise<ParamDraftResult> {
  let index = 0;
  const check = () => checkRevision(content, index);
  check();
  const scene = new DraftScene(content.stack, content);
  const documents = new DraftDocuments(host, check);
  const writer = new DraftWriter(scene, documents);
  const applied: ParamDraftResult['applied'] = [];
  let failure: ParamDraftError | undefined;
  try {
    for (const [at, op] of ops.entries()) {
      index = at;
      check();
      const result = await writer.apply(op);
      check();
      applied.push({ op: op.op, ...result });
    }
  } catch (error) {
    failure = batchError(index, error);
  } finally {
    try {
      documents.release();
    } catch (error) {
      // A cleanup error must not hide the original operation or stale revision.
      failure ??= batchError(index, error);
    }
  }
  check();
  if (failure) throw failure;
  const { nodes, removed } = scene.changes();
  const stated = nodes.flatMap(node => Object.keys(node.attributes ?? {}).filter(key => node.attributes![key] !== null));
  const lacking = stated.filter(key => !key.startsWith('ifclite::') && !scene.hasSchema(key));
  const schemas = schemasFor(lacking, writer.schemas);
  const layer = content.state ? [] : scene.changes('stack').nodes;
  check();
  return { applied, nodes, removed, schemas, layer };
}
