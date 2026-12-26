/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import type { Mutation } from './types.js';

export type AttachmentEdge = readonly [setId: number, relId: number | undefined];

export interface AttachedSet {
  readonly relationships: Set<number | undefined>;
  readonly members: ReadonlySet<string>;
  readonly edits: Map<string, Mutation>;
}

/** Per-owner replay of a deleted name. Both the view and STEP collection resolve
 * each edit against the ordered attachments at that journal position. */
export class AttachmentOwnership {
  readonly attached = new Map<number, AttachedSet>();
  readonly pending = new Map<string, Mutation>();
  enabled = false;
  replacement?: Map<string, Property>;

  deleteSet(): void {
    this.attached.clear();
    this.pending.clear();
    this.replacement = undefined;
  }

  replaceSet(row: Mutation): void {
    if (!Array.isArray(row.newValue)) return;
    this.deleteSet();
    // Without a later explicit attachment, the usual replacement inherits source metadata.
    this.enabled = false;
    this.replacement = new Map();
    for (const raw of row.newValue as unknown[]) {
      if (typeof raw !== 'object' || raw === null || !('name' in raw) || typeof raw.name !== 'string') continue;
      const { name, value, type, unit, dataType } = raw as Property;
      this.replacement.set(name, { name, value: value ?? null, type: type ?? PropertyValueType.String, unit, dataType });
    }
  }

  reconcile(current: readonly AttachmentEdge[]): number[] {
    const indexes = new Map<number, Set<number | undefined>>();
    for (const [set, relation] of current) {
      let relations = indexes.get(set);
      if (!relations) indexes.set(set, relations = new Set());
      relations.add(relation);
    }
    // Lose the edge when detached, but keep that record's pending edits for a later attachment.
    for (const [set, attachment] of this.attached) {
      const relations = indexes.get(set);
      for (const relation of attachment.relationships) {
        if (!relations?.has(relation)) attachment.relationships.delete(relation);
      }
    }
    return [...indexes.keys()].filter(set => this.attached.get(set)?.relationships.size);
  }

  attach([set, relation]: AttachmentEdge, members: ReadonlySet<string>): void {
    this.enabled = true;
    let attachment = this.attached.get(set);
    if (!attachment) this.attached.set(set, attachment = { relationships: new Set(), members, edits: new Map() });
    attachment.relationships.add(relation);
  }

  moveSet(setId: number, destination: AttachmentOwnership): void {
    const attachment = this.attached.get(setId);
    if (!attachment) return;
    this.attached.delete(setId);
    destination.attached.set(setId, attachment);
  }

  applyPending(order: readonly number[]): void {
    if (!order.length) return;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const row of pending) this.edit(row, order);
  }

  edit(row: Mutation, order: readonly number[]): void {
    const name = row.propName;
    if (name === undefined) return;
    const isRemoval = row.type === 'DELETE_PROPERTY';
    const attached = order.flatMap(id => this.attached.get(id) ?? []);
    const target = attached.find(set => {
      const edit = set.edits.get(name);
      return edit ? edit.type !== 'DELETE_PROPERTY' : set.members.has(name);
    });
    if (target) target.edits.set(name, row);
    else if (this.replacement && (this.replacement.has(name) || !attached.length)) {
      if (isRemoval) this.replacement.delete(name);
      else {
        const previous = this.replacement.get(name);
        this.replacement.set(name, {
          name, value: row.newValue ?? null, type: row.valueType ?? previous?.type ?? PropertyValueType.String,
          unit: row.unit ?? previous?.unit, dataType: row.dataType ?? previous?.dataType,
        });
      }
    } else if (isRemoval) this.pending.delete(name);
    else if (attached[0]) attached[0].edits.set(name, row);
    else this.pending.set(name, row);
  }
}
