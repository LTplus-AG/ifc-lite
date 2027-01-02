/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Order and placement for the merged document. Order is not a field two
 * sides can agree on piecewise, so it is settled per list: the side that
 * reordered the list wins; when both reordered it differently, theirs
 * wins (last writer) and the merge reports MERGE-ORDER-001. Nodes the
 * winning list does not hold (added on the other side) are inserted after
 * their nearest predecessor in the other side's list.
 */

import { SECTIONS } from '../diff/align.js';
import type { DiffEntry, DiffOrder, DocumentDiff } from '../diff/types.js';
import type { Section, StudioDocument } from '../document/types.js';
import type { Uuid } from '../uuid.js';
import type { MergeDiagnostic } from './types.js';

const EMPTY_UUID_SET: ReadonlySet<Uuid> = new Set();

/** Common elements of `side`, in `side` order, differ from `base` order. */
function reordered(
  base: readonly Uuid[],
  side: readonly Uuid[],
  inSide: ReadonlySet<Uuid>,
  inBase: ReadonlySet<Uuid>,
): boolean {
  let bi = 0;
  let si = 0;
  while (bi < base.length && si < side.length) {
    while (bi < base.length && !inSide.has(base[bi])) bi++;
    while (si < side.length && !inBase.has(side[si])) si++;
    if (bi >= base.length || si >= side.length) break;
    if (base[bi] !== side[si]) return true;
    bi++;
    si++;
  }
  while (bi < base.length) {
    if (inSide.has(base[bi])) return true;
    bi++;
  }
  return false;
}

/** True when `ours` and `theirs` agree on the relative order of their shared `members`. */
function sameCommonOrder(
  ours: readonly Uuid[],
  theirs: readonly Uuid[],
  members: ReadonlySet<Uuid>,
  inOurs: ReadonlySet<Uuid>,
  inTheirs: ReadonlySet<Uuid>,
): boolean {
  let oi = 0;
  let ti = 0;
  for (;;) {
    while (oi < ours.length && !(members.has(ours[oi]) && inTheirs.has(ours[oi]))) oi++;
    while (ti < theirs.length && !(members.has(theirs[ti]) && inOurs.has(theirs[ti]))) ti++;
    if (oi >= ours.length && ti >= theirs.length) return true;
    if (oi >= ours.length || ti >= theirs.length || ours[oi] !== theirs[ti]) return false;
    oi++;
    ti++;
  }
}

/** `primary` filtered to `members`, plus members only `secondary` holds, placed after their predecessor there. */
function mergeList(primary: readonly Uuid[], secondary: readonly Uuid[], members: ReadonlySet<Uuid>): Uuid[] {
  const values: Uuid[] = [];
  const next: number[] = [];
  const firstNode = new Map<Uuid, number>();
  let head = -1;
  let tail = -1;
  for (const id of primary) {
    if (!members.has(id)) continue;
    const idx = values.length;
    values.push(id);
    next.push(-1);
    if (tail === -1) head = idx;
    else next[tail] = idx;
    tail = idx;
    if (!firstNode.has(id)) firstNode.set(id, idx);
  }
  let lastNode = -1;
  for (const id of secondary) {
    const existing = firstNode.get(id);
    if (existing !== undefined) {
      lastNode = existing;
      continue;
    }
    if (!members.has(id)) continue;
    const idx = values.length;
    values.push(id);
    if (lastNode === -1) {
      next.push(head);
      head = idx;
    } else {
      next.push(next[lastNode]);
      next[lastNode] = idx;
    }
    firstNode.set(id, idx);
    lastNode = idx;
  }
  const out: Uuid[] = [];
  for (let cur = head; cur !== -1; cur = next[cur]) out.push(values[cur]);
  for (const id of members) {
    if (!firstNode.has(id)) out.push(id);
  }
  return out;
}

function pickList(
  base: readonly Uuid[],
  ours: readonly Uuid[],
  theirs: readonly Uuid[],
  members: ReadonlySet<Uuid>,
  diagnose: () => void,
): Uuid[] {
  const inBase = new Set(base);
  const inOurs = new Set(ours);
  const inTheirs = new Set(theirs);
  const o = reordered(base, ours, inOurs, inBase);
  const t = reordered(base, theirs, inTheirs, inBase);
  if (o && t) {
    if (!sameCommonOrder(ours, theirs, members, inOurs, inTheirs)) diagnose();
    return mergeList(theirs, ours, members);
  }
  return o ? mergeList(ours, theirs, members) : mergeList(theirs, ours, members);
}

type Place = { specId: Uuid; section: Section };

function basePlaces(doc: StudioDocument): Map<Uuid, Place> {
  const places = new Map<Uuid, Place>();
  doc.nodes.specs.forEach((spec) => {
    for (const section of SECTIONS) {
      for (const f of section === 'applicability' ? spec.applicability : spec.requirements) places.set(f.id, { specId: spec.id, section });
    }
  });
  return places;
}

function baseOrder(doc: StudioDocument): DiffOrder {
  const order: DiffOrder = { specs: [], sections: {} };
  doc.nodes.specs.forEach((spec) => {
    order.specs.push(spec.id);
    order.sections[spec.id] = { applicability: spec.applicability.map((f) => f.id), requirements: spec.requirements.map((f) => f.id) };
  });
  return order;
}

/** The target order of the merged document, given the entries the merge applies. */
export function mergeOrder(base: StudioDocument, ours: DocumentDiff, theirs: DocumentDiff, chosen: readonly DiffEntry[], diagnostics: MergeDiagnostic[]): DiffOrder {
  const specs = new Set(base.nodes.specs.map((s) => s.id));
  const places = basePlaces(base);
  for (const e of chosen) {
    if (e.kind === 'spec.added') {
      specs.add(e.specId);
      e.nodes.applicability.forEach((f) => places.set(f.id, { specId: e.specId, section: 'applicability' }));
      e.nodes.requirements.forEach((f) => places.set(f.id, { specId: e.specId, section: 'requirements' }));
    }
  }
  for (const e of chosen) {
    if (e.kind === 'facet.added') places.set(e.facetId, { specId: e.specId, section: e.section });
    if (e.kind === 'facet.moved') places.set(e.facetId, { specId: e.to.specId, section: e.to.section });
    if (e.kind === 'facet.removed') places.delete(e.facetId);
  }
  for (const e of chosen) {
    if (e.kind === 'spec.removed') specs.delete(e.specId);
  }
  const membersBySpec = new Map<Uuid, { applicability: Set<Uuid>; requirements: Set<Uuid> }>();
  for (const [id, p] of places) {
    if (!specs.has(p.specId)) continue;
    let bucket = membersBySpec.get(p.specId);
    if (!bucket) {
      bucket = { applicability: new Set(), requirements: new Set() };
      membersBySpec.set(p.specId, bucket);
    }
    bucket[p.section].add(id);
  }
  const b = baseOrder(base);
  const order: DiffOrder = { specs: [], sections: {} };
  order.specs = pickList(b.specs, ours.order.specs, theirs.order.specs, specs, () =>
    diagnostics.push({ code: 'MERGE-ORDER-001', message: 'Both sides reordered the specifications; their order was kept.' }),
  );
  for (const specId of order.specs) {
    const lists = { applicability: [] as Uuid[], requirements: [] as Uuid[] };
    const bucket = membersBySpec.get(specId);
    for (const section of SECTIONS) {
      const members = bucket ? bucket[section] : EMPTY_UUID_SET;
      lists[section] = pickList(
        b.sections[specId]?.[section] ?? [],
        ours.order.sections[specId]?.[section] ?? [],
        theirs.order.sections[specId]?.[section] ?? [],
        members,
        () =>
          diagnostics.push({
            code: 'MERGE-ORDER-001',
            message: `Both sides reordered the ${section} of a specification; their order was kept.`,
            specId,
          }),
      );
    }
    order.sections[specId] = lists;
  }
  return order;
}
