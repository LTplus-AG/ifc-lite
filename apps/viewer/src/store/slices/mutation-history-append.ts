/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';
import { bottomGapLike } from './mutation-history-gap.js';

interface Segment {
  readonly previous?: Segment;
  readonly start: number;
  readonly edits: readonly Mutation[];
}

// Only segments are linked. Keeping the latest stack alive must not retain
// every earlier proxy or the flat arrays a panel may have read from them.
const tails = new WeakMap<Mutation[], Segment>();

/**
 * Publish a fresh array identity for each edit without copying every previous
 * entry (#15259). Placement ordering and SDK write capture read the length and
 * the new suffix synchronously. Full readers (Changes, export, undo) pay for
 * one iterative flatten per snapshot. Keep these proxies inside viewer state:
 * a structured-clone boundary would need an ordinary array, e.g. stack.slice().
 */
export function appendHistory(prefix: Mutation[], edits: readonly Mutation[]): Mutation[] {
  if (prefix.length < 32 || !edits.length) return bottomGapLike([...prefix, ...edits], prefix);

  // Take ownership once when starting from a plain stack, e.g. after undo or
  // import. Do not retain the producer's batch array, which it may reuse.
  const previous = tails.get(prefix) ?? { start: 0, edits: [...prefix] };
  const tail: Segment = { previous, start: prefix.length, edits: [...edits] };
  const length = tail.start + tail.edits.length;
  const flat: Mutation[] = [];
  let ready = false;
  function materialize(): Mutation[] {
    if (!ready) {
      flat.length = length;
      for (let part: Segment | undefined = tail; part; part = part.previous) {
        for (let i = 0; i < part.edits.length; i++) flat[part.start + i] = part.edits[i];
      }
      ready = true;
    }
    return flat;
  }

  function entryIndex(key: string | symbol): number {
    if (typeof key !== 'string') return -1;
    const index = Number(key);
    return Number.isInteger(index) && index >= 0 && index < length && String(index) === key ? index : -1;
  }

  // Array methods run with the snapshot as receiver. In particular at(-1)
  // reads only length and the last index. Reflection and writes need actual
  // own properties. A write detaches this snapshot from the shared prefix.
  const snapshot: Mutation[] = new Proxy(flat, {
    get(target, key, receiver) {
      if (!ready) {
        if (key === 'length') return length;
        const index = entryIndex(key);
        if (index >= tail.start) return tail.edits[index - tail.start];
        if (index >= 0) return materialize()[index];
      }
      return Reflect.get(target, key, receiver);
    },
    has: (target, key) => (!ready && entryIndex(key) >= 0) || Reflect.has(target, key),
    ownKeys: () => Reflect.ownKeys(materialize()),
    getOwnPropertyDescriptor: (_, key) => Reflect.getOwnPropertyDescriptor(materialize(), key),
    preventExtensions: () => Reflect.preventExtensions(materialize()),
    defineProperty(_, key, descriptor) {
      tails.delete(snapshot);
      return Reflect.defineProperty(materialize(), key, descriptor);
    },
    deleteProperty(_, key) {
      tails.delete(snapshot);
      return Reflect.deleteProperty(materialize(), key);
    },
  });
  tails.set(snapshot, tail);
  return bottomGapLike(snapshot, prefix);
}
