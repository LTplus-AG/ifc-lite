/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-aware detection of ENUMERATION- and STRING-typed STEP attribute slots.
 *
 * `serializeAttributeValue` infers a named attribute's STEP form from the token
 * it is replacing. That works while there IS a token to read — a current
 * `.ELEMENT.` says "this slot is an enum", a current `'Wall A'` says "this slot
 * is text and the new value must be quoted" — and fails silently when the slot
 * holds `$`, where there is nothing to read. Two ways it fails:
 *
 *   - an enum came out quoted (`'USERDEFINED'`, not `.USERDEFINED.`);
 *   - a value that merely LOOKS like a token is emitted as one, so a `Tag` or
 *     `Name` of `#12` became an entity reference and `.FOO.` an enumeration.
 *     A room or tag literally named `#12` is ordinary on a real project.
 *
 * Both write a schema-invalid record rather than a wrong value, and the second
 * got wider when overlay-created records started padding missing slots with `$`
 * (#2006 review).
 *
 * A slot's declared type is statically known, so resolve it from the schema
 * instead of guessing from the previous value. Indices come from exactly the
 * resolution {@link getAttributeNamesAcrossSchemas} uses — the pinned IFC4
 * registry first, the bundled 2X3+4+4X3 union only when the pin knows the class
 * not at all — so an index from one is always an index into the other.
 * `attribute-slot-types.test.ts` asserts that alignment over every class in the
 * registry rather than trusting it.
 *
 * With the schema of the file, a class that IFC2X3 or IFC4X3 declares is read
 * from that schema's own registry: IFC2X3 has another attribute in some places,
 * and another type for some attributes (#14967). An index is then one into
 * `getAttributeNamesForSchema`. The rest of this comment is about the lookup
 * without a schema, or for a class the schema does not have.
 *
 * The one remaining gap is a leaf-declared, non-PredefinedType enum on a class
 * the pin does not carry. `IfcEntityInfo` records attribute NAMES only —
 * "types/optional flags are out of scope for the auditor (and not exposed by
 * the upstream SchemaInfo data)" — so those types do not exist in this repo to
 * be read, in the generated tables or anywhere else; closing that would take a
 * codegen change to `@ifc-lite/data`. Everything reachable without one is
 * covered: inherited slots via the nearest pinned ancestor, PredefinedType via
 * the declared domain.
 */

import {
  getAllAttributesForEntity,
  getAttributeNamesAcrossSchemas,
  getSchemaRegistryForVersion,
  resolveEntityNameAlias,
  type SchemaRegistry,
} from '@ifc-lite/parser';
import { IFC_ENTITY_NAMES, getEntitiesIfc2x3, getEntitiesIfc4Express, getEntitiesIfc4x3, type IfcEntityInfo } from '@ifc-lite/data';
import { ifc4Registry } from './ifc4-registry.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { escapeStepString, TextEditValue } from './step-serialization.js';

/** Union of every bundled schema, later schemas winning — mirrors the fallback
 *  inside `getAttributeNamesAcrossSchemas` so the two agree on indices. */
//  Built on first use (the tables decode on first use too).
let unionByUpper: Map<string, IfcEntityInfo> | undefined;
function getUnionByUpper(): Map<string, IfcEntityInfo> {
  if (unionByUpper === undefined) {
    const map = new Map<string, IfcEntityInfo>();
    for (const list of [getEntitiesIfc2x3(), getEntitiesIfc4Express(), getEntitiesIfc4x3()]) {
      for (const entity of list) map.set(entity.name.toUpperCase(), entity);
    }
    unionByUpper = map;
  }
  return unionByUpper;
}

/** Leaf kind of a text or reference STEP slot (#15350; enums belong to #14996). */
export type StepSlotKind = 'text' | 'reference';

/** Declared leaf kind and exact aggregate depth (0 = scalar, 1 = list, 2 = nested list). */
export interface StepSlotShape {
  readonly kind: StepSlotKind;
  readonly depth: number;
}

/** The declared-type classification of one class's positional slots. */
interface SlotTypes {
  /** Slots whose declared type is a scalar EXPRESS ENUMERATION. */
  readonly enums: ReadonlySet<number>;
  /** Slots whose declared type is a scalar EXPRESS STRING. */
  readonly strings: ReadonlySet<number>;
  /** Per-slot leaf kind and exact aggregate depth for text and reference slots. */
  readonly shapes: ReadonlyMap<number, StepSlotShape>;
}

const slotTypeCache = new Map<string, SlotTypes>();

interface DeclaredAttrMeta {
  readonly type: string;
  readonly isAggregate: boolean;
}

function pinnedAncestorAttributeMeta(info: IfcEntityInfo): Map<string, DeclaredAttrMeta> | null {
  const seen = new Set<string>();
  let cursor: IfcEntityInfo | undefined = info.parent
    ? getUnionByUpper().get(info.parent.toUpperCase())
    : undefined;
  while (cursor && !seen.has(cursor.name)) {
    seen.add(cursor.name);
    const attributes = getAllAttributesForEntity(cursor.name);
    if (attributes.length > 0) {
      return new Map(attributes.map((a) => [a.name, { type: a.type, isAggregate: Boolean(a.isArray || a.isList || a.isSet) }]));
    }
    cursor = cursor.parent ? getUnionByUpper().get(cursor.parent.toUpperCase()) : undefined;
  }
  return null;
}

/** Classify a declared EXPRESS attribute type into its leaf kind and aggregate depth. */
function classifyDeclaredShape(
  declaredType: string,
  isAggregate: boolean,
  registry: SchemaRegistry = ifc4Registry(),
  seen = new Set<string>(),
): { kind: StepSlotKind | 'enum'; depth: number } | null {
  const extra = isAggregate ? 1 : 0;
  const bracketDepth = (declaredType.match(/\[\]/g) ?? []).length;
  const name = declaredType.replace(/\[\]/g, '');
  if (Object.prototype.hasOwnProperty.call(registry.entities, name)) {
    return { kind: 'reference', depth: bracketDepth + extra };
  }
  if (Object.prototype.hasOwnProperty.call(registry.enums, name)) {
    return { kind: 'enum', depth: bracketDepth + extra };
  }
  if (seen.has(name)) return null;
  seen.add(name);
  const members = Object.prototype.hasOwnProperty.call(registry.selects, name) ? registry.selects[name] : undefined;
  if (members?.length) {
    const resolved = members.map((m) => classifyDeclaredShape(m, false, registry, new Set(seen)));
    return resolved.every((k) => k !== null && k.kind === 'reference' && k.depth === 0)
      ? { kind: 'reference', depth: bracketDepth + extra }
      : null;
  }
  const alias = Object.prototype.hasOwnProperty.call(registry.types, name) ? registry.types[name] : name;
  const agg = /^(?:LIST|SET|ARRAY|BAG)\s*\[[^\]]*\]\s*OF\s+(?:UNIQUE\s+)?(\w+)/i.exec(alias);
  if (agg) {
    const inner = classifyDeclaredShape(agg[1], false, registry, seen);
    return inner ? { kind: inner.kind, depth: bracketDepth + extra + 1 + inner.depth } : null;
  }
  if (/^ENUMERATION\b/i.test(alias)) return { kind: 'enum', depth: bracketDepth + extra };
  if (/^STRING\b/i.test(alias)) return { kind: 'text', depth: bracketDepth + extra };
  const next = /^\w+$/.exec(alias)?.[0];
  if (next && next !== name) {
    const inner = classifyDeclaredShape(next, false, registry, seen);
    return inner ? { kind: inner.kind, depth: bracketDepth + extra + inner.depth } : null;
  }
  return null;
}

/** Record one slot's shape and its scalar enum/string classification. */
function classify(
  declaredType: string,
  isAggregate: boolean,
  index: number,
  enums: Set<number>,
  strings: Set<number>,
  shapes: Map<number, StepSlotShape>,
  registry: SchemaRegistry = ifc4Registry(),
): void {
  const shape = classifyDeclaredShape(declaredType, isAggregate, registry);
  if (!shape) return;
  if (shape.kind === 'enum') {
    if (shape.depth === 0) enums.add(index);
    return;
  }
  shapes.set(index, { kind: shape.kind, depth: shape.depth });
  if (shape.depth === 0 && shape.kind === 'text') strings.add(index);
}

/**
 * Declared-type classification of `entityType`'s positional slots.
 *
 * Returns empty sets for classes neither source knows (vendor extensions),
 * which leaves those slots on the previous-token inference exactly as before.
 * Empty sets can never MISPLACE a value, so degrading to them is always safe.
 */
function getSlotTypes(entityType: string, version?: IfcSchemaVersion): SlotTypes {
  // Canonicalize FIRST, and cache on the canonical name: `getAttributeNames-
  // AcrossSchemas` resolves stratum aliases (IFCSOLIDSTRATUM →
  // IfcGeotechnicalStratum) before indexing the union, so a lookup that did not
  // would answer about a different attribute list than the one these indices
  // index into — and every alias of one class would get its own cache entry.
  const canonical = resolveEntityNameAlias(entityType);
  const upper = canonical.toUpperCase();
  // IFC4 is the pin itself.
  const own = version === 'IFC2X3' || version === 'IFC4X3' ? version : undefined;
  const key = `${own ?? ''}|${upper}`;
  const cached = slotTypeCache.get(key);
  if (cached) return cached;

  const enums = new Set<number>();
  const strings = new Set<number>();
  const shapes = new Map<number, StepSlotShape>();
  const registry = own && getSchemaRegistryForVersion(own);
  const declared = registry?.entities[IFC_ENTITY_NAMES[upper] ?? canonical]?.allAttributes;
  const pinned = getAllAttributesForEntity(canonical);
  if (declared) {
    declared.forEach(({ type, isArray, isList, isSet }, i) =>
      classify(type, Boolean(isArray || isList || isSet), i, enums, strings, shapes, registry));
  } else if (pinned.length > 0) {
    for (let i = 0; i < pinned.length; i++) {
      const a = pinned[i];
      classify(a.type, Boolean(a.isArray || a.isList || a.isSet), i, enums, strings, shapes);
    }
  } else {
    const info = getUnionByUpper().get(upper);
    if (info) {
      const names = getAttributeNamesAcrossSchemas(canonical);
      const ancestorMeta = pinnedAncestorAttributeMeta(info);
      if (ancestorMeta) {
        for (let i = 0; i < names.length; i++) {
          const meta = ancestorMeta.get(names[i]);
          if (meta) classify(meta.type, meta.isAggregate, i, enums, strings, shapes);
        }
      }
      if (info.predefinedTypes.length > 0) {
        const index = names.indexOf('PredefinedType');
        if (index >= 0) enums.add(index);
      }
    }
  }

  const resolved: SlotTypes = { enums, strings, shapes };
  slotTypeCache.set(key, resolved);
  return resolved;
}

/**
 * Zero-based positional slots on `entityType` whose declared type is an EXPRESS
 * ENUMERATION.
 */
export function getEnumTypedSlots(entityType: string, version?: IfcSchemaVersion): ReadonlySet<number> {
  return getSlotTypes(entityType, version).enums;
}

/**
 * Zero-based positional slots on `entityType` whose declared type bottoms out in
 * EXPRESS STRING (`IfcLabel`, `IfcText`, `IfcIdentifier`, …).
 *
 * These are the slots where a value must be QUOTED regardless of what it looks
 * like. Entity-reference and SELECT slots deliberately stay out: a bare `#12`
 * is the correct token there, and it is only in a text slot that emitting one
 * is a corruption.
 */
export function getStringTypedSlots(entityType: string, version?: IfcSchemaVersion): ReadonlySet<number> {
  return getSlotTypes(entityType, version).strings;
}

/**
 * Per-slot leaf kind (`text`, `reference`) and exact aggregate depth
 * (0 = scalar, 1 = list, 2 = nested list) for `entityType` in `version` (#15350).
 */
export function getStepSlotShapes(entityType: string, version?: IfcSchemaVersion): ReadonlyMap<number, StepSlotShape> {
  return getSlotTypes(entityType, version).shapes;
}

/**
 * ISO 10303-21 enumeration token body: a letter, then letters, digits or
 * underscores. Anything else is not an enumeration token at all.
 */
const ENUM_SYMBOL = /^[A-Z][A-Z0-9_]*$/;

/**
 * Serialize a value destined for an ENUM slot as a STEP enumeration token:
 * `.USERDEFINED.`, never `'USERDEFINED'`. Accepts the bare symbol or the
 * already-dotted form.
 *
 * Two different questions, answered differently:
 *
 * DOMAIN validity — "is `.FOO.` a legal value of IfcWallTypeEnum" — is NOT
 * checked. That is a schema question; the domain check with its `USERDEFINED` +
 * `ObjectType` fallback lives in `retype.ts`, where a carried-over value has to
 * survive a class change. Here the caller named this attribute explicitly, and
 * `.FOO.` is at least a well-formed token in the right lexical category.
 *
 * LEXICAL validity — "is this a token at all" — IS checked, because this
 * function owns the token form and nothing downstream can recover from getting
 * it wrong. `.A,B.` re-parses as TWO arguments and shifts every following slot;
 * `.O'BRIEN.` opens a string literal that swallows the rest of the record. The
 * damage is silent and spans the whole entity, not one attribute.
 *
 * An invalid symbol falls back to a quoted string rather than throwing or
 * dropping. Dropping is the bug class this whole change exists to fix. Throwing
 * would turn one odd attribute value into a failed save of the entire model —
 * strictly worse than one wrongly-typed slot in a file that still parses, still
 * has correct arity, and still shows the user the text they typed. A quoted
 * string is also exactly what this slot got before enum detection existed.
 */
export function serializeEnumToken(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '*') return '*';
  const symbol = trimmed.replace(/^\./, '').replace(/\.$/, '').trim().toUpperCase();
  if (symbol === '' || symbol === '$') return '$';
  if (!ENUM_SYMBOL.test(symbol)) {
    console.warn(
      `[StepExporter] "${value}" is not a valid STEP enumeration symbol; writing it as a quoted string. `
      + 'The record stays parseable, but the slot now holds text where the schema declares an enumeration.',
    );
    return serializeStringSlot(trimmed);
  }
  return `.${symbol}.`;
}

/**
 * Serialize a value destined for a STRING slot.
 *
 * Always quotes, never infers. `serializeAttributeValue` reads the token being
 * replaced to decide the form, so over a `$` slot it takes a value that merely
 * LOOKS like a token at face value: a `Tag` of `#12` became an entity
 * reference, `.FOO.` an enumeration. In a slot the schema declares as text, the
 * only legal tokens are a quoted string and the null marker, so there is
 * nothing to infer.
 *
 * `$` keeps its meaning as that marker. `*` is text (#14669): it stands for an
 * attribute a subtype derives, and no IFC schema derives a text one, so a
 * renamed element would lose the name its user typed. `''` does NOT fold
 * into `$`: STEP distinguishes a genuinely empty string (`''`) from an absent
 * one (`$`), IfcOpenShell preserves that distinction on read, and #4881/#4909
 * made the read side keep it too. Folding an edited `''` into `$` here made
 * an explicit empty `IfcLabel`/`IfcText` collapse to absent the moment it was
 * touched (#4931) — the caller's way to mark an attribute absent is to write
 * the `$` token itself, not the empty string.
 */
export function serializeStringSlot(value: string): string {
  if ((value as unknown) instanceof TextEditValue) return `'${escapeStepString(value.toString())}'`;
  if (value === '$') return value;
  return `'${escapeStepString(value)}'`;
}
