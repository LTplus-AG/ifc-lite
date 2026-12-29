/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A private working copy for one batch. Only the caller may install the resulting layer. */
import { ATTR, type IfcxFile, type IfcxNode, type IfcxSchema } from '../../types.js';
import { DraftScene } from './draft-scene.js';
import { DraftWriter } from './draft-writer.js';
import { ParamDraftError, ParamWriteError } from './errors.js';
import type { Move } from './placement.js';

export { ParamDraftError };
export type ParamPoint = readonly [number, number, number];
export type ParamDraftOp =
  | ({ op: 'move'; path: string } & Move)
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
  /** What each operation wrote to. */
  applied: { op: ParamDraftOp['op']; path: string }[];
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

/** Move and delete do not evaluate geometry. Apply the batch in order, all or none. */
export function applyParamDraftOps(content: ParamDraftContent, ops: readonly ParamDraftOp[]): ParamDraftResult {
  checkRevision(content, 0);
  const scene = new DraftScene(content.stack, content);
  const writer = new DraftWriter(scene);
  const applied: ParamDraftResult['applied'] = [];
  for (const [index, op] of ops.entries()) {
    try {
      writer.apply(op);
      applied.push({ op: op.op, path: op.path });
    } catch (error) {
      if (error instanceof ParamWriteError) throw new ParamDraftError(index, error.message, error.code);
      throw error;
    }
  }
  const { nodes, removed } = scene.changes();
  const schemas: Record<string, IfcxSchema> = {};
  if (!scene.hasSchema(ATTR.TRANSFORM) && nodes.some(node => node.attributes?.[ATTR.TRANSFORM])) {
    const row = { dataType: 'Array', arrayRestrictions: { value: { dataType: 'Real' } } } as const;
    const transform = { dataType: 'Array', arrayRestrictions: { value: row } } as const;
    schemas[ATTR.TRANSFORM] = { value: { dataType: 'Object', objectRestrictions: { values: { transform } } } };
  }
  const layer = content.state ? [] : scene.changes('stack').nodes;
  checkRevision(content, Math.max(0, ops.length - 1));
  return { applied, nodes, removed, schemas, layer };
}
