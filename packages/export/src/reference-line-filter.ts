/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STEP_TRIVIA } from '@ifc-lite/parser';
import { readStepSlots, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import { unwrapReferenceListSlot } from './step-reference-list-slot.js';
import { opensStepRecord } from './step-record-frame.js';
import { readRelationshipSlotLowerBound } from './relationship-slot-bounds.js';
import type { IfcSchemaVersion } from './schema-converter.js';

/**
 * `#N=TYPE(...)` record split into prefix/type/args/suffix, with STEP trivia
 * (whitespace and/or a `/* ... *​/` comment, #3789) tolerated between the
 * type name and `(` — same adjacency fix as `entity-extractor.ts`'s
 * `extractEntity`. Shared by both line rewriters below.
 *
 * Groups: 1=prefix, 2=type, 3=args, 4=suffix. The type needs its OWN capture
 * because slicing it back out of the prefix only worked while nothing could
 * sit between it and `(`: a commented record yielded the type
 * `IFCRELCONNECTSSTRUCTURALMEMBER/* c *​/`, matching no {@link
 * isOptionalTrailingRef} entry, so its omitted trailing ref dropped the WHOLE
 * line instead of becoming `$`. `.trim()` hides the whitespace-only form.
 */
export const BARE_REF_RE = new RegExp(`^${STEP_TRIVIA}#(\\d+)${STEP_TRIVIA}$`); // bare `#N` ref, trivia-tolerant (#4227), exported for reuse

/**
 * Rewrite (or withhold) a relationship's OWN line so it never names an
 * excluded entity — the id, not just the byte range, has to disappear.
 *
 * `getVisibleEntityIds` keeps a hidden PRODUCT's own defining line out of the
 * export, and `collectReferencedEntityIds` refuses to WALK INTO one (that is
 * what `hiddenIds` is passed as `excludeIds` for). Neither touches the
 * relationship that named it: `IFCREL*` is an unconditional root — relationships
 * point at products, never the reverse, so they must stay reachable for psets,
 * materials and types to survive the closure — and a root's own bytes are
 * copied to the output VERBATIM. So a `IfcRelContainedInSpatialStructure`
 * naming both a kept and a hidden wall keeps naming the hidden one; the file
 * that ships has a `#N` with no `#N=` line, which strict readers reject and
 * lenient ones silently mis-place (confirmed on #2398, root-caused to this
 * exact gap).
 *
 * Fixed here rather than by teaching the closure to special-case every
 * `IFCREL*` subtype: the two shapes below are SYNTACTIC, not semantic, so one
 * function covers every relationship class without a table of which attribute
 * index means what per type.
 *
 *  - A `#N` inside a NESTED parenthesised list (`RelatedObjects`,
 *    `RelatedElements`, …): drop just that member. Withhold the record
 *    when the list empties, except for IfcPresentationLayerWithStyle.LayerStyles,
 *    which permits SET [0:?] even though AssignedItems requires SET [1:?].
 *  - A bare top-level `#N` (`RelatingSpace`, `RelatedOpeningElement`, …): a
 *    single-valued STEP attribute has no spelling for "omitted but this one
 *    was mandatory", so a hidden reference here withholds the whole line —
 *    the same choice `propagateOpeningExclusions` already makes for the one
 *    case (`IfcRelVoidsElement`, relating side hidden) it special-cased before
 *    this function existed.
 *
 * Returns the line unchanged when it names nothing excluded, a rewritten line
 * when a list member was dropped, or `null` to mean "do not emit this
 * relationship at all". A STEP entity line whose validated slot layout cannot
 * be read is withheld too: retaining an unverified line here could retain the
 * exact excluded reference this output gate exists to remove. Non-entity text
 * is returned unchanged.
 *
 * `isExcluded` is a predicate rather than a fixed `Set` because "excluded"
 * has two independent sources that a caller may need to combine: a
 * `visibleOnly` hidden PRODUCT id (`hiddenProductIds`, a plain membership
 * test) and a TOMBSTONED id (`effective.isDeleted`, answered by the overlay
 * for every id, not just a precomputed set) — the DELETION-path instance of
 * this exact dangling-ref shape (#2398): a relationship that still names an
 * entity the session deleted ships the same `#N` with no `#N=` line, on a
 * path with no `visibleOnly` involved at all.
 *
 * `schemaVersion` is optional and, when given, holds a narrowed list to its
 * OWN declared lower bound (`relationship-slot-bounds.ts`, reading the line's
 * own `record.type` against the version-correct schema registry) before
 * accepting the narrowing — see that file's doc for why: an `IFCREL*` line's
 * own list attributes are never declared above `[1:?]` in any of the three
 * schemas this repo ships (checked across all `IfcRel*` entities), so every
 * EXISTING caller that omits it keeps its exact prior behaviour. A
 * `STYLE_RESCUE_TYPES` line CAN carry a higher bound —
 * `IfcTextureMap.Vertices` is `LIST [3:?]` — so callers on that path (#5262)
 * pass it. When narrowing would still drop a slot below its own bound, the
 * slot is left exactly as the source wrote it, the excluded ref(s) still
 * dangling: the same "narrow reach only, never a new invalid shape" choice
 * `narrowNonRelPositionalRefLists` already makes for the sibling
 * non-relationship rule (#5181).
 */
/** Why {@link filterRelationshipLineDetailed} withheld a relationship or style record. */
export type WithholdReason = 'unreadable' | 'empty-list' | 'bare-ref';

/** Outcome of filtering excluded references out of a relationship or style line. */
export type RelationshipLineFilterResult =
  | { readonly kind: 'kept'; readonly line: string }
  | {
      readonly kind: 'withheld';
      readonly reason: WithholdReason;
      readonly entityType?: string;
      readonly slotIndex?: number;
      readonly excludedIds: readonly number[];
    };

/**
 * Like {@link filterHiddenRefsFromRelationshipLine}, but records why a record
 * was withheld (`unreadable`, `empty-list`, or `bare-ref`), which slot caused
 * it, and which excluded ids were removed from that slot.
 */
export function filterRelationshipLineDetailed(
  line: string,
  isExcluded: (id: number) => boolean,
  schemaVersion?: IfcSchemaVersion,
): RelationshipLineFilterResult {
  const record = readStepSlots(line);
  // This helper is also the output gate for relationship/source-style lines.
  // Once a line identifies itself as a STEP entity, refusing its slot layout
  // must withhold the whole record; emitting it unchanged can retain exactly
  // the dangling reference this gate exists to remove (#4200).
  if (record === null) {
    return opensStepRecord(line)
      ? { kind: 'withheld', reason: 'unreadable', excludedIds: [] }
      : { kind: 'kept', line };
  }
  const attrs = [...record.slots];
  const entityType = record.type;

  let changed = false;
  const nextAttrs: string[] = [];
  for (let index = 0; index < attrs.length; index++) {
    const rawAttr = attrs[index];
    const list = unwrapReferenceListSlot(rawAttr);
    if (list !== null) {
      const items = splitStepListBody(list.body);
      const survivors: string[] = [];
      let excludedIds: number[] | null = null;
      for (const item of items) {
        const refMatch = item.match(BARE_REF_RE);
        if (refMatch) {
          const id = Number(refMatch[1]);
          if (isExcluded(id)) {
            (excludedIds ??= []).push(id);
            continue;
          }
        }
        survivors.push(item);
      }
      if (excludedIds !== null) {
        const emptyLayerStyles = entityType === 'IFCPRESENTATIONLAYERWITHSTYLE' && attrs.length === 8 && index === 7;
        if (survivors.length === 0 && !emptyLayerStyles) {
          return { kind: 'withheld', reason: 'empty-list', entityType, slotIndex: index, excludedIds };
        }
        if (schemaVersion !== undefined) {
          const lowerBound = readRelationshipSlotLowerBound(entityType, index, schemaVersion);
          if (lowerBound !== undefined && survivors.length < lowerBound) {
            // Narrowing would still leave this slot below its OWN declared
            // lower bound (#5262) — e.g. `IfcTextureMap.Vertices`,
            // `LIST [3:?]`: 2 survivors is a DIFFERENT invalid file than the
            // dangling ref it would replace. Leave it exactly as the source
            // wrote it; the excluded ref stays dangling, the pre-existing
            // defect class this whole gate only narrows the REACH of.
            nextAttrs.push(rawAttr);
            continue;
          }
        }
        changed = true;
        nextAttrs.push(`${list.leading}(${survivors.join(',')})${list.trailing}`);
        continue;
      }
      nextAttrs.push(rawAttr);
      continue;
    }

    const attr = rawAttr.trim();
    const refMatch = attr.match(BARE_REF_RE);
    if (refMatch && isExcluded(Number(refMatch[1]))) {
      if (isOptionalTrailingRef(entityType, attrs.length, index)) {
        const leading = rawAttr.slice(0, rawAttr.indexOf(attr));
        const trailing = rawAttr.slice(rawAttr.indexOf(attr) + attr.length);
        changed = true;
        nextAttrs.push(`${leading}$${trailing}`);
        continue;
      }
      return { kind: 'withheld', reason: 'bare-ref', entityType, slotIndex: index, excludedIds: [Number(refMatch[1])] };
    }
    nextAttrs.push(rawAttr);
  }

  if (!changed) return { kind: 'kept', line };
  return { kind: 'kept', line: `${record.prefix}${nextAttrs.join(',')}${record.suffix}` };
}

export function filterHiddenRefsFromRelationshipLine(
  line: string,
  isExcluded: (id: number) => boolean,
  schemaVersion?: IfcSchemaVersion,
): string | null {
  const result = filterRelationshipLineDetailed(line, isExcluded, schemaVersion);
  return result.kind === 'kept' ? result.line : null;
}

/**
 * The ONE named exception to "a single-valued STEP attribute has no spelling
 * for omitted": `IfcRelConnectsStructuralMember.ConditionCoordinateSystem`
 * (position 10 of 10 — `GlobalId, OwnerHistory, Name, Description,
 * RelatingStructuralMember, RelatedStructuralConnection, AppliedCondition,
 * AdditionalConditions, SupportedLength, ConditionCoordinateSystem`) is
 * declared `OPTIONAL IfcAxis2Placement3D` in both IFC4 (`IFC4_ADD2_TC1.exp`
 * line 8523) and IFC4X3 (`IFC4X3.exp` line 9774), and `IFCAXIS2PLACEMENT3D`
 * is the one entry in {@link isGeometryEntity}'s allowlist (`@ifc-lite/export`'s `step-geometry-types.ts`) an
 * `IFCREL*` line can name in a single-valued slot — re-derived by scanning
 * every `IFCREL*` attribute in both schema files against that allowlist
 * (`scripts/` has no permanent copy of this scan; it was run ad hoc against
 * `packages/codegen/schemas/*.exp` and found exactly this one hit).
 *
 * `$` here loses nothing IFC4/IFC4X3 requires: the attribute is optional by
 * schema, so a reader must already accept it absent. Withholding the whole
 * relationship instead — the general rule below, correct for every OTHER
 * `IFCREL*` bare-scalar slot, none of which this scan found to be optional —
 * would delete the member-to-connection association over one dispensable
 * coordinate system, under `includeGeometry: false` alone, with no
 * `visibleOnly` and no deletion involved.
 *
 * Deliberately narrow rather than a general schema-optionality table: the
 * scan that justifies it is exact for the schemas this repo ships (IFC2X3,
 * IFC4, IFC4X3) and covers a single position of a single entity type, so a
 * position-indexed special case is bounded and checkable; a general table
 * would need every `IFCREL*` attribute's optionality across three schemas
 * and would change output for classes this scan proved unaffected. Matched
 * on the exact type token and attribute COUNT (10) rather than just position
 * 10, so `IFCRELCONNECTSWITHECCENTRICITY` — the one subtype, which appends
 * `ConnectionConstraint` as an 11th, MANDATORY attribute and pushes
 * `ConditionCoordinateSystem` to position 9 of 11 — is excluded from this
 * arm and falls through to the general withhold rule; that mandatory 11th
 * attribute cannot itself be `$`, and a rewrite that only spelled position 9
 * regardless of type would be wrong for that subtype's own dangling case.
 */
function isOptionalTrailingRef(entityType: string, attrCount: number, index: number): boolean {
  return entityType === 'IFCRELCONNECTSSTRUCTURALMEMBER' && attrCount === 10 && index === 9;
}

/**
 * The "does this relationship's own line survive at all" half of
 * {@link filterHiddenRefsFromRelationshipLine}, extracted as a standalone
 * predicate over an already-grouped ref list rather than raw STEP text — so
 * `collectReferencedEntityIds` can apply the exact same bridging decision to
 * an overlay-created `IFCREL*` entity (whose references never had STEP text
 * to begin with) as it does to a source-backed one. One function, called from
 * both branches of the closure walk, is what makes the two paths
 * structurally unable to diverge again — see the #2548 authored-path gap this
 * closes.
 *
 * Each element of `refGroups` is one authored attribute's contribution:
 *
 *  - an ARRAY is a SET/LIST attribute (`RelatedObjects`, …) — it blocks
 *    bridging only when it names at least one id and EVERY one is excluded
 *    (an empty list, or one with a survivor, does not).
 *  - a bare NUMBER is a single-valued attribute (`RelatingType`, …) — it
 *    blocks bridging the instant that one id is excluded, regardless of any
 *    other group, mirroring "a single-valued STEP attribute has no spelling
 *    for omitted" from `filterHiddenRefsFromRelationshipLine`'s own doc.
 */
export function relationshipRefsSurviveExclusion(
  refGroups: ReadonlyArray<number | readonly number[]>,
  isExcluded: (id: number) => boolean,
): boolean {
  for (const group of refGroups) {
    if (Array.isArray(group)) {
      if (group.length > 0 && group.every(isExcluded)) return false;
    } else if (isExcluded(group as number)) {
      return false;
    }
  }
  return true;
}

/**
 * Parse a source-backed relationship's decoded STEP line into the same
 * grouped shape {@link relationshipRefsSurviveExclusion} takes, POSITION-
 * ALIGNED with the line's top-level STEP arguments (one array entry per
 * argument, `undefined` where that argument names no reference) — the form
 * {@link relationshipRefGroupsFromSourceLine} needs to splice a positional or
 * named-attribute override into the right slot.
 *
 * Built from the exact same primitives (`splitTopLevelListItems`, the `#(\d+)`
 * ref pattern) `filterHiddenRefsFromRelationshipLine` uses, so the two
 * extraction routes (this one from text, `refGroupsOf` from an authored
 * attribute list) feed the SAME decision function identically. A line that
 * does not parse as a single `#N=TYPE(...);` record yields no groups. Callers
 * that emit source records separately apply the withholding gate above.
 *
 * A parenthesised list holding a NON-reference item (an inline typed value
 * alongside, or instead of, `#N` members) yields `undefined` for that slot
 * rather than a groups-worth of only the ref members: such an item always
 * survives `filterHiddenRefsFromRelationshipLine`'s own per-item filter (it
 * only ever drops an `#N` item), so a list containing one can never be the
 * reason that function withholds the whole line — treating the ref-only
 * subset as a blocking group here would let this predicate refuse a bridge
 * `filterHiddenRefsFromRelationshipLine` does not (CodeRabbit finding on
 * #2637: this used to collapse a mixed list to "every remaining id
 * excluded" and block on it).
 */
/**
 * Classify ONE already-split top-level STEP argument token as a
 * `relationshipRefsSurviveExclusion` group: a parenthesised SET/LIST becomes
 * a `number[]` of the `#N` members it holds (or `undefined` when it mixes in
 * a non-reference item — see {@link extractRelationshipRefGroupsIndexed}'s
 * doc for why a mixed list can never be the reason a line is withheld), a
 * bare `#N` becomes that `number`, and anything else (`$`, a literal, an
 * enum token) becomes `undefined`.
 *
 * Factored out of {@link extractRelationshipRefGroupsIndexed} so a caller
 * that already has an entity's arguments split (`subset-entity-reader.ts`'s
 * `readEntityArgs`, used by `anonymize-export.ts` to pre-prune an
 * unresolvable relationship ahead of the closure walk) can classify each one
 * without re-deriving this same char-by-char grouping rule a second time —
 * exactly the class of duplicated STEP-line parsing this module's own
 * comments (#2637) call out as a defect source.
 */
export function refGroupFromArg(attr: string): number | number[] | undefined {
  const list = unwrapReferenceListSlot(attr);
  if (list !== null) {
    const ids: number[] = [];
    let hasNonRefItem = false;
    for (const item of splitStepListBody(list.body)) {
      const refMatch = item.match(BARE_REF_RE);
      if (refMatch) ids.push(Number(refMatch[1]));
      else hasNonRefItem = true;
    }
    return hasNonRefItem ? undefined : ids;
  }
  const refMatch = attr.trim().match(BARE_REF_RE);
  return refMatch ? Number(refMatch[1]) : undefined;
}

export function extractRelationshipRefGroupsIndexed(line: string): Array<number | number[] | undefined> {
  const record = readStepSlots(line);
  return record === null ? [] : record.slots.map(refGroupFromArg);
}

/** Every reference inside each list slot of `line`, nested lists included;
 * empty for a slot that holds no list. */
export function extractRelationshipListRefsIndexed(line: string): number[][] {
  const listRefs = (attr: string): number[] => {
    const list = unwrapStepListSlot(attr);
    return list === null ? [] : splitStepListBody(list.body).flatMap((item) => {
      const ref = item.match(BARE_REF_RE);
      return ref ? [Number(ref[1])] : listRefs(item);
    });
  };
  return (readStepSlots(line)?.slots ?? []).map(listRefs);
}

/**
 * Parse `line` into the position-aligned shape, then — when `entityIndex` can
 * answer for `entityId` — let it splice in a queued positional or
 * named-attribute override before flattening. Falls back to the plain
 * parsed-from-text groups when the index has no `refGroupsOf`, or answers
 * undefined for this id (the common case: most entities carry no mutation at
 * all, so this stays a cheap parse plus a couple of map lookups, not extra
 * allocation).
 *
 * Used two ways in `collectReferencedEntityIds`: for the `IFCREL*` bridge
 * decision — {@link relationshipRefsSurviveExclusion} checks the groups this
 * returns — and, more generally, for ANY source-backed entity's own enqueued
 * refs once `hasSourceMutation` says a mutation is queued for it, `IFCREL*`
 * or not. Despite the name, nothing here is relationship-specific: it is
 * purely syntactic `#N=TYPE(...)` positional parsing, the same reason
 * {@link filterHiddenRefsFromRelationshipLine} needs no per-subtype table.
 */
export function relationshipRefGroupsFromSourceLine(
  entityIndex: {
    refGroupsOf?(
      id: number,
      sourceGroups?: ReadonlyArray<number | readonly number[] | undefined>,
    ): ReadonlyArray<number | readonly number[]> | undefined;
  },
  entityId: number,
  line: string,
): ReadonlyArray<number | readonly number[]> {
  const indexed = extractRelationshipRefGroupsIndexed(line);
  const effective = entityIndex.refGroupsOf?.(entityId, indexed);
  if (effective) return effective;
  const groups: Array<number | number[]> = [];
  for (const group of indexed) if (group !== undefined) groups.push(group);
  return groups;
}
