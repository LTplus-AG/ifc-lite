/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The overlay-created-entities phase of `StepExporter.export()` (#2475 step
 * 2e): the pass that writes one line per entity the OVERLAY created
 * (`store.addEntity` / `mutationView.createEntity`), as opposed to
 * `step-source-iteration.ts`, which writes lines for records the SOURCE file
 * already holds.
 *
 * It runs last among the four output passes — after georeferencing
 * (`step-georeferencing.ts`), property/quantity-set generation
 * (`step-property-sets.ts`) and source iteration — and reads what two of them
 * wrote: `pass.modifiedAttributes` (attribute-collection phase, applied here
 * as an overlay-created entity's post-create edits) and
 * `pass.overlayTypeOwnedPsets` (`step-property-sets.ts`, a created TYPE
 * object's generated pset ids, arriving as one more positional override).
 * Nothing downstream of this phase reads anything it writes except the
 * settle/assemble tail, so it moves cleanly.
 *
 * What is injected rather than read off the pass, and why: `isGeometryEntity`
 * is shared with the setup closure and with `step-source-iteration.ts`.
 * `relationshipWithheldWarning` is the same pure string formatter
 * `step-source-iteration.ts` already injects, not duplicated here.
 * `applyOverlayEntityOverrides` is injected as `OverlayEntitiesContext`'s
 * field even though, since #2475's "remaining private helpers" step, it is
 * an ordinary export of `step-overlay-attribute-overrides.ts` this file could
 * import directly — kept as an injected field for symmetry with the other two and
 * because `StepExporter.overlayEntitiesContext()` is still the one
 * construction site for this context, exactly as before that step.
 *
 * `mutationView` is passed through as-is (not narrowed to an interface of the
 * three optional methods this phase calls) because the original code guards
 * every one of them with its own `typeof x === 'function'` check rather than
 * assuming the shape — a real-store `MutablePropertyView` versus a bare mock
 * used by some tests. Narrowing the type here would not remove those checks
 * without also changing what a test double is allowed to omit.
 */

import { createdRowsSnapshot } from './effective-index-created-rows.js';
import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { IfcAttributeValue, IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { filterRelationshipLineDetailed } from './reference-line-filter.js';
import { isRoutineWithheld } from './step-export-warnings.js';
import { warningDetail } from './export-warning-details.js';
import { convertStepLineFlattening } from './schema-style-flatten.js';
import { STYLE_RESCUE_TYPES } from './style-closure.js';
import { getNonRelRefListTypes } from './nonrel-ref-list-types.js';
import { narrowNonRelPositionalRefLists } from './nonrel-positional-ref-narrowing.js';
import { settleCreatedRecords } from './step-withheld-cascade.js';
import { styleEntityWithheldWarning, type relationshipWithheldWarning } from './step-export-types.js';
import { namedAfterRetype, positionalsAfterRetype, retypeArgTokens } from './retype.js';
import { HAS_PROPERTY_SETS_SLOT, isTypeClass, narrowTypeOwnedPsetLine } from './type-owned-psets.js';
import { narrowSplitRelation, splitRelationLines } from './step-relation-splits.js';
import { serializeEntityArgs, serializeAttributeSlot } from './attribute-real-slots.js';
import type { OnRejected } from './step-attribute-serializers.js';
import { recordsNamedBy, warnAboutRecords } from './record-warnings.js';
import { noteRoundedRecord, noteSlot, refuseUnwritable, retypeRoundedSlots, type RoundedSlots } from './rounded-records.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';

/**
 * The exporter state this phase cannot read off the {@link ExportPass}.
 */
export interface OverlayEntitiesContext {
  readonly mutationView: MutablePropertyView | null;
  readonly source?: IfcDataStore['source'];
  /** Whether the SOURCE file has a record with this id (#7682). */
  readonly isSourceRecord: (id: number) => boolean;
  /** `step-overlay-attribute-overrides.ts`'s `applyOverlayEntityOverrides`: resolves
   *  named/positional overrides against the overlay-created entity's
   *  EFFECTIVE class. */
  readonly applyOverlayEntityOverrides: (
    argsText: string,
    entityType: string,
    attributeOverrides: Map<string, string> | null,
    positionalOverrides: Map<number, IfcAttributeValue> | null,
    schemaVersion: ExportPass['sourceSchema'],
    onRejected?: OnRejected,
    rounded?: RoundedSlots,
    countSchema?: ExportPass['countSchema'],
    source?: { view: MutablePropertyView | null; id: number },
  ) => string;
  /** `isGeometryEntity` (`step-geometry-types.ts`), also read by the setup closure and by
   *  `step-source-iteration.ts`. */
  readonly isGeometryEntity: (type: string) => boolean;
  /** The `relationshipWithheldWarning` message builder (`step-exporter.ts`):
   *  a pure string formatter with no pass dependency, injected here as it is
   *  into `step-source-iteration.ts`. */
  readonly relationshipWithheldWarning: typeof relationshipWithheldWarning;
  /** `StepExporter.propertySetContext`'s allocator, for the relations a split adds (#14583). */
  readonly allocateExpressId: () => number;
}

/**
 * Add overlay-created entities (store.addEntity / mutationView.createEntity).
 * Apply the same filters as the source-iteration pass so newly-created
 * beams/slabs don't smuggle their geometry helpers (IfcCartesianPoint,
 * IfcExtrudedAreaSolid, etc.) past `includeGeometry:false` /
 * `exportPropertiesOnly()` modes.
 */
export function* writeOverlayCreatedEntities(
  pass: ExportPass,
  options: StepExportOptions,
  excludeGeometry: boolean,
  applyMutations: boolean,
  mayNameOmittedRefs: boolean,
  isOmittedFromOutput: (id: number) => boolean,
  ctx: OverlayEntitiesContext,
): Generator<void, void> {
  let processed = 0;
  if (
    !ctx.mutationView
    || !applyMutations
    || typeof ctx.mutationView.getNewEntities !== 'function'
  ) {
    return;
  }
  refuseCreatedIdsReusingSourceIds(ctx.mutationView, ctx.isSourceRecord);
  const getTypeMut = typeof ctx.mutationView.getEntityTypeMutation === 'function'
    ? ctx.mutationView.getEntityTypeMutation.bind(ctx.mutationView)
    : null;
  const toConvert: string[] = [];
  for (const entity of createdRowsSnapshot(pass.effective, ctx.mutationView)) {
    if ((++processed & 127) === 0) yield;
    if (pass.skipRelationshipIds.has(entity.expressId) || pass.skipPropertySetIds.has(entity.expressId)) continue;
    // A retyped overlay entity keeps its AUTHORED type on `entity.type`
    // (the overlay typeMutation is the source of truth for the effective
    // class). Resolve the effective class, then re-lay-out the authored
    // attributes from the authored layout up to it.
    // The authored class becomes the record's keyword verbatim, so it is held
    // to the name `setEntityType` accepts: anything else (`IfcWall($);\n#1=…`)
    // would write records the caller never created (#7682, EXPORT-STEP-26).
    if (!/^[Ii][Ff][Cc][A-Za-z][A-Za-z0-9_]*$/.test(entity.type)) {
      throw new Error(`created entity #${entity.expressId}: "${entity.type}" is not a recognizable IFC entity name`);
    }
    const typeMut = getTypeMut ? getTypeMut(entity.expressId) : null;
    const effectiveType = typeMut?.newType ?? entity.type;
    // STEP requires UPPERCASE entity type tokens; the upper-case happens
    // here at the file-format boundary.
    const upperType = effectiveType.toUpperCase();
    if (excludeGeometry && ctx.isGeometryEntity(upperType)) {
      continue;
    }
    if (pass.allowedEntityIds !== null && !pass.allowedEntityIds.has(entity.expressId)) {
      continue;
    }
    // Re-lay-out by name against the effective class (identity for
    // compatible layouts). Runs whenever a retype intent exists — even a
    // same-class retype, which carries a PredefinedType override
    // (e.g. setEntityType(id, 'IfcColumn', 'PILASTER')).
    let argsText: string;
    let rounded: RoundedSlots = new Map();
    const reportRejected: OnRejected = (attr, reason) =>
      warnAboutRecords(pass, [entity.expressId], warningDetail('attributeEditRefused', { id: entity.expressId, attribute: attr, reason }));
    if (typeMut) {
      // Serialize against the AUTHORED layout (`entity.type`); retypeArgTokens
      // then re-lays the tokens out by name up to the effective class.
      const srcTokens = entity.attributes.map(
        (value, i) => noteSlot(rounded, i, (note) => serializeAttributeSlot(entity.type, i, value, pass.sourceSchema, note, pass.countSchema, reportRejected)),
      );
      const { tokens } = retypeArgTokens(
        srcTokens,
        entity.type,
        effectiveType,
        typeMut.predefinedType ?? null,
        pass.sourceSchema,
        reportRejected,
      );
      argsText = tokens.join(',');
      rounded = retypeRoundedSlots(rounded, entity.type, effectiveType, pass.sourceSchema);
    } else {
      argsText = serializeEntityArgs(entity.type, entity.attributes, pass.sourceSchema, rounded, pass.countSchema, reportRejected);
    }
    // Edits made AFTER the create live in the overlay, never in the
    // authored payload (#2006). The source-iteration pass applies them to
    // source records via applyAttributeMutations / applyPositionalMutations;
    // an overlay-created entity has no source record, so without this it was
    // written from its creation payload alone and every later
    // `setAttribute` / `setPositionalAttribute` was silently dropped on
    // save — data loss with no error and no warning.
    //
    // Order mirrors the source pass: retype (above) -> named attributes ->
    // positional overrides, all resolved against the EFFECTIVE class.
    const named = pass.modifiedAttributes.get(entity.expressId);
    const attributeOverrides = named && typeMut ? namedAfterRetype(named, typeMut, pass.sourceSchema, reportRejected) : named ?? null;
    const ownPositional = typeof ctx.mutationView.getPositionalMutationsForEntity === 'function'
      ? ctx.mutationView.getPositionalMutationsForEntity(entity.expressId)
      : null;
    const queuedPositional = typeMut ? positionalsAfterRetype(ownPositional, typeMut.newType, pass.sourceSchema, reportRejected) : ownPositional;
    // A created TYPE object owns its psets through HasPropertySets, and the
    // ids of the psets this export generated are only known now — so they
    // arrive as one more slot override rather than through the overlay.
    // `has`, not `??`, for the same reason `overlaySlotValue` gives: the
    // stored value is deliberately null when the resolved list is empty.
    const positionalOverrides = pass.overlayTypeOwnedPsets.has(entity.expressId)
      ? new Map(queuedPositional).set(
          HAS_PROPERTY_SETS_SLOT,
          pass.overlayTypeOwnedPsets.get(entity.expressId) ?? null,
        )
      : queuedPositional;
    if (
      (attributeOverrides && attributeOverrides.size > 0)
      || (positionalOverrides && positionalOverrides.size > 0)
    ) {
      argsText = ctx.applyOverlayEntityOverrides(
        argsText,
        upperType,
        attributeOverrides,
        positionalOverrides,
        pass.sourceSchema,
        reportRejected,
        rounded,
        pass.countSchema,
        { view: ctx.mutationView, id: entity.expressId },
      );
    }
    refuseUnwritable(rounded);
    // Same copy-on-write narrowing as a source relation (#5794).
    const wholeLine = `#${entity.expressId}=${upperType}(${argsText});`;
    let line: string | null = narrowSplitRelation(pass, entity.expressId, wholeLine, true);
    if (line === null) { pass.withheldRecordIds.add(entity.expressId); continue; }
    // Same gap as the source-iteration pass, for an overlay-authored
    // relationship instead of a parsed one (#2398).
    //
    // `mayNameOmittedRefs` is provably TRUE wherever this line executes:
    // the block enclosing this pass requires `ctx.mutationView` and
    // `applyMutations`, which is `pass.overlayActive`, which is one of the
    // gate's own disjuncts. Spelled out anyway so both filter sites read the
    // same — the previous gate's failure was one site's condition drifting
    // from what the filter needed, and a pass reachable without an overlay
    // would otherwise silently need the gate re-derived here.
    if (mayNameOmittedRefs && upperType.startsWith('IFCREL')) {
      const filtered = filterRelationshipLineDetailed(line, isOmittedFromOutput);
      if (filtered.kind === 'withheld') {
        pass.withheldRecordIds.add(entity.expressId);
        pass.enums.boundaries.noteWithheldReferrer(entity.expressId);
        const routine = isRoutineWithheld(pass, ctx.source, upperType, 'rel', line, filtered, isOmittedFromOutput);
        warnAboutRecords(pass, recordsNamedBy(wholeLine, isOmittedFromOutput), ctx.relationshipWithheldWarning(entity.expressId, IFC_ENTITY_NAMES[upperType] ?? upperType, routine));
        continue;
      }
      line = filtered.line;
    } else if (mayNameOmittedRefs && STYLE_RESCUE_TYPES.has(upperType)) {
      // The same two branches the source pass runs (`step-source-iteration.ts`):
      // a created styled item, layer assignment or texture map naming an
      // omitted (e.g. deleted) entity is narrowed or withheld exactly as a
      // source one is, instead of shipping a dangling `#N` (#5941 review).
      const filtered = filterRelationshipLineDetailed(line, isOmittedFromOutput, pass.sourceSchema);
      if (filtered.kind === 'withheld') {
        pass.withheldRecordIds.add(entity.expressId);
        pass.enums.boundaries.noteWithheldReferrer(entity.expressId);
        const routine = isRoutineWithheld(pass, ctx.source, upperType, 'style', line, filtered, isOmittedFromOutput);
        warnAboutRecords(pass, recordsNamedBy(wholeLine, isOmittedFromOutput), styleEntityWithheldWarning(entity.expressId, IFC_ENTITY_NAMES[upperType] ?? upperType, routine));
        continue;
      }
      line = filtered.line;
    } else if (mayNameOmittedRefs && getNonRelRefListTypes().has(upperType)) {
      line = narrowNonRelPositionalRefLists(line, isOmittedFromOutput, upperType, pass.sourceSchema);
    } else if (mayNameOmittedRefs && isTypeClass(upperType)) {
      line = narrowTypeOwnedPsetLine(line, isOmittedFromOutput);
    }
    if (pass.filterRetypedAssignment && upperType === 'IFCRELDEFINESBYTYPE') {
      line = pass.filterRetypedAssignment(line, entity.expressId, pass);
      if (line === null) {
        pass.withheldRecordIds.add(entity.expressId);
        pass.omittedTypeAssignments.add(entity.expressId);
        continue;
      }
    }
    // Converted after the loop: a created style assignment may follow the styled item naming it.
    (pass.converting ? toConvert : pass.entities).push(line, ...splitRelationLines(pass, entity.expressId, wholeLine, ctx.allocateExpressId, isOmittedFromOutput));
    noteRoundedRecord(pass, entity.expressId, upperType, rounded);
    pass.newEntityCount++;
  }
  if (toConvert.length) yield* settleCreatedRecords(toConvert, pass);
  for (const line of toConvert) pass.styleFlatten?.noteLine(line);
  pass.styleFlatten?.settle();
  for (const line of toConvert) {
    if ((++processed & 127) === 0) yield;
    const converted = convertStepLineFlattening(pass.styleFlatten, line, pass.sourceSchema, pass.schema, options.guidRandom, pass.slotFill, pass.withheldRefIds, pass.ifc4Slots, pass.enums);
    if (converted !== null) pass.entities.push(converted);
  }
}

/**
 * A created entity never reuses a source id (`express-id-watermark.ts`
 * allocates past the file's highest one), so a session that created one under
 * a source id, even one it deleted again, replayed a log written against
 * another file. Writing either record would silently drop the other, and the
 * later delete of the created one would tombstone the source record (#7682,
 * EXPORT-STEP-26). A created-then-deleted entity is the tombstoned id the view
 * reports no change for (`hasChanges` forgets it, see `deleteEntity`). The
 * Rust writer refuses the same logs with the same message.
 */
function refuseCreatedIdsReusingSourceIds(view: MutablePropertyView, isSourceRecord: (id: number) => boolean): void {
  const created = Array.from(view.readNewEntityKinds?.() ?? view.readNewEntities?.() ?? view.getNewEntities(), entity => entity.expressId);
  const history = typeof view.getMutations === 'function' ? view.getMutations() : [];
  for (const mutation of history) {
    const id = mutation.entityId;
    if (mutation.type === 'DELETE_ENTITY' && view.isDeleted(id) && !view.hasChanges(id)) created.push(id);
  }
  const reused = created.find((id) => isSourceRecord(id));
  if (reused !== undefined) {
    throw new Error(`created entity #${reused} reuses source id #${reused}: the log was not written against this file`);
  }
}
