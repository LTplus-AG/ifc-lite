/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One draw order for the frame that does not depend on the load (#14934).
 *
 * Blending is order dependent, and of two opaque surfaces at one depth the
 * first drawn wins. Batches, pages and instanced templates are created in the
 * order their shapes arrive from the parallel geometry workers, so drawing in
 * creation order gave the same file another picture on every load.
 *
 * The order here comes from what a drawable holds: its model (in the order the
 * models were opened, as before), its colour group (the `colorKey` without the
 * `#…` running number, which counts creations), and its entity ids. It is a
 * fixed order, not a back-to-front one: it makes the picture repeatable, not
 * more correct. The order of the elements inside one drawable is
 * `entity-index-order.ts`.
 *
 * The lists hardly ever change between two frames, so a list is sorted when it
 * changed and handed out again until then; the check is one pass over it.
 */

import { batchEntryStamp, type BatchEntityIds } from './batch-entities.js';

interface Box { readonly min: ArrayLike<number>; readonly max: ArrayLike<number> }
export interface OrderedBatch extends BatchEntityIds {
  readonly colorKey: string;
  readonly modelIndices?: readonly (number | undefined)[];
  readonly bounds?: Box;
}
export interface OrderedTemplate {
  readonly modelIndex?: number;
  readonly firstEntityId?: number;
  readonly indexCount: number;
  readonly instanceCount: number;
  readonly bounds: Box | null;
}

/** What places one drawable. Compared field by field, so nothing is cut off or folded into another. */
interface Place<T> { readonly item: T; readonly model: number; readonly group: string; readonly first: number; readonly count: number; readonly size: number }

/** The colour group of a batch: its key up to the running number. */
function groupOf(colorKey: string): string {
  const mark = colorKey.lastIndexOf('#');
  return mark >= 0 ? colorKey.slice(0, mark) : colorKey;
}

function lowest(ids: readonly number[]): number {
  let min = Infinity;
  for (let i = 0; i < ids.length; i++) if (ids[i]! < min) min = ids[i]!;
  return min;
}

const less = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

function compareNumbers(a: ArrayLike<number>, b: ArrayLike<number>): number {
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return less(a[i]!, b[i]!);
  return a.length - b.length;
}

function compareBoxes(a: Box | null | undefined, b: Box | null | undefined): number {
  if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
  return compareNumbers(a.min, b.min) || compareNumbers(a.max, b.max);
}

function comparePlaces<T>(a: Place<T>, b: Place<T>): number {
  if (a.model !== b.model) return less(a.model, b.model);
  if (a.group !== b.group) return a.group < b.group ? -1 : 1;
  return less(a.first, b.first) || a.count - b.count || a.size - b.size;
}

/** A list in its fixed order, kept until the list or what places its members changes. */
class OrderedList<T extends object> {
  private given: T[] = [];
  private stamps: number[] = [];
  private order: readonly T[] = [];
  /** Reading an entity list again is what costs, so a place is kept while its drawable is as it was. */
  private readonly places = new WeakMap<T, { stamp: number; place: Place<T> }>();

  constructor(
    private readonly stampOf: (item: T) => number,
    private readonly placeOf: (item: T) => Place<T>,
    /** Settles two members of one place. */
    private readonly tie: (a: T, b: T) => number,
  ) {}

  of(items: readonly T[]): readonly T[] {
    const { given, stamps } = this;
    let same = items.length === given.length;
    for (let i = 0; same && i < items.length; i++) same = items[i] === given[i] && this.stampOf(items[i]!) === stamps[i];
    if (same) return this.order;
    this.given = [...items]; // the scene changes its own list in place
    this.stamps = this.given.map(this.stampOf);
    // An unbounded batch's or an exact twin's place is the one it was given: the sort is stable.
    this.order = this.given.map((item, i) => this.placeFor(item, this.stamps[i]!)).sort((a, b) => comparePlaces(a, b) || this.tie(a.item, b.item)).map((place) => place.item);
    return this.order;
  }

  private placeFor(item: T, stamp: number): Place<T> {
    const kept = this.places.get(item);
    if (kept?.stamp === stamp) return kept.place;
    const place = this.placeOf(item);
    this.places.set(item, { stamp, place });
    return place;
  }
}

function lowestModel(models?: readonly (number | undefined)[]): number {
  if (!models || models.length === 0) return 0;
  let min = Infinity;
  for (let i = 0; i < models.length; i++) {
    const model = models[i] ?? 0;
    if (model < min) min = model;
  }
  return min;
}

function compareEntries(a: OrderedBatch, b: OrderedBatch): number {
  const entriesOf = (batch: OrderedBatch) => batch.expressIds
    .map((id, i) => [batch.modelIndices?.[i] ?? 0, id] as const)
    .sort((x, y) => less(x[0], y[0]) || less(x[1], y[1]));
  const ea = entriesOf(a), eb = entriesOf(b);
  for (let i = 0; i < ea.length && i < eb.length; i++) {
    const cmp = less(ea[i]![0], eb[i]![0]) || less(ea[i]![1], eb[i]![1]);
    if (cmp !== 0) return cmp;
  }
  return ea.length - eb.length;
}

function batchPlace<T extends OrderedBatch>(item: T): Place<T> {
  return { item, model: lowestModel(item.modelIndices), group: groupOf(item.colorKey), first: lowest(item.expressIds), count: item.expressIds.length, size: 0 };
}

function templatePlace<T extends OrderedTemplate>(item: T): Place<T> {
  return { item, model: item.modelIndex ?? 0, group: '', first: item.firstEntityId ?? Infinity, count: item.indexCount, size: item.instanceCount };
}

/** The draw order of one scene's lists. The result is the caller's to read until the next call, not to change. */
export class DrawOrder<B extends OrderedBatch, T extends OrderedTemplate> {
  private readonly batchList = new OrderedList<B>(batchEntryStamp, batchPlace,
    (a, b) => compareBoxes(a.bounds, b.bounds) || compareEntries(a, b));
  private readonly templateList = new OrderedList<T>((template) => template.instanceCount, templatePlace, (a, b) => compareBoxes(a.bounds, b.bounds));

  batches(items: readonly B[]): readonly B[] { return this.batchList.of(items); }
  templates(items: readonly T[]): readonly T[] { return this.templateList.of(items); }
}
