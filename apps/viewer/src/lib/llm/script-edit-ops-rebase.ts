/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ScriptEditOperation } from './types.js';

export interface BaseMutation {
  from: number;
  to: number;
  delta: number;
  opId: string;
}

export function replaceRange(content: string, from: number, to: number, insert: string): string {
  return content.slice(0, from) + insert + content.slice(to);
}

export function validateRange(from: number, to: number, max: number): string | null {
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    return 'range indices must be integers.';
  }
  if (from < 0 || to < 0 || from > max || to > max) {
    return `range [${from}, ${to}] is outside content bounds 0..${max}.`;
  }
  if (from > to) {
    return `range [${from}, ${to}] is invalid (from > to).`;
  }
  return null;
}

export function rebaseIndex(
  index: number,
  mutations: Array<{ from: number; to: number; delta: number }>,
): number | null {
  let rebased = index;
  for (const mutation of mutations) {
    const isPureInsert = mutation.from === mutation.to;
    if (isPureInsert) {
      if (mutation.from <= index) rebased += mutation.delta;
      continue;
    }
    if (index > mutation.from && index < mutation.to) {
      return null;
    }
    if (mutation.to <= index) rebased += mutation.delta;
  }
  return rebased;
}

export function hasOverlappingBaseMutation(
  from: number,
  to: number,
  mutations: Array<{ from: number; to: number }>,
): boolean {
  return mutations.some((mutation) => {
    if (mutation.from === mutation.to) return false;
    return from < mutation.to && to > mutation.from;
  });
}

export function buildBaseMutations(
  operations: ScriptEditOperation[],
  baseContentLength: number,
): BaseMutation[] {
  return operations.flatMap((op) => {
    switch (op.type) {
      case 'insert':
        return [{ from: op.at, to: op.at, delta: op.text.length, opId: op.opId }];
      case 'replaceRange':
        return [{ from: op.from, to: op.to, delta: op.text.length - (op.to - op.from), opId: op.opId }];
      case 'append':
        return [{ from: baseContentLength, to: baseContentLength, delta: op.text.length, opId: op.opId }];
      default:
        return [];
    }
  });
}
