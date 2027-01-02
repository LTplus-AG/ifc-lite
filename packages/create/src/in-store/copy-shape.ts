/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shape a copy of a product carries (`copyProductInStore`).
 *
 *   - `'shared'` (the default, as Duplicate has always done): a shape created
 *     this session is copied record by record, so the copy can be reshaped on
 *     its own; a shape read from the file is shared by reference.
 *   - `'own'` (#8447): a shape read from the file is copied record by record
 *     too, from its STEP text (`readFileRecord`), so the copy and its source
 *     can be edited apart.
 *
 *   - `'records'` (#12378, an IFC2X3 target): what `'shared'` copies, plus the
 *     file's IfcProductDefinitionShape and IfcRepresentation records. IFC2X3
 *     limits a shape to one product (`ShapeOfProduct SET [1:1]`), so the copy
 *     cannot name the source's; the geometry items stay shared references.
 *
 * In a model rebuilt from a shared room (#14903), the records the room has take the place of the session's own: they
 * are copied in every mode, so that a later edit of the copy cannot change its source for everyone else.
 *
 * Either way the styles on the copied items are copied with them. With
 * `'own'`, representation contexts and a type's representation maps stay
 * shared references: they belong to the model, not to the one shape. A shape over
 * `MAX_CLONED_SHAPE_RECORDS` records refuses the copy (it throws) rather than
 * silently sharing, so a caller that asked for its own shape never gets a
 * shared one.
 */

import { copiedAttributes } from './schema-attributes.js';
import { stepText } from './_emit-helpers.js';
import { recordSchemaOf } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { remapRefs, type LiveRead } from './copy-frame.js';
import { asRef, refList } from './style-entity-reader.js';
import { readFileRecord } from './step-record-attrs.js';

export type CopyShape = 'shared' | 'own' | 'records';

/** A shape bigger than this is not deep-copied (a pathological graph): the copy is refused. */
const MAX_CLONED_SHAPE_RECORDS = 50_000;

/** Records a copied shape keeps naming rather than copying. */
const SHARED_SHAPE_RECORDS = new Set(['IFCGEOMETRICREPRESENTATIONCONTEXT', 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT', 'IFCREPRESENTATIONMAP']);

/** The records `'records'` copies from the file: the shape and its representations (an IfcRepresentation sits in at most
 * one shape, `OfProductRepresentation SET [0:1]`, so a style representation is copied too), never the items. */
const SHAPE_WRAPPER_RECORDS = new Set(['IFCPRODUCTDEFINITIONSHAPE', 'IFCSHAPEREPRESENTATION', 'IFCTOPOLOGYREPRESENTATION', 'IFCSTYLEDREPRESENTATION', 'IFCREPRESENTATION']);

export interface ShapeCopyContext {
  readonly store: IfcDataStore;
  readonly editor: StoreEditor;
  readonly read: LiveRead;
  readonly styledBy: ReadonlyMap<number, number>;
}

/** The copy of `shapeId`, or null when the shape is shared (or there is none). */
export function cloneShape(ctx: ShapeCopyContext, shapeId: number | null, mode: CopyShape = 'shared'): number | null {
  const view = ctx.editor.getMutationView();
  const inRoom = (id: number) => (view.getNewEntity(id) || view.isDeleted(id) ? undefined : ctx.store.sharedFile?.records.get(id));
  const created = (id: number) => {
    const shared = inRoom(id);
    return shared ? !SHARED_SHAPE_RECORDS.has(shared.type.toUpperCase()) : view.getNewEntity(id) !== null && !view.isDeleted(id);
  };
  const records = new Map<number, { type: string; attributes: readonly unknown[] } | null>();
  const record = (id: number) => {
    if (!records.has(id)) {
      // File records retain their lexical kinds. The live reader returns decoded text.
      if (created(id) || inRoom(id)) {
        const rec = ctx.read(id);
        records.set(id, rec && { type: rec.type, attributes: copiedAttributes(rec.type, rec.attributes, recordSchemaOf(ctx.store)) });
      } else {
        records.set(id, mode !== 'shared' ? readFileRecord(ctx.store, view, id) : null);
      }
    }
    return records.get(id)!;
  };
  // `'shared'` keeps copying exactly what it always has: the session's own records.
  const fileType = (id: number) => {
    // @raw-entity-enumeration-ok point lookup of one record's STEP type, so an item the copy keeps is never parsed
    const ref = ctx.store.entityIndex.byId.get(id) ?? ctx.store.deferredEntityIndex?.get(id);
    return (view.getEntityTypeMutation(id)?.newType ?? ref?.type ?? '').toUpperCase();
  };
  const copied = mode === 'shared' ? created : mode === 'records' ? (id: number) => created(id) || (!view.isDeleted(id) && SHAPE_WRAPPER_RECORDS.has(fileType(id))) : (id: number) => {
    const rec = record(id);
    if (!rec) throw new Error(`Cannot copy unreadable shape record #${id}`);
    return !SHARED_SHAPE_RECORDS.has(rec.type.toUpperCase());
  };
  if (shapeId === null || !copied(shapeId)) return null;
  const copies = new Map<number, number>();
  const expanded = new Set<number>();
  // Iterative post-order: children are written before the records that name them.
  const stack = [shapeId];
  while (stack.length > 0) {
    const id = stack[stack.length - 1];
    const rec = copies.has(id) ? null : record(id);
    if (!rec) { stack.pop(); continue; }
    if (!expanded.has(id)) {
      expanded.add(id);
      if (expanded.size > MAX_CLONED_SHAPE_RECORDS) throw new Error(`The shape of this element is too large to copy (over ${MAX_CLONED_SHAPE_RECORDS} records)`);
      for (const child of childRefs(rec.attributes)) {
        if (!copied(child)) continue;
        if (expanded.has(child) && !copies.has(child)) throw new Error(`Cannot copy cyclic shape at #${child}`);
        if (!expanded.has(child)) stack.push(child);
      }
      continue;
    }
    stack.pop();
    copies.set(id, ctx.editor.addEntity(rec.type, rec.attributes.map((a) => remapRefs(a, copies))).expressId);
  }
  for (const [from, to] of copies) {
    const styledItem = ctx.styledBy.get(from);
    const style = styledItem === undefined ? null : ctx.read(styledItem);
    // IfcStyledItem(Item, Styles, Name): the same styles, on the copied item.
    if (style) ctx.editor.addEntity('IfcStyledItem', [`#${to}`, refList(style.attributes[1]).map((id) => `#${id}`), stepText(style.attributes[2])]);
  }
  return copies.get(shapeId) ?? null;
}

function childRefs(values: readonly unknown[]): number[] {
  const out: number[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === 'string') {
      const id = asRef(value);
      if (id !== null) out.push(id);
    }
  };
  values.forEach(visit);
  return out;
}
