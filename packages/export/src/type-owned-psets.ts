/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An `IfcTypeObject` owns its property sets through `HasPropertySets`, not
 * through an `IfcRelDefinesByProperties` — that relationship is how an
 * OCCURRENCE is defined. Getting the distinction wrong does not lose data, it
 * produces structurally wrong IFC that a schema-checking consumer rejects.
 *
 * Which side of the distinction an entity falls on is decided by its EFFECTIVE
 * class (see `effective-index.ts`): `StepExporter` used to read the source
 * record's class, so a type object the session had just created looked like an
 * occurrence and its psets went out on a relation (#2012).
 */

import type { IfcSourceBytes } from '@ifc-lite/parser';
import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import { BARE_REF_RE } from './reference-line-filter.js';
import {
  readStepSlots,
  replaceStepArgument,
  splitStepListBody,
  unwrapStepListSlot,
} from './step-argument-parser.js';
import { readEntityArgs, type EntityByteRangeIndex } from './subset-entity-reader.js';

/** `HasPropertySets` is slot 5 on every `IfcTypeObject` subtype, all schemas. */
export const HAS_PROPERTY_SETS_SLOT = 5;

/** class name → is it an `IfcTypeObject`. A property of the class, asked once
 *  per affected entity, so it is worth remembering. */
const typeObjectByClass = new Map<string, boolean>();

/**
 * Is this the class of an IFC type object (`IfcWallType`, `IfcDoorStyle` …)?
 *
 * **From the cross-schema inheritance chain, never from the name**, the same way
 * #2033 decides it and for the same reason: IFC2X3's `IfcDoorStyle` and
 * `IfcWindowStyle` are `IfcTypeProduct` subtypes that carry `HasPropertySets` at
 * slot 5 and do not end in `Type`. A `TYPE` suffix test called them occurrences
 * and routed their psets onto an `IfcRelDefinesByProperties` — precisely the
 * misclassification this module exists to prevent, on a class of file that is
 * still most of what is in the wild. The Duplex fixture has six of each; it is
 * not committed, so fetch it with `pnpm fixtures` (checksummed in
 * `tests/models/manifest.json`) and count for yourself — the
 * `overlay-effective-model.test.ts` case that reads it skips when it is absent.
 *
 * The suffix test was also too WIDE in the other direction:
 * `IfcRelDefinesByType` ends in `TYPE` and is a relationship, so a property edit
 * on one would have been written into its slot 5.
 *
 * A class no bundled schema declares has no chain to judge and is treated as an
 * occurrence. That is the safe direction: an `IfcRelDefinesByProperties` is
 * structurally valid for anything, whereas writing into slot 5 of a class we
 * cannot confirm has `HasPropertySets` there would be a guess that corrupts the
 * record. It is the same call `diff-scope.ts` makes about an unrecognised class,
 * and it costs a vendor type object its type-owned routing.
 *
 * Takes the class rather than an entity id, so a caller cannot accidentally
 * answer it from the source buffer when the overlay owns the record.
 */
export function isTypeClass(typeUpper: string | undefined): boolean {
  if (typeUpper === undefined) return false;
  const cached = typeObjectByClass.get(typeUpper);
  if (cached !== undefined) return cached;
  const isTypeObject = getInheritanceChainAcrossSchemas(typeUpper).includes('IfcTypeObject');
  typeObjectByClass.set(typeUpper, isTypeObject);
  return isTypeObject;
}

/** class name → is it an `IfcPropertySetDefinition`. Same caching as
 *  {@link isTypeClass}, for the same reason. */
const psetDefinitionByClass = new Map<string, boolean>();

/**
 * Is this the class of an `IfcPropertySetDefinition` (`IfcPropertySet`,
 * `IfcElementQuantity`, and any other schema-declared subtype)?
 *
 * From the cross-schema inheritance chain, the same way {@link isTypeClass}
 * decides its own question and for the same reason: a hand-listed pair of
 * names would need updating by hand the day a bundled schema adds another
 * subtype, and would silently mis-handle it in the meantime (#3351 item 2 —
 * an occurrence-owned pset reaching `exportAnonymizedSubset`'s `includedIds`
 * directly, rather than through an `IfcTypeObject`'s `HasPropertySets`,
 * which {@link isTypeClass} already governs).
 *
 * A class no bundled schema declares is treated as NOT a pset definition —
 * the safe direction here is the opposite of `isTypeClass`'s: silently
 * excluding an unrecognised class from a "drop unless kept" sweep would leak
 * it, so an unknown class is left for the ordinary `IFC_ROOT_TYPES` handling
 * to include or exclude on its own terms instead.
 */
export function isPropertySetDefinitionClass(typeUpper: string | undefined): boolean {
  if (typeUpper === undefined) return false;
  const cached = psetDefinitionByClass.get(typeUpper);
  if (cached !== undefined) return cached;
  const isPsetDefinition = getInheritanceChainAcrossSchemas(typeUpper).includes('IfcPropertySetDefinition');
  psetDefinitionByClass.set(typeUpper, isPsetDefinition);
  return isPsetDefinition;
}

/**
 * Read the valid positive `#id` references from a source-backed
 * `IfcTypeObject`'s `HasPropertySets` slot (slot 5), or `null` when the record
 * is not a type object, has no readable source bytes, omits `HasPropertySets`
 * (`$`), or has a non-list slot.
 *
 * Scans list items directly with `BARE_REF_RE` rather than `refGroupFromArg`
 * so a dirty/mixed list containing a non-reference token alongside valid
 * `#id`s still yields every valid `#id` instead of dropping the whole list.
 */
export function readSourceTypeOwnedPsetIds(
  store: { readonly source?: IfcSourceBytes },
  index: EntityByteRangeIndex,
  entityId: number,
  typeUpper?: string,
): number[] | null {
  const resolvedType = typeUpper ?? index.get(entityId)?.type?.toUpperCase();
  if (!isTypeClass(resolvedType)) return null;
  if (!store.source || store.source.byteLength <= 0) return null;
  const record = readEntityArgs({ source: store.source }, index, entityId);
  if (!record || record.args.length <= HAS_PROPERTY_SETS_SLOT) return null;
  const list = unwrapStepListSlot(record.args[HAS_PROPERTY_SETS_SLOT]);
  if (list === null) return null;
  const ids: number[] = [];
  for (const item of splitStepListBody(list.body)) {
    const refMatch = item.match(BARE_REF_RE);
    if (!refMatch) continue;
    const id = Number(refMatch[1]);
    if (Number.isSafeInteger(id) && id > 0) ids.push(id);
  }
  return ids;
}

/**
 * Narrow omitted references out of an `IfcTypeObject`'s `HasPropertySets` slot
 * (slot 5, `OPTIONAL SET [1:?] OF IfcPropertySetDefinition` in IFC2X3, IFC4,
 * and IFC4X3).
 *
 * Drops only bare `#N` items matching `isOmitted(N)`, preserving valid
 * non-omitted `#id`s, pre-existing phantom refs absent from the model, and any
 * non-reference tokens in a mixed list. Collapses an emptied list to `$`
 * (never schema-invalid `()`), and leaves `$`, missing, or non-list slots
 * (including intentional redaction from `applyScrub`) unchanged.
 */
export function narrowTypeOwnedPsetLine(
  line: string,
  isOmitted: (id: number) => boolean,
): string {
  const record = readStepSlots(line);
  if (record === null || record.slots.length <= HAS_PROPERTY_SETS_SLOT) return line;
  const rawAttr = record.slots[HAS_PROPERTY_SETS_SLOT];
  const list = unwrapStepListSlot(rawAttr);
  if (list === null) return line;
  const items = splitStepListBody(list.body);
  const survivors = items.filter((item) => {
    const refMatch = item.match(BARE_REF_RE);
    return !(refMatch && isOmitted(Number(refMatch[1])));
  });
  if (survivors.length === items.length) return line;
  const nextAttrs = [...record.slots];
  nextAttrs[HAS_PROPERTY_SETS_SLOT] = survivors.length > 0
    ? `${list.leading}(${survivors.join(',')})${list.trailing}`
    : `${list.leading}$${list.trailing}`;
  return `${record.prefix}${nextAttrs.join(',')}${record.suffix}`;
}

/**
 * The `HasPropertySets` list a type object should carry after export: the psets
 * it already had, with each affected one swapped for the replacement this export
 * generated, plus any replacement the original list did not name.
 *
 * An affected pset with no replacement is a deletion, and simply drops out.
 *
 * @param nameOf resolves a pset id to its Name, or null when it is not a source
 *   record this exporter can read (an overlay-created pset, say) — such an id is
 *   never "affected" and is carried through untouched.
 */
export function resolveTypeOwnedPsetIds(
  originalPsetIds: readonly number[],
  affectedPsetNames: ReadonlySet<string>,
  replacementPsetIds: ReadonlyMap<string, readonly number[]>,
  nameOf: (psetId: number) => string | null,
): number[] {
  const resolved: number[] = [];
  const consumed = new Map<string, number>();

  for (const psetId of originalPsetIds) {
    const psetName = nameOf(psetId);
    if (psetName && affectedPsetNames.has(psetName)) {
      const index = consumed.get(psetName) ?? 0;
      const replacementId = replacementPsetIds.get(psetName)?.[index];
      if (replacementId !== undefined) {
        resolved.push(replacementId);
        consumed.set(psetName, index + 1);
      }
      continue;
    }
    resolved.push(psetId);
  }

  for (const [psetName, ids] of replacementPsetIds) {
    for (let index = consumed.get(psetName) ?? 0; index < ids.length; index++) resolved.push(ids[index]);
  }

  return resolved;
}

/** A named HasPropertySets edit can supply an explicit list of references. */
export function namedTypeOwnedPsetIds(value: string): number[] | null {
  const token = value.trim();
  if (!token.startsWith('(') || !token.endsWith(')')) return null;
  const body = token.slice(1, -1).trim();
  if (body === '') return [];
  const ids = new Set<number>();
  for (const item of body.split(',')) {
    const reference = item.trim();
    if (!/^#\d+$/.test(reference)) return null;
    const id = Number(reference.slice(1));
    if (id <= 0 || id > 0xffff_ffff) return null;
    ids.add(id);
  }
  return [...ids];
}

/** The STEP token for a resolved `HasPropertySets` list (`$` when empty). */
export function hasPropertySetsToken(ids: readonly number[]): string {
  return ids.length > 0 ? `(${ids.map((id) => `#${id}`).join(',')})` : '$';
}

/** What the type-object rewrite produced for one entity. */
export interface TypeOwnedPsetRewrite {
  /**
   * The line to emit for the type object. NEVER null when there was a line to
   * start with: the rewrite pass owns this entity's only defining line, so
   * "could not repoint" must not become "not in the file".
   */
  line: string;
  /** Did `HasPropertySets` actually get repointed? */
  repointed: boolean;
}

/**
 * Repoint a type object's `HasPropertySets`, keeping the line either way.
 *
 * The caller has already made the source-iteration pass skip this entity
 * (`rewrittenEntityIds`), on the promise that this pass writes its replacement.
 * `replaceStepArgument` returns null for a record it cannot parse as
 * `#id=TYPE(...);` with at least six arguments — not a schema question (every
 * `IfcTypeObject` subtype declares `HasPropertySets` at slot 5) but an INPUT
 * one: a truncated or hand-mangled line in the file being exported. Returning
 * null to the caller made it emit nothing, and the entity then vanished from
 * the output entirely — not a wrong attribute, the whole record, in silence.
 *
 * So a failed replacement falls back to the line the mutation pipeline
 * produced, which is byte-for-byte what the source-iteration pass would have
 * written for this entity had it not been told to skip it. The property-set
 * change is lost — it has nowhere to go on a line without the slot — and
 * {@link typeOwnedPsetRewriteWarning} is how the caller says so out loud.
 */
export function rewriteTypeOwnedPsetLine(
  mutatedLine: string,
  resolvedPsetIds: readonly number[],
): TypeOwnedPsetRewrite {
  const rewritten = replaceStepArgument(
    mutatedLine,
    HAS_PROPERTY_SETS_SLOT,
    hasPropertySetsToken(resolvedPsetIds),
  );
  return rewritten !== null
    ? { line: rewritten, repointed: true }
    : { line: mutatedLine, repointed: false };
}

/**
 * Why a type object's property-set change could not be written, in the words a
 * consumer of `stats.warnings` needs: what was lost, what was kept, and that
 * neither is a transient failure they can retry away.
 */
export function typeOwnedPsetRewriteWarning(
  entityId: number,
  reason: 'unparseable-line' | 'no-source-bytes',
): string {
  if (reason === 'no-source-bytes') {
    return (
      `Type object #${entityId}: no source bytes were available to rewrite, so its `
      + 'property-set change was not applied and no line was written for it.'
    );
  }
  return (
    `Type object #${entityId}: its source line does not parse as a STEP record with a `
    + `HasPropertySets slot (slot ${HAS_PROPERTY_SETS_SLOT}), so its property-set change was `
    + 'not applied. The line was kept as it stands, carrying the session\'s other edits, rather '
    + 'than dropped — but any replacement property set this export generated for it is '
    + 'unreferenced. Repair the record in the source file and export again.'
  );
}
