/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { applyParamDraftOps, viewParamDraft, type ParamDraftOp } from '@ifc-lite/ifcx';
import { createStore } from 'zustand/vanilla';
import type { DraftHost } from './host.js';
import {
  contentOf, currentOwner, ownerOf, pendingRevision,
  type DraftContent, type DraftSource, type DraftState, type Owner, type ParamDraft,
} from './state.js';

const changed = () => new Error('The model, pending edits or draft changed');

/** One local overlay. No model load, viewer mutation, preview installation or publication. */
export function createDraftActions(source: DraftSource, createHost: () => DraftHost) {
  const state = createStore<DraftState>(() => ({ draft: null, busy: false }));
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  let owner: Owner | undefined;
  // Undo can cross an empty overlay. Only a nonempty overlay counts as pending work.
  let history: readonly DraftContent[] = [];
  const jobs = new Set<() => void>();

  // A foreign stack can be opened alongside this model. Retain the draft while its
  // store exists, but never apply it to that stack or to a replacement with the same id.
  const unsubscribe = source.subscribe(() => {
    for (const invalidate of jobs) invalidate();
    if (!owner) return;
    const removed = source.getState().models.get(owner.modelId)?.ifcDataStore !== owner.store;
    if (removed || (!state.getState().draft && !currentOwner(source, owner))) {
      owner = undefined;
      history = [];
      state.setState({ draft: null });
    }
  });

  function draftOn(stack: NonNullable<Owner['stack']>): ParamDraft | null {
    return !closed && owner?.stack === stack && currentOwner(source, owner) ? state.getState().draft : null;
  }

  function owns(target: Owner): boolean {
    return owner?.modelId === target.modelId && currentOwner(source, owner);
  }

  function readDraft(modelId: string, paths: readonly string[] = []) {
    if (closed) throw changed();
    const target = ownerOf(source, modelId);
    const draft = owns(target) ? state.getState().draft : null;
    return viewParamDraft({ stack: target.files, draft: draft?.layer }, paths);
  }

  function writable(target: Owner): void {
    if (closed || !currentOwner(source, target) || source.getState().loading) throw changed();
    if (state.getState().draft && !owns(target)) throw new Error('Another model or stack has a pending draft');
    const denial = source.denied(target.modelId);
    if (denial) throw new Error(denial);
  }

  function install(target: Owner, content: DraftContent, past: readonly DraftContent[]): ParamDraft | null {
    let draft: ParamDraft | null = null;
    if (content.layer.length) {
      const view = viewParamDraft({ stack: target.files, draft: content.layer }, content.paths);
      view.objects = view.objects.filter(object => !(object.isNew && object.deleted));
      draft = { ...content, modelId: target.modelId, stack: target.stack, paths: view.objects.map(o => o.path), view, past };
    }
    owner = draft || past.length ? target : undefined;
    history = past;
    state.setState({ draft });
    return draft;
  }

  async function changeDraft(
    modelId: string, operations: readonly ParamDraftOp[],
    request?: { signal: AbortSignal; current(): boolean },
  ): Promise<ParamDraft | null> {
    // Capture the owner and inputs on submission. Only the previous queued command
    // can advance the overlay before this command starts.
    const target = ownerOf(source, modelId);
    writable(target);
    const ops = structuredClone(operations);
    const sameEdits = pendingRevision(source, target);
    let cancelled = false;
    let host: DraftHost | undefined;
    function stop() {
      const held = host;
      host = undefined;
      held?.dispose();
    }
    function current() {
      return !closed && !cancelled && (!request || (!request.signal.aborted && request.current()))
        && currentOwner(source, target) && !source.getState().loading
        && !source.denied(modelId) && sameEdits();
    }
    function invalidate() {
      if (!current()) {
        cancelled = true;
        stop();
      }
    }
    request?.signal.addEventListener('abort', invalidate);
    jobs.add(invalidate);
    const mine = queue.then(async () => {
      if (!current()) throw changed();
      writable(target);
      const before = state.getState().draft;
      const prior = owns(target) ? history : [];
      const content = contentOf(before);
      const isCurrent = () => current() && state.getState().draft === before;
      if (!ops.length) return before;
      if (ops.some(op => op.op === 'place' || op.op === 'set_inputs')) host = createHost();
      // The writer checks declarations on the stack. Include earlier commands'
      // schemas in the strongest layer without treating draft nodes as base data.
      const stack = before ? target.files.map((file, index) => index === target.files.length - 1
        ? { ...file, schemas: { ...file.schemas, ...content.schemas } }
        : file) : target.files;
      const result = await applyParamDraftOps({ stack, draft: content.layer, isCurrent }, ops, host);
      stop();
      if (!isCurrent()) throw changed();
      const paths = [...new Set([...content.paths, ...result.applied.map(({ path }) => path)])];
      return install(target, { layer: result.layer, schemas: { ...content.schemas, ...result.schemas }, paths },
        [...prior, content]);
    }).finally(() => {
      request?.signal.removeEventListener('abort', invalidate);
      jobs.delete(invalidate);
      if (!jobs.size) state.setState({ busy: false });
      stop();
    });
    queue = mine.catch(() => { /* swallow-ok: the caller receives the rejection and later commands can run */ });
    state.setState({ busy: true });
    return mine;
  }

  function idle() {
    if (closed || jobs.size) throw new Error('The draft is busy or closed');
  }

  async function undoDraftChange(): Promise<ParamDraft | null> {
    idle();
    const last = history.at(-1);
    if (!owner || !last) return state.getState().draft;
    writable(owner);
    return install(owner, last, history.slice(0, -1));
  }

  async function discardDraft(): Promise<void> {
    idle();
    if (!owner) return;
    if (source.getState().loading) throw changed();
    const denial = source.denied(owner.modelId);
    if (denial) throw new Error(denial);
    owner = undefined;
    history = [];
    state.setState({ draft: null });
  }

  function dispose() {
    if (closed) return;
    closed = true;
    unsubscribe();
    for (const invalidate of jobs) invalidate();
  }

  return { getState: state.getState, subscribe: state.subscribe, draftOn, readDraft, changeDraft, undoDraftChange, discardDraft, dispose };
}
