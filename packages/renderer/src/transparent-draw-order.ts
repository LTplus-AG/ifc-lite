/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A draw order for see-through geometry that does not depend on the load (#14934).
 *
 * Blending is order dependent: two see-through surfaces over each other give
 * another colour when they are drawn the other way round. Batches, pages and
 * instanced templates are created in the order their shapes arrive from the
 * parallel geometry workers, so drawing them in creation order gave the same
 * file another picture on every load.
 *
 * The order here comes from what a drawable holds: its colour group (the
 * `colorKey` without the `#…` running number, which counts creations) and then
 * its lowest entity id. It is a fixed order, not a back-to-front one: it makes
 * the picture repeatable, not more correct. Only the frame's see-through lists
 * are sorted; the scene's own lists and the opaque order stay as they are.
 */

import { batchEntryStamp, type BatchEntityIds } from './batch-entities.js';

interface OrderedBatch extends BatchEntityIds { readonly colorKey: string }
interface OrderedTemplate { readonly firstEntityId?: number; readonly indexCount: number; readonly instanceCount: number }

/** What places one drawable: `key` first, then `count`. `index` is its place in the list being sorted, `pass` marks it as in that list. */
interface OrderEntry { key: number; count: number; stamp: number; index: number; pass: number; readonly item: object }

const ID_RANGE = 2 ** 29, LOW_RANGE = 2 ** 24; // together 53 bits: two parts compare as one exact number
const entries = new WeakMap<object, OrderEntry>();
let passes = 0;

function entryFor(item: object): OrderEntry {
  let entry = entries.get(item);
  if (!entry) entries.set(item, (entry = { key: 0, count: 0, stamp: -1, index: 0, pass: 0, item }));
  return entry;
}

/** FNV-1a over the colour key up to its running number, folded to 24 bits. */
function groupHash(colorKey: string): number {
  const mark = colorKey.lastIndexOf('#');
  const end = mark >= 0 ? mark : colorKey.length;
  let hash = 2166136261;
  for (let i = 0; i < end; i++) hash = Math.imul(hash ^ colorKey.charCodeAt(i), 16777619);
  return ((hash >>> 24) ^ hash) & 0xffffff;
}

function lowest(ids: readonly number[]): number {
  let min = ID_RANGE - 1;
  for (let i = 0; i < ids.length; i++) if (ids[i]! < min) min = ids[i]!;
  return min;
}

function batchEntry(batch: OrderedBatch): OrderEntry {
  const entry = entryFor(batch), stamp = batchEntryStamp(batch);
  if (entry.stamp !== stamp) {
    entry.key = groupHash(batch.colorKey) * ID_RANGE + lowest(batch.expressIds);
    entry.count = batch.expressIds.length;
    entry.stamp = stamp;
  }
  return entry;
}

function templateEntry(template: OrderedTemplate): OrderEntry {
  const entry = entryFor(template);
  entry.key = Math.min(template.firstEntityId ?? 0, ID_RANGE - 1) * LOW_RANGE + Math.min(template.indexCount, LOW_RANGE - 1);
  entry.count = template.instanceCount;
  return entry;
}

/**
 * One see-through list's order from frame to frame. The camera changes little of
 * the list between two frames, so a frame starts from the last one's order with
 * the new drawables behind it: the sort then finds one long sorted run and costs
 * about one comparison per drawable. The last order only saves time; the result
 * is the same without it.
 */
class FrameOrder {
  private last: OrderEntry[] = [];

  sorted<T extends object>(items: readonly T[], entryOf: (item: T) => OrderEntry): readonly OrderEntry[] {
    const listed = ++passes, taken = -listed;
    const now = items.map(entryOf);
    for (let i = 0; i < now.length; i++) { now[i]!.index = i; now[i]!.pass = listed; }
    const next: OrderEntry[] = [];
    for (const from of [this.last, now]) {
      for (const entry of from) if (entry.pass === listed) { entry.pass = taken; next.push(entry); }
    }
    next.sort((a, b) => a.key - b.key || a.count - b.count || a.index - b.index);
    return (this.last = next);
  }

  /** Nothing to order this frame: let go of the last frame's drawables. */
  forget(): void { if (this.last.length > 0) this.last = []; }
}

/** The see-through lists of one scene, each with its own last frame. */
export class TransparentDrawOrder {
  private readonly lists = { batches: new FrameOrder(), subsets: new FrameOrder(), templates: new FrameOrder() };

  /** Sort see-through `batches` (whole ones, or the frame's subsets) in place into the fixed order; returns the same array. */
  sortBatches<T extends OrderedBatch>(batches: T[], list: 'batches' | 'subsets'): T[] {
    if (batches.length < 2) { this.lists[list].forget(); return batches; }
    const order = this.lists[list].sorted(batches, batchEntry);
    for (let i = 0; i < order.length; i++) batches[i] = order[i]!.item as T;
    return batches;
  }

  /** The positions of `templates` in the fixed order. The list itself is not sorted: the frame's runs are parallel to it. */
  templateOrder(templates: readonly OrderedTemplate[]): number[] {
    return this.lists.templates.sorted(templates, templateEntry).map((entry) => entry.index);
  }
}

const orders = new WeakMap<object, TransparentDrawOrder>();

/** The draw order state of `scene`, or of whatever else owns the lists. */
export function transparentDrawOrderOf(scene: object): TransparentDrawOrder {
  let order = orders.get(scene);
  if (!order) orders.set(scene, (order = new TransparentDrawOrder()));
  return order;
}

/** `meshes` by entity id (a copy, unless they are in that order already); an entity's own meshes keep their order. */
export function inEntityOrder<T extends { readonly expressId: number }>(meshes: T[]): T[] {
  for (let i = 1; i < meshes.length; i++) {
    if (meshes[i]!.expressId < meshes[i - 1]!.expressId) return [...meshes].sort((a, b) => a.expressId - b.expressId);
  }
  return meshes;
}
