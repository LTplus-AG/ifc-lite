/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { overlayChanged, subscribeOverlayChanges } from './overlay-change-tracker.js';
import { sameOverlayValue } from './overlay-value-equality.js';

let rootTypes: ReadonlySet<string> | null = null;
/** Whether `ifcType` inherits from `IfcRoot`, so positions 0..3 are GlobalId, OwnerHistory, Name and Description. */
export function isIfcRootType(ifcType: string): boolean {
  rootTypes ??= new Set(expandTypeNamesToDescendants(['IfcRoot'], 'IFC4X3'));
  return rootTypes.has(ifcType.toUpperCase());
}

/**
 * The only edits that leave {@link OverlayRevisions.getShapeRevision} alone (#14770): properties, quantities, an
 * entity's Name or Description, and local session history. A writer has to name one of them. Every other edit counts as
 * one that can change a shape, so a new kind of edit does too, until someone decides here that it cannot.
 */
export type ShapelessEdit = SetKind | 'label' | 'session';
type SetKind = 'property' | 'quantity';

const LABELS: ReadonlySet<string | number> = new Set(['Name', 'Description']);
/** Where every entity that has a GlobalId keeps its Name and Description. */
const LABEL_POSITIONS: ReadonlySet<string | number> = new Set([2, 3]);

const isLabel = (entityId: number, attribute: string | number, hasGlobalId: (id: number) => boolean): boolean =>
  LABELS.has(attribute) || (LABEL_POSITIONS.has(attribute) && hasGlobalId(entityId));

/** Where an overlay keeps its shapeless edits, and what does not say anything on its own: indexes of rows that are
 * looked at themselves, the journal and the next free id. A collection that is not named here counts. */
const SHAPELESS_ROWS: ReadonlySet<string> = new Set<keyof OverlaySnapshot>([
  'propertyTargets', 'propertyMutations', 'propertyKeysByEntity', 'newPsets', 'deletedPsets', 'blindPropertyEntities',
  'quantityTargets', 'quantityMutations', 'quantityKeysByEntity', 'newQsets', 'deletedQsets', 'detachedSets',
  'attributeKeysByEntity', 'priorSetNames', 'overriddenEntities', 'overriddenSourceIds', 'mutationHistory', 'nextAllocatedId',
]);

function changedKeys<K, V>(before: ReadonlyMap<K, V> | undefined, after: ReadonlyMap<K, V> | undefined): K[] {
  return [...new Set([...before?.keys() ?? [], ...after?.keys() ?? []])].filter((key) => !sameOverlayValue(before?.get(key), after?.get(key)));
}

/** Whether a transaction left every row alone that can change a shape. Its rows are compared because a caller can write
 * into a draft's records directly, which no writer reports. */
export function onlyShapelessRows(before: OverlaySnapshot, after: OverlaySnapshot, hasGlobalId: (id: number) => boolean): boolean {
  const rows = new Map(Object.entries(before)), next = new Map(Object.entries(after));
  return changedKeys<string, unknown>(rows, next).every((field) => {
    if (SHAPELESS_ROWS.has(field)) return true;
    if (field === 'attributeMutations') return changedKeys(before.attributeMutations, after.attributeMutations).every((key) =>
      LABELS.has((after.attributeMutations.get(key) ?? before.attributeMutations.get(key))?.attribute ?? ''));
    return field === 'positionalAttrMutations' && changedKeys(before.positionalAttrMutations, after.positionalAttrMutations).every((id) =>
      changedKeys(before.positionalAttrMutations.get(id), after.positionalAttrMutations.get(id)).every((index) => isLabel(id, index, hasGlobalId)));
  });
}

/** Counters of the edits of one overlay. They only go up, also on undo, redo and clear. */
export class OverlayRevisions {
  private mutationRevision = 0;
  private shapeRevision = 0;

  /** O(1) live-overlay invalidation token, independent of Undo history.
   * Writes, removals and state publications advance it, including skipHistory.
   * Conservative increments may invalidate unchanged geometry; it is never
   * serialized or rewound by Undo/Redo. Detached failed drafts do not affect it.
   */
  getMutationRevision(): number { return this.mutationRevision; }

  /** {@link getMutationRevision} without the edits that cannot change what a model draws: properties, quantities, Name
   * and Description, and local session history. Undo and redo of any other edit, clear and restore advance it. */
  getShapeRevision(): number { return this.shapeRevision; }

  protected markOverlayChanged(entityId?: number, shapeless?: ShapelessEdit): void {
    this.countEdit(shapeless);
    overlayChanged(this, entityId);
  }

  /** An attribute was written or removed, by name or by position. */
  protected markAttributeChanged(entityId: number, attribute: string | number): void {
    this.markOverlayChanged(entityId, isLabel(entityId, attribute, id => this.hasGlobalId(id)) ? 'label' : undefined);
  }

  /** Whether the entity is known to have a GlobalId; only then is it known which attributes its first positions are. */
  protected hasGlobalId(_entityId: number): boolean { return false; }

  protected countEdit(shapeless?: ShapelessEdit): void {
    this.mutationRevision++;
    if (shapeless === undefined) this.shapeRevision++;
  }

  /** A detached copy reads at the revisions of the overlay it was taken from. */
  protected adoptRevisions(from: OverlayRevisions): void {
    this.mutationRevision = from.mutationRevision;
    this.shapeRevision = from.shapeRevision;
  }

  subscribeOverlayChanges(listener: () => void): () => void { return subscribeOverlayChanges(this, listener); } // after every effective write, unsubscribe returned; see overlay-change-tracker
}
