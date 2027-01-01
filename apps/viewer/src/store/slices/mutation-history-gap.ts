/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a whole step went out of the history: a peer's edit ended it, or a rebuild of the shared model could not keep
 * it (#14874).
 *
 * The step beneath such a gap is older than what the user expects Undo to take back. The first press then says that the
 * newer step is gone, and changes nothing; the next one goes on with the older step. Redo works the same way.
 * The mark sits on the top mutation beneath the gap, which a stack hands on by reference. With nothing beneath, it sits
 * on the stack itself, and the functions that make a new stack from an old one hand it on (`bottomGapLike`).
 */

import type { Mutation } from '@ifc-lite/mutations';
import { operationLike } from '@/lib/model-placement/operation-order.js';

interface MissingStep {
  /** Someone else changed the same value, or the rebuilt model has no way back over this kind of step. */
  reason: 'changed' | 'rebuilt';
  /** Its place among the other operations. */
  command?: Pick<Mutation, 'id' | 'timestamp'>;
}
/** The newest missing step orders the notice. A held action may later return without the others. */
export interface Gap extends MissingStep {
  older?: readonly MissingStep[];
}

export class MissingSteps {
  private readonly steps: MissingStep[] = [];

  add(gap: Gap | undefined): void {
    if (!gap) return;
    // Retain ordering and identity, never a discarded set snapshot or mesh graph.
    const command = gap.command && { id: gap.command.id, timestamp: gap.command.timestamp };
    if (command && gap.command) operationLike(command, gap.command);
    this.steps.push({ reason: gap.reason, command });
    for (const older of gap.older ?? []) this.steps.push(older);
  }

  /** Above this survivor, combine newly lost steps with those already missing immediately above it. */
  mark(beneath: Mutation | Stack, existing: Gap | undefined): void {
    if (!this.steps.length) return;
    this.add(existing);
    const [newest, ...older] = this.steps;
    markGap(beneath, older.length ? { ...newest, older } : newest);
    this.steps.length = 0;
  }
}

type Stack = readonly Mutation[];

const gaps = new WeakMap<Mutation | Stack, Gap>();
/** Durable run boundary above a mutation: survives one-shot gap consumption so split same-tag runs stay separate. */
const splits = new WeakSet<Mutation>();

/** Mark the step beneath each one of `stack` that `ended` takes out whole. A step that keeps a part is still offered. */
export function markGaps(stack: Stack, ended: ReadonlySet<Mutation>, tags: ReadonlyMap<string, string>): void {
  const missing = new MissingSteps();
  let split = false;
  for (let end = stack.length - 1; end >= 0;) {
    const tag = tags.get(stack[end].id);
    let start = end;
    while (tag !== undefined && start > 0 && tags.get(stack[start - 1].id) === tag && !splitOver(stack[start - 1])) start--;
    let partly = false;
    for (let index = start; index <= end; index++) {
      if (!ended.has(stack[index])) { partly = true; break; }
    }
    for (let index = end; index >= start; index--) {
      const mutation = stack[index];
      if (!ended.has(mutation)) {
        missing.mark(mutation, gaps.get(mutation));
        if (split) splits.add(mutation);
        split = false;
      } else {
        if (splits.has(mutation)) split = true;
        missing.add(gaps.get(mutation));
        if (!partly) missing.add({ reason: 'changed', command: mutation });
      }
    }
    end = start - 1;
  }
}

/** Whether a step boundary sits right above `beneath` (an unconsumed gap or a durable split between same-tag runs). */
export const splitOver = (beneath: Mutation): boolean => gaps.has(beneath) || splits.has(beneath);

/** Mark a durable run boundary right above `beneath` without creating a one-shot gap notice. */
export function markSplit(beneath: Mutation): void {
  splits.add(beneath);
}

/** Clear any durable run boundary above `mutation` when it moves into a new run. */
export function clearSplit(mutation: Mutation): void {
  splits.delete(mutation);
}

/** The step that is gone right above `beneath`: a mutation, or a stack for one that was beneath nothing else. */
export const gapOver = (beneath: Mutation | Stack): Gap | undefined => gaps.get(beneath);

export function markGap(beneath: Mutation | Stack, gap: Gap): void {
  gaps.set(beneath, gap);
  if ('id' in beneath) splits.add(beneath);
}

/** A returning creation accounts only for its own records, even if another step vanished beneath it. */
export function resumeGapSteps(beneath: Mutation | Stack, resumed: ReadonlySet<string>, top: Mutation): void {
  const gap = gaps.get(beneath);
  if (!gap) return;
  const newer = new MissingSteps(), older = new MissingSteps();
  let side = newer;
  for (const { command, reason } of [gap, ...(gap.older ?? [])]) {
    if (command && resumed.has(command.id)) side = older;
    else side.add({ command, reason });
  }
  if (side === newer) return;
  gaps.delete(beneath);
  older.mark(beneath, undefined);
  newer.mark(top, undefined);
}

/** The step that is gone above the top of `stack`. */
export function gapOnTop(stack: Stack | undefined): Gap | undefined {
  return stack && gaps.get(stack.at(-1) ?? stack);
}

/** As `gapOnTop`. It is told once: the next call gives undefined. */
export function takeGap(stack: Stack | undefined): Gap | undefined {
  const gap = gapOnTop(stack);
  if (stack && gap) gaps.delete(stack.at(-1) ?? stack);
  return gap;
}

/** Whether Undo or Redo has something to do or to say. */
export const hasHistory = (stack: Stack | undefined): boolean => stack !== undefined && (stack.length > 0 || gaps.has(stack));

/** `next` replaces `mutation` in a stack. */
export function gapLike(next: Mutation | undefined, mutation: Mutation): void {
  if (!next) return;
  const gap = gaps.get(mutation);
  if (gap) gaps.set(next, gap);
  if (splits.has(mutation)) splits.add(next);
}

/** `next` has the same oldest steps as `stack`, and with them what is gone beneath these. */
export function bottomGapLike<T extends Stack>(next: T, stack: Stack | undefined): T {
  const gap = stack && gaps.get(stack);
  if (gap) gaps.set(next, gap);
  return next;
}
