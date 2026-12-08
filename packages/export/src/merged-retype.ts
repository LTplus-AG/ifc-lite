/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A later model's edited type takes the occurrences it types (#12741). The
 * Rust twin is `rust/export/src/merged/retype.rs`.
 *
 * An occurrence keeps one typing relation (IsTypedBy is SET [0:1], #5471),
 * and the one-parent claim keeps the first model's. When a later model's
 * relation names a type written apart as an edited copy (#12648), that
 * relation wins instead: the edit is what the later model says about the
 * occurrence. The earlier relation is already written by then, so
 * `claimInverses` records each such {@link Retype}, and {@link applyRetypes}
 * takes the occurrence out of the earlier relation once the output is final,
 * dropping a relation left with none.
 */

import { filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { stepRecordId } from './step-record-frame.js';

/** One occurrence a later typing relation took from an earlier one, by final id. */
export interface Retype {
  occurrence: number;
  /** The edited type the later relation names. */
  type: number;
  /** The later relation, which keeps the occurrence. */
  rel: number;
  /** The earlier relation it is taken from. */
  from: number;
  /** False once the later relation, its type or the occurrence is not written. */
  live: boolean;
}

/**
 * Settle the retypes recorded since `first` by a relation that is not written:
 * folded into `owner`, that relation types them; otherwise nothing does, and
 * they are dropped.
 */
export function settleRetypes(retyped: Retype[], first: number, owner: number | undefined): void {
  if (owner === undefined) retyped.length = first;
  else for (const retype of retyped.slice(first)) retype.rel = owner;
}

/**
 * Cancel each retype whose later relation, type or occurrence is not written;
 * the occurrence goes back to the relation it was taken from in `typed`, the
 * typing inverse's claims.
 */
export function releaseRetypes(retyped: Retype[], typed: Map<number, number>, omitted: ReadonlySet<number>, dropped: (rel: number) => boolean): void {
  for (let i = retyped.length - 1; i >= 0; i--) {
    const retype = retyped[i];
    if (!retype.live || !(omitted.has(retype.occurrence) || omitted.has(retype.type) || dropped(retype.rel))) continue;
    retype.live = false;
    if (!dropped(retype.from) && !omitted.has(retype.occurrence) && !typed.has(retype.occurrence)) typed.set(retype.occurrence, retype.from);
  }
}

/**
 * Take every retyped occurrence out of the earlier relations in the written
 * `lines`, dropping a relation left with no occurrence. Returns
 * [occurrence, type, relation] per retyped occurrence, by occurrence.
 */
export function applyRetypes(lines: string[], retyped: readonly Retype[]): Array<[number, number, number]> {
  const winners = new Map(retyped.filter(r => r.live).map(r => [r.occurrence, r]));
  const strips = new Map<number, Set<number>>();
  for (const { occurrence, from } of retyped) {
    if (winners.has(occurrence) && winners.get(occurrence)!.rel !== from) {
      strips.set(from, (strips.get(from) ?? new Set()).add(occurrence));
    }
  }
  if (strips.size > 0) {
    // Compact in place: a splice per dropped relation would shift the whole output each time.
    let kept = 0;
    for (const line of lines) {
      const rel = strips.size > 0 ? stepRecordId(line) : null;
      const strip = rel === null ? undefined : strips.get(rel);
      if (strip !== undefined) strips.delete(rel!);
      const next = strip === undefined ? line : filterHiddenRefsFromRelationshipLine(line, id => strip.has(id));
      if (next !== null) lines[kept++] = next;
    }
    lines.length = kept;
  }
  return [...winners.values()].map(r => [r.occurrence, r.type, r.rel] as [number, number, number]).sort((a, b) => a[0] - b[0]);
}
