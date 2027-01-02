/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { validatePropertyDataType } from '@ifc-lite/export';
import type { BimBackend, EntityRef } from '../types.js';

/** bim.mutate — Property editing with undo/redo */
export class MutateNamespace {
  constructor(private backend: Pick<BimBackend, 'mutate'>) {}

  /** Asynchronous batches in flight; the backend marker is held by the first and released by the last. */
  private asyncDepth = 0;
  private asyncLabel: string | undefined;
  /** Synchronous batches open right now (nested `batch` calls stack). */
  private syncDepth = 0;

  /** Set a property; an optional IFC IfcValue dataType is validated before the write. */
  setProperty(ref: EntityRef, psetName: string, propName: string, value: string | number | boolean, dataType?: string): void {
    if (dataType === undefined) this.backend.mutate.setProperty(ref, psetName, propName, value);
    else this.backend.mutate.setProperty(ref, psetName, propName, value, validatePropertyDataType(value, dataType).dataType);
  }

  /** Set a root IFC attribute on an entity. Pass `'$'` to clear an optional attribute to STEP unset (`$`). */
  setAttribute(ref: EntityRef, attrName: string, value: string): void {
    this.backend.mutate.setAttribute(ref, attrName, value);
  }

  /** Delete a property from an entity */
  deleteProperty(ref: EntityRef, psetName: string, propName: string): void {
    this.backend.mutate.deleteProperty(ref, psetName, propName);
  }

  /**
   * Batch multiple mutations into a single undo step.
   * Sends begin/end markers to the backend so the mutation adapter
   * can group all enclosed mutations into one undoable operation.
   */
  batch(label: string, fn: () => void): void {
    this.backend.mutate.batchBegin(label);
    this.syncDepth += 1;
    try {
      fn();
    } finally {
      this.syncDepth -= 1;
      this.backend.mutate.batchEnd(label);
    }
  }

  /**
   * `batch` for asynchronous work (a flow run, a fetch-then-write): the
   * batch stays open across awaits and closes when the promise settles.
   * Other writers on the same backend meanwhile land inside the batch.
   *
   * A `batchAsync` started while another is in flight — nested inside its
   * callback or independent of it — JOINS that batch: no second marker is
   * opened, and the one marker closes when the last of them settles. The
   * two cases cannot be told apart without async context, and both need the
   * same answer: their mutations interleave on the same undo stacks, so one
   * undo step is the only grouping that leaves the model consistent. A
   * second marker would close out of order (label mismatch) or, queued
   * behind its parent, never open.
   *
   * Starting one INSIDE a synchronous `batch` is refused: the sync batch
   * closes before the async work resumes, so its marker would be popped
   * while the async one sits on top — a label mismatch that leaves both open.
   */
  async batchAsync<T>(label: string, fn: () => Promise<T>): Promise<T> {
    if (this.asyncDepth === 0) {
      if (this.syncDepth > 0) throw new Error(`bim.mutate.batchAsync("${label}") cannot start inside a synchronous batch`);
      this.backend.mutate.batchBegin(label);
      this.asyncLabel = label;
    }
    this.asyncDepth += 1;
    try {
      return await fn();
    } finally {
      this.asyncDepth -= 1;
      if (this.asyncDepth === 0) {
        const open = this.asyncLabel!;
        this.asyncLabel = undefined;
        this.backend.mutate.batchEnd(open);
      }
    }
  }

  /** Undo last mutation for a model */
  undo(modelId: string): boolean {
    return this.backend.mutate.undo(modelId);
  }

  /** Redo last undone mutation for a model */
  redo(modelId: string): boolean {
    return this.backend.mutate.redo(modelId);
  }
}
