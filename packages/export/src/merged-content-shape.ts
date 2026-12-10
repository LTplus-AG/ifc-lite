/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A repeated product's `ObjectPlacement` and `Representation`, and a type
 * product's `RepresentationMaps`, compared by the content of the records they
 * reach (#13040). Twin of `rust/export/src/merged/content_shape.rs`.
 *
 * `stepContentKey` reads these slots as positions, so a later copy whose only
 * edit was a moved placement point or a deeper extrusion keyed equal and was
 * unified onto the earlier record: the edit was lost. Each slot is now a
 * digest of the record graph it names:
 *
 * - each record in the graph is normalised by `stepRecordKey` (the record's
 *   own key, with no size budget: a mesh's point list alone can pass it),
 *   then joined with what its references are, in order: the digest of a
 *   referenced record, or `$`;
 * - a reference to a rooted entity is a position, as in `stepContentKey`. So
 *   is one to a representation context, which the merge reconciles on its own
 *   terms, and a placement's `PlacementRelTo` when a product of the model
 *   owns that parent (`$` still differs from a reference): the parent is
 *   compared with its product, and a container's (a moved storey) must not
 *   split its children. A parent no product owns is walked like any record;
 * - a digest depends only on the record, so it is memoised per model: a
 *   model's geometry is read at most once however many products share it.
 *   The walk is iterative, so a long chain needs no depth cap. A cycle, or a
 *   number `stepRecordKey` cannot verify, leaves the product unverified (also
 *   memoised), and an unverified product is kept apart, as in `stepContentKey`.
 *
 * An unset slot (`$`) matches any digest, so a kept product without a shape
 * can still adopt the repeat's (#12265).
 */

import { deterministicGlobalId, getInheritanceChainAcrossSchemas, resolveEntityNameAlias } from '@ifc-lite/parser';
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { getProductTypes } from './entity-type-sets.js';
import { stepRecordKey } from './merged-content-key.js';
import { isRootedType } from './merged-guid.js';
import { BARE_REF_RE } from './reference-collector.js';
import { readStepSlots, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { stepRecordHead } from './step-record-frame.js';

/** Digests by record id, for one model; `null` when the record's graph could not be verified. */
export type ShapeDigests = Map<number, string | null>;
/** The placement and representation digests; `undefined` for an unset slot. */
export type ShapeSlots = readonly (string | undefined)[];

/** `IfcProduct.ObjectPlacement` and `.Representation`, the same slots in IFC2X3, IFC4 and IFC4X3. */
const SLOTS = [5, 6];
/** `IfcTypeProduct.RepresentationMaps`, the same slot in IFC2X3, IFC4 and IFC4X3. */
const REPRESENTATION_MAPS = 6;
/** What a reference the walk does not follow becomes. */
const POSITION = '#';
/** What a reference with no record becomes. */
const MISSING = '#?';

const chains = new Map<string, readonly string[]>();
/** Whether `typeUpper` is `parent` or one of its subtypes, in any schema. Rust: `IfcType::is_subtype_of`. */
function inherits(typeUpper: string, parent: string): boolean {
  let chain = chains.get(typeUpper);
  if (chain === undefined) chains.set(typeUpper, chain = getInheritanceChainAcrossSchemas(typeUpper));
  return chain.includes(parent);
}

const typeOf = (text: string): string => {
  const head = stepRecordHead(text);
  return head === null ? '' : text.slice(head.typeStart, head.typeEnd).toUpperCase();
};

/** One model's records, as a digest reads them: `line` resolves an id, `owned` holds the placements a product owns ({@link ownedPlacements}), `memo` the digests so far. */
export interface ShapeModel { line: (id: number) => string | undefined; normalize?: (id: number) => string | null; owned: ReadonlySet<number>; memo: ShapeDigests }

const products = new Map<string, boolean>();
/** Whether a record of `type` (as written, any case or alias) is a product. Rust: `is_product`. */
export function isProduct(type: string): boolean {
  let product = products.get(type);
  if (product === undefined) products.set(type, product = getProductTypes().has(resolveEntityNameAlias(type).toUpperCase()));
  return product;
}

/**
 * The placements some product of a model names as its `ObjectPlacement`, from
 * every record's type and text in source order. A repeated id is its last
 * record, as `CompactEntityIndex.get` reads it. Rust: `owned_placements`.
 */
export function ownedPlacements<S extends { type: string }>(records: Iterable<readonly [number, S]>, text: (span: S) => string): Set<number> {
  const byProduct = new Map<number, number>();
  for (const [id, span] of records) {
    const slot = isProduct(span.type) ? readStepSlots(text(span))?.slots[SLOTS[0]] : undefined;
    const ref = slot === undefined ? null : BARE_REF_RE.exec(slot);
    if (ref === null) byProduct.delete(id);
    else byProduct.set(id, Number(ref[1]));
  }
  return new Set(byProduct.values());
}

/**
 * `record`'s placement and representation digests (a type product's
 * representation maps in the second slot; both unset for anything else), or
 * `null` when a graph could not be verified. `model` is the record's.
 */
export function shapeSlots(record: string, model: ShapeModel): ShapeSlots | null {
  // The type first, from the head alone: most repeats are not products, and some are long relationships.
  const type = typeOf(record);
  const product = isProduct(type);
  const typeProduct = !product && inherits(resolveEntityNameAlias(type).toUpperCase(), 'IfcTypeProduct');
  const parsed = product || typeProduct ? readStepSlots(record) : null;
  if (parsed === null) return [undefined, undefined];
  if (typeProduct) {
    const list = parsed.slots[REPRESENTATION_MAPS] === undefined ? null : unwrapStepListSlot(parsed.slots[REPRESENTATION_MAPS]);
    const refs = list === null ? [] : splitStepListBody(list.body).map(item => BARE_REF_RE.exec(item));
    // As Rust's `ref_list_at`: every item one reference, or no slot.
    if (list === null || refs.some(ref => ref === null)) return [undefined, undefined];
    const parts: string[] = [];
    for (const ref of refs) {
      const digest = digestOf(Number(ref![1]), model);
      if (digest === null) return null;
      parts.push(digest);
    }
    return [undefined, deterministicGlobalId(parts.join(','))];
  }
  const slots: (string | undefined)[] = [];
  for (const index of SLOTS) {
    const ref = parsed.slots[index] === undefined ? null : BARE_REF_RE.exec(parsed.slots[index]);
    if (ref === null) { slots.push(undefined); continue; }
    const digest = digestOf(Number(ref[1]), model);
    if (digest === null) return null;
    slots.push(digest);
  }
  return slots;
}

/** Whether every slot set on both sides has the same digest. */
export const slotsAgree = (a: ShapeSlots, b: ShapeSlots): boolean =>
  a.every((x, i) => x === undefined || b[i] === undefined || x === b[i]);

/** Fill unset placement / representation slots of `earlier` from an adopted `later` product (#13132). */
export function adoptShapeSlots(earlier: ShapeSlots, later: ShapeSlots, adoptPlacement: boolean): ShapeSlots {
  if (earlier[1] !== undefined || later[1] === undefined) return earlier;
  return [adoptPlacement && earlier[0] === undefined ? later[0] : earlier[0], later[1]];
}

/** A record being digested: its own key, what it references in order (`null` for `$`), and what those read as. */
interface Frame { id: number; text: string; refs: (number | null)[]; parts: string[] }

/** The digest of `root`'s record graph, walked depth-first with an explicit stack; `null` as soon as any record in it is unverified. */
function digestOf(root: number, model: ShapeModel): string | null {
  const { memo } = model;
  const stack: Frame[] = [];
  const onPath = new Set<number>();
  /** `null` when `id` is unverified (it, a record it reaches, or a cycle); its digest when settled without a walk; `undefined` when its frame was pushed. */
  const enter = (id: number): string | null | undefined => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (onPath.has(id)) return null; // a cycle
    const text = model.line(id);
    if (text === undefined) return MISSING;
    const type = typeOf(text);
    if (isRootedType(type) || inherits(type, 'IfcRepresentationContext')) return POSITION;
    const normalized = model.normalize === undefined ? text : model.normalize(id);
    const key = normalized === null ? null : stepRecordKey(normalized);
    if (normalized === null || key === null) {
      memo.set(id, null);
      return null;
    }
    const refs = refsOf(normalized);
    onPath.add(id);
    // `PlacementRelTo`, a placement's first attribute, when a product owns it.
    // An IFC2X3 or IFC4 grid placement's first is its location, which no product owns.
    const parent = refs[0];
    stack.push({ id, text: key, refs, parts: inherits(type, 'IfcObjectPlacement') && typeof parent === 'number' && model.owned.has(parent) ? [POSITION] : [] });
    return undefined;
  };
  // Every record still on the path reaches the unverified one.
  const fail = (): null => {
    for (const frame of stack) memo.set(frame.id, null);
    return null;
  };
  let last = enter(root);
  if (last === null) return fail();
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    if (last !== undefined) top.parts.push(last);
    const next = top.refs[top.parts.length];
    if (next === null) {
      top.parts.push('$');
      last = undefined;
    } else if (next !== undefined) {
      last = enter(next);
      if (last === null) return fail();
    } else {
      stack.pop();
      onPath.delete(top.id);
      last = deterministicGlobalId(`${top.text}|${top.parts.join(',')}`);
      memo.set(top.id, last);
    }
  }
  return last ?? null;
}

/** The references and unset values inside a record's attribute list, in order: the positions `stepContentKey` writes as placeholders. */
function refsOf(record: string): (number | null)[] {
  const refs: (number | null)[] = [];
  let depth = 0;
  for (let i = 0; i < record.length;) {
    const past = skipStepTrivia(record, i);
    if (past !== i) { i = past === -1 ? record.length : past; continue; }
    const c = record[i];
    if (c === "'") {
      const end = stepStringLiteralEnd(record, i);
      i = end === -1 ? record.length : end;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === '$' && depth > 0) refs.push(null);
    else if (c === '#' && depth > 0) {
      let end = i + 1;
      while (end < record.length && record[end] >= '0' && record[end] <= '9') end++;
      if (end > i + 1) {
        const id = Number(record.slice(i + 1, end));
        refs.push(id <= 0xffffffff ? id : 0xffffffff); // an id past u32 names no record, as in Rust
        i = end - 1;
      }
    }
    i++;
  }
  return refs;
}
