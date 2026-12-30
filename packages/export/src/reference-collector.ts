/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reference collector for IFC STEP export filtering.
 *
 * Walks #ID references transitively from a set of root entities to build
 * the complete closure of all entities that must be included for a valid
 * STEP file. Used for visible-only export and merged export.
 *
 * KEY DESIGN: In IFC STEP files, the reference graph is:
 *   - Products reference geometry (Product → Placement → CartesianPoint)
 *   - Relationships reference products (Rel → Product, NOT Product → Rel)
 *   - Properties are reached via relationships (Rel → PropertySet → Property)
 *
 * For visible-only export, we need:
 *   1. Infrastructure + spatial structure (always included)
 *   2. Visible product entities (checked against hidden/isolated)
 *   3. Relationship entities (always included as roots — they reference products)
 *   4. Forward closure from the above roots pulls in geometry, properties, etc.
 *   5. Hidden product IDs are BLOCKED during the closure walk so their
 *      exclusively-referenced geometry doesn't get pulled in.
 *   6. IfcStyledItem entities are collected in a reverse pass after the closure
 *      because they reference geometry but nothing references them back.
 *   7. Openings whose parent element is hidden are also excluded
 *      (via IfcRelVoidsElement propagation).
 */

import type { IfcSourceBytes } from '@ifc-lite/parser';
import { asSourceBytes } from '@ifc-lite/parser';
// Schema-derived type-set machinery (INFRASTRUCTURE_TYPES, PRODUCT_TYPES,
// collectDescendantNames) lives in `entity-type-sets.ts` — shared with
// `subset-roots.ts`, which derives IFC_ROOT_TYPES the same way. Byte-level
// scanning and relationship line filtering live in `reference-byte-scan.ts`
// and `reference-line-filter.ts`, visibility classification in
// `visible-entity-ids.ts`, and the style/layer reverse pass in
// `style-closure.ts`. All but the last are re-exported here so every
// existing `from './reference-collector.js'` import keeps working unchanged.
import { INFRASTRUCTURE_TYPES, PRODUCT_TYPES, collectDescendantNames } from './entity-type-sets.js';
import { extractRefsFromBytes, collectRefsInByteRange } from './reference-byte-scan.js';
import {
  BARE_REF_RE,
  filterHiddenRefsFromRelationshipLine,
  relationshipRefsSurviveExclusion,
  refGroupFromArg,
  extractRelationshipRefGroupsIndexed,
  relationshipRefGroupsFromSourceLine,
} from './reference-line-filter.js';
export {
  INFRASTRUCTURE_TYPES,
  PRODUCT_TYPES,
  collectDescendantNames,
  collectRefsInByteRange,
  BARE_REF_RE,
  filterHiddenRefsFromRelationshipLine,
  relationshipRefsSurviveExclusion,
  refGroupFromArg,
};
export { getVisibleEntityIds, hostedFeatureExcludedWarnings } from './visible-entity-ids.js';

// ---------------------------------------------------------------------------
// Core closure walk
// ---------------------------------------------------------------------------

type ReferenceEntityIndex = {
  get(id: number): { byteOffset: number; byteLength: number; type?: string } | undefined;
  has(id: number): boolean;
  refsOf?(id: number): readonly number[] | undefined;
  refGroupsOf?(id: number, sourceGroups?: ReadonlyArray<number | readonly number[] | undefined>): ReadonlyArray<number | readonly number[]> | undefined;
  effectiveType?(id: number, recordType: string): string;
  hasSourceMutation?(id: number): boolean;
};

/**
 * Collect all entity IDs transitively referenced from a set of root entities.
 *
 * Starting from `rootIds`, reads each entity's raw bytes from the source buffer
 * and extracts all `#ID` references via byte-level scanning (no string
 * allocation). Recursively follows references to build a complete closure
 * that guarantees referential integrity.
 *
 * @param rootIds - Seed entity IDs to start the walk from
 * @param source - The original STEP file source buffer
 * @param entityIndex - Map of expressId → byte position in source. An index
 *   that also answers `refsOf` (see `EffectiveEntityIndex`) contributes
 *   overlay-created records, whose references live in an authored attribute
 *   list rather than in the source buffer — without that hook the walk stops
 *   dead at a created entity and everything reachable only through it is
 *   silently dropped from the export (#2012).
 * @param excludeIds - Entity IDs to NEVER follow during the walk. Also gates
 *   whether an `IFCREL*` entity may act as a BRIDGE into what it references:
 *   when every id it names would be filtered out by
 *   {@link filterHiddenRefsFromRelationshipLine} (same predicate — the
 *   relationship's own line would be withheld entirely), the walk does not
 *   follow ANY of its references. Without this, a relationship whose sole
 *   subject is excluded still pulled its pset/material/type/classification
 *   target into the closure — those are never themselves in `excludeIds` (not
 *   products) — so the target shipped as an orphan line nothing in the output
 *   names (#2548).
 * @param isRefExcluded - The caller's own "is this id excluded from what a
 *   relationship names" predicate for the BRIDGE decision. When supplied, the
 *   bridge uses THIS predicate instead of inventing
 *   `excludeIds.has(id) || !entityIndex.has(id)` as a proxy for it. The proxy
 *   and a caller's real predicate can disagree on an id that never existed in
 *   the file at all (not hidden, not deleted — just absent, e.g. a
 *   pre-existing dangling ref in a truncated source): the proxy treats "not in
 *   the index" as excluded, blocking the bridge, while a caller whose
 *   predicate only excludes a hidden PRODUCT or a TOMBSTONED id does not, and
 *   still emits the relationship's line naming it. Left to disagree, that
 *   combination drops a VISIBLE sibling's pset from the closure while the
 *   unfiltered output line still names it — a dangling ref the emission pass
 *   did not intend to create. Callers with no caller-side predicate to share
 *   (`demesh-prune.ts`, `merged-exporter.ts`, whose own `IFCREL*` output-line
 *   filter already reduces to the same `!entityIndex.has` proxy) omit this and
 *   keep the previous behaviour.
 *
 *   NOT NECESSARILY THE CALLER'S OUTPUT PREDICATE. #2637's remedy was worded
 *   as "the same function call, not two expressions that happened to agree",
 *   and `StepExporter` did pass its single output predicate here. It no longer
 *   can: its output filter is now `isOmittedFromOutput`, built on
 *   `willBeEmitted`, whose first
 *   act is to consult the very `allowedEntityIds` set THIS call produces, so
 *   wiring it in is circular (measured: `ReferenceError: Cannot access
 *   'willBeEmitted' before initialization`; hoisting past the TDZ only trades
 *   the throw for a predicate whose answer changes as the set fills).
 *   `StepExporter` therefore passes the narrower
 *   `isRefExcludedDuringClosureWalk` — hidden product or tombstone — while its
 *   output filter also answers for the closure, an unreadable source ref and a
 *   geometry exclusion.
 *
 *   The two are ORDERED, not merely different: every id the walk predicate
 *   excludes, the output predicate excludes too. So a relationship the walk
 *   refuses to bridge is also one the output withholds, and the #2548 orphan
 *   this parameter exists to prevent cannot come back that way. The reverse
 *   gap is open and observable: for an id the walk admits and the output
 *   omits, the walk bridges through a relationship the output then withholds,
 *   leaving its target in the closure with nothing naming it. Pinned by
 *   `unreadable-ref-dangling.test.ts` ("walk and output predicates diverge"),
 *   and an open design question rather than a settled contract.
 *
 * Performance: O(total bytes of included entities). Each entity visited once.
 * Uses byte-level scanning — no TextDecoder, no regex, no string allocation —
 * except for a SOURCE-BACKED `IFCREL*` entity when `excludeIds` was passed at
 * all, which decodes and parses its line once, for BOTH the bridge decision
 * and the refs enqueued (the same parsed groups feed both — see
 * `sourceRelGroups` below), rather than once per purpose.
 */
export function collectReferencedEntityIds(
  rootIds: Set<number>, source: Uint8Array | IfcSourceBytes, entityIndex: ReferenceEntityIndex,
  excludeIds?: Set<number>, isRefExcluded?: (id: number) => boolean,
): Set<number> {
  return extendReferencedEntityIds(new Set(), rootIds, source, entityIndex, excludeIds, isRefExcluded);
}

/** Extend an already-closed `visited` set with the forward closure of `rootIds` without re-walking `visited`. */
export function extendReferencedEntityIds(
  visited: Set<number>, rootIds: Iterable<number>, source: Uint8Array | IfcSourceBytes,
  entityIndex: ReferenceEntityIndex, excludeIds?: Set<number>, isRefExcluded?: (id: number) => boolean,
): Set<number> {
  const queue: number[] = [];
  for (const id of rootIds) {
    if (entityIndex.has(id) && !visited.has(id)) { visited.add(id); queue.push(id); }
  }
  if (queue.length === 0) return visited;
  const src = asSourceBytes(source);

  // Reusable buffer for extracted refs (avoids per-entity allocation)
  const refs: number[] = [];

  // The bridge decision below needs "is this id excluded from what a
  // relationship names" — ideally the CALLER's own answer to that question
  // (`isRefExcluded`), since that is the exact predicate it will also use to
  // filter the relationship's OUTPUT line. When a caller has none to share,
  // fall back to `excludeIds.has(id) || !entityIndex.has(id)` — the same
  // proxy as before, which also correctly covers a TOMBSTONED id (a deleted
  // entity is absent from the effective index too, so `!entityIndex.has`
  // catches it), but additionally — and wrongly, for a caller whose own
  // predicate would not — treats an id that never existed in the file at all
  // as excluded. See the `isRefExcluded` param doc for why that divergence
  // matters (#2548 follow-up).
  const isBridgeTargetExcluded = excludeIds
    ? (isRefExcluded ?? ((id: number): boolean => excludeIds.has(id) || !entityIndex.has(id)))
    : null;

  while (queue.length > 0) {
    const entityId = queue.pop()!;
    const ref = entityIndex.get(entityId);
    if (!ref) continue;

    // Overlay-created records have no bytes to scan; their references come off
    // the authored attribute list instead.
    const authored = entityIndex.refsOf?.(entityId);
    refs.length = 0;

    // ONE decision, shared by both ref sources: an `IFCREL*` entity only
    // bridges into what it names when its own line would survive
    // `relationshipRefsSurviveExclusion` (the same list-vs-bare predicate
    // `filterHiddenRefsFromRelationshipLine` applies to a relationship's
    // OUTPUT line). If every id in a SET/LIST attribute is excluded, or any
    // single-valued attribute's id is excluded, that function would withhold
    // the line entirely — so the walk must not follow any of its refs either,
    // or a target unreachable by anything else in the file (a pset, material,
    // type, classification) still ends up in the closure (#2548).
    //
    // This runs identically for a source-backed record (groups parsed from
    // the decoded STEP line) and an overlay-created one (groups read off the
    // authored attribute list via `refGroupsOf`) — a single call site, not one
    // check per ref source, so the two paths cannot silently diverge again
    // the way the authored path originally missed this check entirely.
    // Gated on `excludeIds !== undefined` — its PRESENCE, not its size —
    // because a visibleOnly export with nothing explicitly hidden but a
    // deletion in effect passes an EMPTY `hiddenProductIds` Set; `size > 0`
    // would skip this and miss the deletion case. Callers with no filtering at
    // all (`demesh-prune.ts`) pass `excludeIds` as `undefined`, not an empty
    // Set, so they still take the fast path.
    //
    // Classified by the EFFECTIVE type (`entityIndex.effectiveType`) when the
    // index can answer it, not the authored/source `ref.type`: a retype can
    // move a record across the `IFCREL*` boundary in either direction, and
    // emission (`step-exporter.ts`'s `effectiveRelType` check ahead of its own
    // `filterHiddenRefsFromRelationshipLine` call) already classifies by the
    // effective class. A closure walk that classified by the stale authored
    // type could block-or-bridge on a class the file will not actually emit
    // for this id. Falls back to the authored `ref.type` when the index has no
    // `effectiveType` (a test double, or a caller with no overlay at all,
    // where authored and effective always agree).
    const bridgeType = (
      entityIndex.effectiveType && ref.type !== undefined
        ? entityIndex.effectiveType(entityId, ref.type)
        : ref.type
    );

    // Mutation-aware groups for a SOURCE-BACKED `IFCREL*` entity — computed
    // ONCE below and consumed by BOTH the bridge decision and the refs
    // actually enqueued further down, so the two cannot answer differently.
    // Round 4 fed this same mutation-aware answer only to the bridge
    // decision and left the enqueue step re-scanning the entity's ORIGINAL
    // bytes, so an override that survived the gate (the relationship keeps
    // bridging) was then invisible to what got walked: the emitted line
    // named the retargeted id, but the closure never queued it, shipping a
    // dangling ref (#2637 follow-up). Left undefined — and the walk falls
    // back to the raw byte scan, unchanged — whenever there is no bridge
    // decision to share it with (a non-relationship entity, or a caller with
    // no `excludeIds` at all, e.g. `demesh-prune.ts`).
    let sourceRelGroups: ReadonlyArray<number | readonly number[]> | undefined;

    if (
      isBridgeTargetExcluded !== null
      && bridgeType !== undefined && bridgeType.toUpperCase().startsWith('IFCREL')
    ) {
      const groups = authored
        ? (entityIndex.refGroupsOf?.(entityId)
            // No structured answer available (a test double or caller that
            // only implements `refsOf`) — fall back to treating every
            // authored ref as its own bare group. Strictly MORE conservative
            // than the real grouping (a list with a surviving member would
            // wrongly block bridging too), never less: it can only refuse to
            // bridge, never leak, when the finer answer is unavailable.
            ?? authored)
        // Source-backed: parse the RAW line into groups first (the only
        // thing there is to parse for an id with no authored payload), then
        // give the entity index a chance to splice in a queued positional or
        // named-attribute override — a mutation retargeting THIS relationship's
        // own reference (e.g. `RelatedObjects` moved off a hidden product onto
        // a visible one) changes what the file will actually say, and the raw
        // text alone cannot know that (#2637 follow-up: CodeRabbit found the
        // emitted line and this bridge check could disagree on exactly that
        // case). `refGroupsOf` returns undefined when nothing overrides
        // anything for this id, so the parsed-from-text answer stands. Stored
        // in `sourceRelGroups` (not just a local) so the enqueue step below
        // reuses this SAME answer instead of re-deriving it from the stale
        // original bytes.
        : (sourceRelGroups = relationshipRefGroupsFromSourceLine(
            entityIndex,
            entityId,
            src.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength),
          ));
      if (!relationshipRefsSurviveExclusion(groups, isBridgeTargetExcluded)) {
        continue;
      }
    }

    if (authored) {
      refs.push(...authored);
    } else if (sourceRelGroups) {
      // The exact groups the bridge decision above just used to let this
      // entity through — walk THOSE, not a fresh scan of the original bytes,
      // so a queued override that retargeted one of this relationship's own
      // references is reachable by the closure the same way it will be named
      // in the emitted line.
      for (const group of sourceRelGroups) {
        if (Array.isArray(group)) refs.push(...group);
        else refs.push(group as number);
      }
    } else if (entityIndex.hasSourceMutation?.(entityId)) {
      // Same gap as `sourceRelGroups` above, one level more general: this
      // entity did not take the `IFCREL*` bridge path above at all (an
      // ordinary product, or a caller with no `excludeIds` to bridge on), but
      // it DOES carry a queued positional/named-attribute mutation, and a
      // mutation can retarget a reference onto an id the original bytes never
      // named — invisible to a plain byte scan, but still what emission will
      // write (#2637 general follow-up: the round-5 fix only closed this for
      // `IFCREL*`; any other source-backed entity's retargeted reference
      // dangled the same way, discovered via a retype-out-of-`IFCREL*` fused
      // with a same-record retarget, but reproducing with no retype involved
      // at all). Gated on the cheap `hasSourceMutation` check so an entity
      // with nothing queued — the overwhelming majority — still takes the
      // plain byte scan below with no decode/parse cost.
      const decodedLine = src.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
      const generalGroups = relationshipRefGroupsFromSourceLine(entityIndex, entityId, decodedLine);
      for (const group of generalGroups) {
        if (Array.isArray(group)) refs.push(...group);
        else refs.push(group as number);
      }
      // Union with a raw byte scan. `extractRelationshipRefGroupsIndexed`
      // walks only ONE level of parenthesised nesting, so a DOUBLY-nested
      // list attribute — a real IFC shape, e.g.
      // `IfcBSplineSurfaceWithKnots.ControlPointsList: LIST OF LIST OF
      // IfcCartesianPoint` — has each inner `(#N,#N)` group fail the bare
      // `#(\d+)` match and gets discarded as "contains a non-ref item",
      // silently dropping every ref inside it from the enqueue step (and
      // therefore from the closure entirely) whenever this entity also has
      // an unrelated queued mutation (CodeRabbit finding on #2637). The
      // union can only ADD ids already missed by the positional parse — the
      // walk de-dupes via `visited`, so re-adding an id the parse already
      // found costs nothing beyond the duplicate push.
      //
      // BUT the scan reads the entity's ORIGINAL, pre-override bytes — it has
      // no notion that a queued positional/named-attribute mutation REPLACED
      // one parsed slot's value. Left unguarded, that resurrects the exact id
      // an override retargeted AWAY from (e.g. `anonymize-placement.ts`
      // repointing `IfcLocalPlacement.RelativePlacement` off the original,
      // real-coordinate axis onto a freshly cloned zeroed one): the old axis
      // id is absent from `generalGroups` (correctly superseded) but the raw
      // scan still finds `#<oldAxis>` sitting right there in the unmutated
      // bytes and pushes it straight back in, so the un-anonymized axis and
      // its `IfcCartesianPoint` survive in the export, orphaned but present
      // with the real coordinate in plaintext (blocker found in review: the
      // two predicates — "was this slot overridden" and "is this id still
      // referenced" — disagreed again, the same defect class as #2637).
      //
      // Fix: an id only belongs in `removedByOverride` when it was captured
      // at a slot `extractRelationshipRefGroupsIndexed` COULD parse (i.e. it
      // is present in `originalGroups`) and the effective, post-override
      // answer (`generalGroups`, already flattened into `refs` above) no
      // longer contains it. A doubly-nested-list ref was never parseable in
      // the first place — its slot yields `undefined` in `originalGroups` —
      // so it can never land in this set and the union still rescues it,
      // exactly as before. An id genuinely still referenced from some OTHER,
      // un-overridden slot of the same entity stays out of this set too
      // (set membership, not per-slot bookkeeping), so it is never wrongly
      // dropped.
      const originalGroups = extractRelationshipRefGroupsIndexed(decodedLine);
      const effectiveFlat = new Set(refs);
      const removedByOverride = new Set<number>();
      for (const group of originalGroups) {
        if (group === undefined) continue;
        for (const id of Array.isArray(group) ? group : [group]) {
          if (!effectiveFlat.has(id)) removedByOverride.add(id);
        }
      }
      const mutatedSpan = src.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
      const scanned: number[] = [];
      extractRefsFromBytes(mutatedSpan, 0, mutatedSpan.length, scanned);
      for (const id of scanned) {
        if (!removedByOverride.has(id)) refs.push(id);
      }
    } else {
      // Hand the byte scanner an already-narrowed record. `slice` is a
      // `subarray` on a contiguous source, so this is the same zero-copy read.
      const span = src.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
      extractRefsFromBytes(span, 0, span.length, refs);
    }

    for (let i = 0; i < refs.length; i++) {
      const referencedId = refs[i];
      if (!visited.has(referencedId) && entityIndex.has(referencedId)) {
        if (excludeIds && excludeIds.has(referencedId)) {
          continue;
        }
        visited.add(referencedId);
        queue.push(referencedId);
      }
    }
  }

  return visited;
}
