/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';

export type AttachmentEdge = readonly [setId: number, relId: number | undefined];

interface AttachedSet {
  readonly relationships: Set<number | undefined>;
  readonly members: ReadonlySet<string>;
  readonly edits: Map<string, Mutation>;
}

export class AttachmentOwnership {
  readonly attached = new Map<number, AttachedSet>();
  readonly pending = new Map<string, Mutation>();
  enabled = false;
  private replaced = false;

  deleteSet(): void {
    this.attached.clear();
    this.pending.clear();
    this.replaced = false;
  }

  replaceSet(): void {
    this.deleteSet();
    this.enabled = false;
    this.replaced = true;
  }

  reconcile(current: readonly AttachmentEdge[]): number[] {
    const indexes = new Map<number, Set<number | undefined>>();
    for (const [set, relation] of current) {
      let relations = indexes.get(set);
      if (!relations) indexes.set(set, relations = new Set());
      relations.add(relation);
    }
    for (const [set, attachment] of this.attached) {
      const relations = indexes.get(set);
      for (const relation of attachment.relationships) {
        if (!relations?.has(relation)) attachment.relationships.delete(relation);
      }
      if (!attachment.relationships.size) this.attached.delete(set);
    }
    return [...indexes.keys()].filter(set => this.attached.has(set));
  }

  attach([set, relation]: AttachmentEdge, members: ReadonlySet<string>): void {
    if (this.replaced) return;
    this.enabled = true;
    let attachment = this.attached.get(set);
    if (!attachment) this.attached.set(set, attachment = { relationships: new Set(), members, edits: new Map() });
    attachment.relationships.add(relation);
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
    }) ?? (isRemoval ? undefined : attached[0]);
    if (target) target.edits.set(name, row);
    else if (isRemoval) this.pending.delete(name);
    else this.pending.set(name, row);
  }
}
