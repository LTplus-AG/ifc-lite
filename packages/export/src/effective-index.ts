/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The effective model: what the file WILL say, not what it said when parsed.
 *
 * `IfcDataStore` answers for the source buffer. The `MutablePropertyView`
 * overlay knows what the session has since created, retyped and deleted, and
 * never writes back into the store (its buffer and `CompactEntityIndex` are
 * immutable by construction — see `StoreEditor`). So every export pass that
 * asked `dataStore` a question the overlay owns produced a saved file that
 * disagreed with what the user did (#2012):
 *
 *   - a `visibleOnly` closure computed from `entityIndex.byId` can never make an
 *     overlay-created entity a root, nor walk into one, so a created wall was
 *     silently absent from the export;
 *   - `endsWith('TYPE')` on the source record's class misses an overlay-created
 *     `IfcWallType`, so its psets were emitted as occurrence relations;
 *   - and a tombstoned entity still looked alive to the pset/quantity passes.
 *
 * This module is the one place those questions are answered. Every consumer
 * takes the index rather than reaching for `dataStore`, so a new pass cannot
 * reintroduce the defect by forgetting to ask the overlay: there is nothing
 * else to ask.
 *
 * Three distinctions the shape deliberately keeps:
 *
 *   - {@link EffectiveEntityIndex.get} answers *as authored or parsed* — the
 *     source record's class and byte range, or the creation payload's class.
 *     {@link EffectiveEntityIndex.typeOf} answers the *effective* class, with
 *     retypes applied and normalised to the UPPERCASE form the store uses.
 *     The source-iteration pass needs the former (it hands the original class
 *     to `retypeStepLine` as the from-type); every classification needs the
 *     latter.
 *   - a tombstoned id does not exist: `get` returns undefined, `has` is false,
 *     and iteration skips it. `isDeleted` is what distinguishes "deleted" from
 *     "never existed" for callers that must tell them apart.
 *   - an overlay-created record has no bytes, so its outgoing references are
 *     read from its authored attributes by {@link EffectiveEntityIndex.refsOf}
 *     instead of scanned out of the source buffer.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { borrowedCreatedRows, EMPTY_CREATED, type CreatedRows } from './effective-index-created-rows.js';
import {
  getCompleteEntityIndex,
  type CompleteEntityIndex,
} from './entity-iteration.js';
import { OverlayIndex } from './effective-index-overlay.js';
import {
  authoredEntityRefs,
  hasQueuedSourceMutation,
  effectiveListRefs,
  effectiveSingleRef,
  sourceBackedRefGroups,
} from './effective-index-refs.js';

export { authoredEntityRefs };

/**
 * The complete source index (`byId` + any deferred property atoms) with the
 * overlay folded in. Extends {@link CompleteEntityIndex}, so anything that
 * already takes the source view takes this one.
 */
export interface EffectiveEntityIndex extends CompleteEntityIndex {
  /** Effective IFC class, UPPERCASE, retype applied. Undefined when the id does
   *  not exist in the effective model (unknown, or tombstoned). */
  typeOf(id: number): string | undefined;
  /**
   * The same answer for an id whose record you are already holding — on an
   * iteration path, where the extra `get` is not free.
   *
   * `CompactEntityIndex.get` binary-searches and allocates an `EntityRef` per
   * call, so re-deriving the class from the id while iterating would cost
   * O(E log E) plus one allocation per entity for a string the loop already has.
   */
  effectiveType(id: number, recordType: string): string;
  /** Created by the overlay this session (no source record). */
  isOverlayCreated(id: number): boolean;
  /** Tombstoned by the overlay this session. True for a source entity the
   *  session deleted AND for one it created and then deleted. */
  isDeleted(id: number): boolean;
  /** Outgoing `#id` references of an OVERLAY-created record, or undefined when
   *  the id has source bytes to scan instead. */
  refsOf(id: number): readonly number[] | undefined;
  /**
   * The same references as {@link refsOf}, GROUPED by authored attribute
   * instead of flattened — a SET/LIST-valued attribute (`RelatedObjects`, …)
   * as a nested array of ids, a single-valued attribute (`RelatingType`, …)
   * as a bare id. `refsOf`'s flat list cannot tell those apart, and the
   * closure walk needs to: it decides whether an overlay-created `IFCREL*`
   * may bridge into what it references using the exact same list-vs-bare
   * distinction `filterHiddenRefsFromRelationshipLine` makes for a
   * source-backed relationship's OUTPUT line (see
   * `relationshipRefsSurviveExclusion` in `reference-collector.ts`) — without
   * this, the authored path could only ask "is EVERY id excluded", which
   * wrongly permits bridging when a relationship's sole SUBJECT is hidden but
   * its unrelated TARGET (a pset id, never itself excludable) survives (#2548).
   * Optional: undefined for the id, or when the caller has no overlay.
   *
   * `sourceGroups` is the SAME grouped shape, already parsed from a
   * SOURCE-backed entity's raw STEP line by the caller (`reference-collector.ts`
   * has no other way to get one — this class has no bytes to read). When `id`
   * is source-backed (not overlay-created) and carries a queued positional or
   * named-attribute mutation, this splices that mutation's EFFECTIVE value in
   * at the right group before returning — otherwise the caller's raw-text
   * parse is stale where an edit retargeted a reference the source bytes
   * never show (#2637 follow-up). Ignored (and safe to omit) for an
   * overlay-created id, which always has its own authored payload to start
   * from instead.
   */
  refGroupsOf?(
    id: number,
    sourceGroups?: ReadonlyArray<number | readonly number[] | undefined>,
  ): ReadonlyArray<number | readonly number[]> | undefined;
  /**
   * Cheap existence check — no decode, no parse — for "does this SOURCE-backed
   * id carry ANY queued positional or named-attribute mutation at all". False
   * for an overlay-created id (its refs come from {@link refsOf} instead) and
   * for a tombstoned one.
   *
   * `collectReferencedEntityIds` in `reference-collector.ts` only pays for
   * decoding a SOURCE-backed entity's STEP line and re-deriving mutation-aware
   * groups (via {@link refGroupsOf}) on the `IFCREL*` bridge path, because
   * that path already needs the parse for its own bridge decision regardless
   * of whether a mutation exists. An ordinary PRODUCT never takes that path,
   * so a plain `setPositionalAttribute`/`setAttribute` retargeting one of its
   * references onto an id the source bytes never named was invisible to the
   * closure — the byte scan of the original bytes has no way to see it — while
   * emission (which does apply the mutation) still wrote the new id into the
   * output line: a dangling ref with no `visibleOnly` involved (#2637
   * follow-up, round 6: found via a retype-out-of-`IFCREL*` fused with a
   * same-record retarget, but reproduces identically with NO retype at all —
   * it is a general gap in the closure, not a retype-specific one). This
   * method exists so the walk can gate the SAME per-entity decode/parse cost
   * behind a cheap map lookup for every OTHER entity type too, instead of
   * paying it unconditionally for every source-backed entity in the file.
   */
  hasSourceMutation?(id: number): boolean;
  /**
   * The effective `#id` value of ONE NAMED attribute of an overlay-created
   * record, or of a source-backed record with queued attribute/positional
   * mutations (falling back to `sourceRef` when no mutation overrides that
   * slot). Returns undefined when the record is tombstoned or the effective
   * value carries no reference.
   *
   * `refsOf` cannot answer a positional question: it deliberately UNIONS the
   * creation payload with every queued override (see its own doc), so a
   * caller that needs a *specific* attribute — e.g. `IfcRelVoidsElement`'s
   * `RelatingBuildingElement` — cannot recover it positionally from that
   * union once the record has been edited after creation (#2347). This
   * resolves by name instead: a positional mutation wins at the resolved
   * schema index, followed by a named mutation, then the
   * creation-payload value (or caller-supplied `sourceRef`) at that index.
   */
  effectiveAttributeRef(id: number, attrName: string, sourceRef?: number, matchWriterRetype?: boolean): number | undefined;
  /**
   * The references of the same attribute when its effective value is a list,
   * else empty. A single-reference attribute never validly holds one, so a
   * caller must not treat these as {@link effectiveAttributeRef} answers.
   * Optional: absent on a test double without list values.
   */
  effectiveAttributeListRefs?(id: number, attrName: string, sourceRefs?: readonly number[], matchWriterRetype?: boolean): readonly number[];
  /** Effective UPPERCASE-type → ids index: tombstones removed, retypes moved to
   *  their new class, overlay creations added. */
  readonly byType: Map<string, number[]>;
  /** Model schema identifier (`IFC2X3`, `IFC4`, `IFC4X3`, …), when known. */
  readonly schema?: string;
}

/**
 * Build the effective view over a store plus its overlay.
 *
 * Passing no view, or `applyMutations: false`, returns the source view
 * unchanged — the same object `getCompleteEntityIndex` would hand back, with no
 * per-entity wrapper and no extra allocation on the common export path. An
 * overlay that has queued nothing structural (no creates, no deletes, no
 * retypes) takes the same fast path: attribute and property edits do not change
 * which entities exist or what class they are.
 *
 * "Fast path" means `byType`/`size`/`get`/`has` stay pointer-identical to the
 * source view's own — no id's existence or class can differ when nothing
 * structural is queued, so there is nothing there for a wrapper to change.
 * `refGroupsOf` is a different question: a source-backed `IFCREL*`'s
 * reference can absolutely differ from its raw bytes when the ONLY thing
 * queued is a positional/named-attribute edit retargeting it — the exact
 * case with no create, delete or retype to trigger the `OverlayIndex` branch
 * below. `sourceOnly` still answers that one from `view` when a view is
 * available, so a `visibleOnly` closure walk sees it even on this fast path
 * (#2637 follow-up: CodeRabbit found the closure could keep judging such an
 * id by its stale, pre-edit reference).
 */
export function getEffectiveEntityIndex(
  dataStore: IfcDataStore,
  mutationView: MutablePropertyView | null | undefined,
  applyMutations: boolean,
  // A reader without point lookups can share its per-export snapshot with the index.
  retypeSnapshot?: ReadonlyMap<number, { newType: string }>,
): EffectiveEntityIndex {
  const base = getCompleteEntityIndex(dataStore);
  const view = applyMutations ? (mutationView ?? null) : null;

  let created: CreatedRows = EMPTY_CREATED;
  if (view && typeof view.getNewEntities === 'function') {
    created = borrowedCreatedRows(view) ?? new Map(Array.from(view.readNewEntities?.() ?? view.getNewEntities(), entity => [entity.expressId, entity]));
  }
  const tombstones: ReadonlySet<number> =
    view && typeof view.getTombstones === 'function' ? view.getTombstones() : EMPTY_IDS;
  const retypes: ReadonlyMap<number, { newType: string }> =
    view && typeof view.getTypeMutations === 'function' ? retypeSnapshot ?? view.getTypeMutations() : EMPTY_RETYPES;
  if (created.size === 0 && tombstones.size === 0 && retypes.size === 0) {
    // @raw-entity-enumeration-ok canonical effective index uses source buckets only when no create/delete/retype changes exist
    return sourceOnly(base, dataStore.entityIndex.byType, view, dataStore.schemaVersion);
  }
  // @raw-entity-enumeration-ok canonical overlay index copies these source buckets, then applies creates, tombstones and retypes
  return new OverlayIndex(base, dataStore.entityIndex.byType, view!, created, tombstones, retypes, dataStore.schemaVersion);
}

const EMPTY_IDS: ReadonlySet<number> = new Set<number>();
const EMPTY_RETYPES: ReadonlyMap<number, { newType: string }> = new Map();

/** The no-overlay answer: the source view, with the extra questions answered
 *  the only way the buffer can answer them.
 *
 *  `view` is still threaded through (not discarded, despite there being no
 *  create/delete/retype to react to) purely so `refGroupsOf` can resolve a
 *  source-backed id's positional/named-attribute mutations — see this
 *  function's own doc for why that is a real, reachable gap otherwise. */
function sourceOnly(
  base: CompleteEntityIndex,
  byType: Map<string, number[]>,
  view: MutablePropertyView | null,
  schema: string | undefined,
): EffectiveEntityIndex {
  return {
    get: (id) => base.get(id),
    has: (id) => base.has(id),
    get size() {
      return base.size;
    },
    [Symbol.iterator]: () => base[Symbol.iterator](),
    typeOf: (id) => base.get(id)?.type.toUpperCase(),
    effectiveType: (_id, recordType) => recordType.toUpperCase(),
    isOverlayCreated: () => false,
    isDeleted: () => false,
    refsOf: () => undefined,
    refGroupsOf: view
      ? (id, sourceGroups) => sourceBackedRefGroups(view, base, EMPTY_RETYPES, id, sourceGroups, schema)
      : undefined,
    hasSourceMutation: view ? (id) => hasQueuedSourceMutation(view, id) : undefined,
    effectiveAttributeRef: view
      ? (id, attrName, sourceRef, matchWriterRetype) => effectiveSingleRef(view, id, base.get(id)?.type, attrName, sourceRef, undefined, schema, undefined, matchWriterRetype)
      : (_id, _attrName, sourceRef) => sourceRef,
    effectiveAttributeListRefs: view
      ? (id, attrName, sourceRefs, matchWriterRetype) => effectiveListRefs(view, id, base.get(id)?.type, attrName, sourceRefs, undefined, schema, undefined, matchWriterRetype)
      : (_id, _attrName, sourceRefs = []) => sourceRefs,
    byType,
    schema,
  };
}
