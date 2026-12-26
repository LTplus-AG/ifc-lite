/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The write phase of the property-set and quantity-set generation
 * (#2475 steps 2b/2c): writes the records the generation phase
 * (`step-property-set-generators.ts`) produces into `pass.entities`, then
 * points every affected type object's `HasPropertySets` at them.
 *
 * `step-property-sets.ts` was split into this file plus
 * `step-property-set-readers.ts` (the shared {@link PropertySetContext} and
 * per-entity STEP-text readers), `step-property-set-index.ts` (the
 * IfcRelDefinesByProperties reverse index), `step-property-set-generators.ts`
 * (the two record generators) and `step-property-set-collection.ts` (the
 * overlay-edit collection phase) — #3184. This file kept the original name
 * because it is the phase `export()` calls last and the one every doc
 * comment elsewhere in the package already cites as `step-property-sets.ts`.
 *
 * ## The state this function cannot read off the pass
 *
 * `allocateExpressId` is the exporter's own `nextExpressId++`, shared with
 * the georeferencing phase, so it is injected as a callback on
 * {@link PropertySetContext} rather than hoisted onto the pass.
 */

import { decodeRange } from './source-ref-bounds.js';
import {
  resolveTypeOwnedPsetIds,
  rewriteTypeOwnedPsetLine,
  typeOwnedPsetRewriteWarning,
} from './type-owned-psets.js';
import { recordSourceLineDelivery } from './delta-modification-ledger.js';
import { noteRoundedRecord } from './rounded-records.js';
import { warnAboutElements, warnAboutRecords } from './record-warnings.js';
import { applySourceLineMutationsReported } from './step-attribute-mutations.js';
import { nominateDeliveredInPlaceEdits } from './in-place-nomination.js';
import { type PropertySetContext, getPropertySetName } from './step-property-set-readers.js';
import { freshSetGlobalIds, keptSourceGlobalIds, type SourceSetIds } from './step-pset-copy-on-write.js';
import { generatePropertySetEntities, generateQuantitySetEntities } from './step-property-set-generators.js';
import type { ExportPass, SourceLineMutations, StepExportOptions } from './step-exporter.js';
import { createUnitWriter, keptQuantityUnits } from './step-unit-reference.js';
import { generateTypeQuantityCopy } from './step-type-owned-quantities.js';
import type { ModificationKind } from './delta-modification-ledger.js';
import { convertStepLine } from './schema-converter.js';
import type { ChangedValue } from './changed-integer-values.js';

/**
 * Write the generated property-set and quantity-set records into
 * `pass.entities`, and point every affected type object's `HasPropertySets` at
 * the property sets this export just generated.
 *
 * Property and quantity generation both precede the shared type-object rewrite:
 * HasPropertySets must name the replacement IDs from both generators (#7355).
 * The caller flushes rewrittenEntityLines only after this function returns.
 */
/**
 * The one emit path for every record this export APPENDS after the source
 * pass: generated property and quantity sets, the type-object lines whose
 * `HasPropertySets` is repointed, and the georeferencing records (#7682,
 * EXPORT-STEP-3). Each is written in the SOURCE schema's layout, so when the
 * export converts it goes through `convertStepLine` exactly as a source
 * record does: renamed (`IFCDOORTYPE` to `IFCDOORSTYLE`), re-laid-out (a
 * quantity's `Formula` trimmed for IFC2X3, #7378), and through the IFC2X3
 * slot fill and its counters. It used to run for generated quantities only,
 * so the others reached an IFC2X3 file in IFC4 shape. The Rust writer's
 * `write_line` is the twin. A record the target cannot represent is a refusal
 * here, never an omission: other appended records name it.
 */
export function convertAppendedLines(pass: ExportPass, options: StepExportOptions, lines: readonly string[]): string[] {
  if (!pass.converting) return [...lines];
  return lines.map((line) => {
    const converted = convertStepLine(line, pass.sourceSchema, pass.schema, options.guidRandom,
      pass.slotFill, pass.withheldRefIds, pass.ifc4Slots, pass.enums);
    if (converted === null) throw new Error('Generated record is unsupported in the target schema');
    return converted;
  });
}

export function generatePropertyAndQuantitySetEntities(
  pass: ExportPass,
  options: StepExportOptions,
  exporter: PropertySetContext,
  mayNameOmittedRefs = false,
  isOmittedFromOutput?: (id: number) => boolean,
): void {
  const units = createUnitWriter(exporter, pass);
  const ctx: PropertySetContext = { ...exporter, units, targetSchema: pass.schema };
  // The units a set names are written ahead of it.
  const append = (generated: { lines: readonly string[]; count: number; changedValues: readonly ChangedValue[] }) => {
    const unitRecords = units.takeLines();
    pass.entities.push(...convertAppendedLines(pass, options, [...unitRecords, ...generated.lines]));
    pass.newEntityCount += unitRecords.length + generated.count;
    pass.warnings.push(...generated.changedValues.map(({ message }) => message));
    pass.changedValues.push(...generated.changedValues);
  };
  // Generate new property entities for mutations (these REPLACE the skipped ones)
  const generatedTypeOwnedPsetIds = new Map<number, Map<string, number[]>>();
  const chronologicalReplacements = new Map<number, Map<number, number | null>>();
  const addedChronological = new Map<number, number[]>();
  // A copied record needs a readable, schema-eligible source, but only a
  // direct reference needs the original id to be emitted as well (#5794).
  const canReferenceSourceMember = (id: number, copying = false): boolean =>
    pass.willBeEmitted(id) && !pass.withheldRefIds.has(id) && (copying || !pass.skipPropertySetIds.has(id));
  // Source sets and relations whose GlobalId a copy has already kept (#12616).
  const claimedGlobalIds = new Set<number>();
  const freshGlobalId = freshSetGlobalIds(pass, ctx, options);
  // An element this session created, such as a copied wall, is a new object: its sets get new GlobalIds (#9296).
  const keptGlobalIds = (host: number, replaces: SourceSetIds) =>
    options.freshEditedSetGlobalIds || pass.isOverlayCreated(host) ? undefined : keptSourceGlobalIds(pass, ctx, replaces, claimedGlobalIds);
  // Rust emits ordinary sets first. Use the same stable partition before allocating ids.
  const ordered = [...pass.newPropertySets].sort((a, b) => Number(!!a.chronological) - Number(!!b.chronological));
  for (const { entityId, psets, sourceMembers, sourceEnums, sourceUnits, replaces, sourceText, chronological } of ordered) {
    // Nothing may be emitted FOR an entity that gets no defining line —
    // see `willBeEmitted` (#1978, #2030, #2012).
    if (!pass.willBeEmitted(entityId)) continue;
    const newEntities = generatePropertySetEntities(
      ctx,
      entityId,
      psets,
      pass.willBeEmitted,
      pass.effective,
      chronological ? new Set(chronological.direct ? psets.map(set => set.name) : []) : pass.typeOwnedPsetNamesByEntity.get(entityId),
      freshGlobalId,
      sourceMembers,
      canReferenceSourceMember,
      sourceUnits,
      keptGlobalIds(entityId, replaces),
      sourceText,
      sourceEnums,
      pass.countSchema,
    );
    append(newEntities);
    for (const { id, type, rounded, refused } of newEntities.memberCopies) {
      noteRoundedRecord(pass, id, type, rounded);
      // A shared property is copied more than once, and its own record may have said it already.
      pass.warnings.push(...refused.filter((message) => !pass.warnings.includes(message)));
    }
    // Replacement content for this host actually landed, so a delta really
    // does carry its PROPERTY-SET modification — and only that one (#2462).
    if (newEntities.lines.length > 0) pass.modifications.recordEmitted(entityId, 'property-set');
    if (chronological?.direct) {
      const id = newEntities.generatedTypeOwnedPsetIds.get(psets[0].name)?.[0];
      if (chronological.sourceId !== undefined) {
        let map = chronologicalReplacements.get(entityId);
        if (!map) chronologicalReplacements.set(entityId, map = new Map());
        map.set(chronological.sourceId, id ?? null);
      } else if (id !== undefined) {
        let ids = addedChronological.get(entityId);
        if (!ids) addedChronological.set(entityId, ids = []);
        ids.push(id);
      }
    } else if (!chronological) {
      generatedTypeOwnedPsetIds.set(entityId, newEntities.generatedTypeOwnedPsetIds);
    }
  }

  // Type quantity generation precedes the shared HasPropertySets rewrite (#7355).
  for (const collected of pass.newQuantitySets) {
    const { entityId, qsets, sourceSets, replaces, sourceText, members } = collected;
    if (!pass.willBeEmitted(entityId)) continue;
    const typeOwned = pass.typeOwnedQuantityIdsByEntity.has(entityId);
    const keptGlobalId = keptGlobalIds(entityId, replaces), keptUnits = keptQuantityUnits(ctx, pass, collected);
    qsets.forEach((qset, index) => {
      const source = sourceSets?.[index];
      const generated = source
        ? generateTypeQuantityCopy(pass, freshGlobalId, ctx, entityId, qset, source)
        : generateQuantitySetEntities(ctx, entityId, [qset], pass.willBeEmitted, pass.effective, freshGlobalId, typeOwned, sourceText, keptGlobalId,
          keptUnits(qset), pass.countSchema, members, canReferenceSourceMember);
      // Generated quantity records are written in the source schema's layout.
      // One conversion site serves occurrence, new Type and copied Type sets (#7378).
      append(generated);
      if (collected.anchorRelId !== undefined && !typeOwned && generated.lines.length > 0 && pass.entities.length > 0) {
        pass.anchoredQuantityRels.pending.push({ anchorRelId: collected.anchorRelId, index: pass.entities.length - 1, before: collected.anchorBefore === true });
      }
      if (generated.lines.length > 0) pass.modifications.recordEmitted(entityId, 'quantity-set');
      if (typeOwned) {
        const id = 'setId' in generated ? generated.setId : generated.generatedSetIds[0];
        if (id !== undefined) {
          if (source) pass.typeOwnedQuantityIdsByEntity.get(entityId)?.set(source.setId, id);
          else pass.addedTypeOwnedQuantityIds.get(entityId)?.push(id);
        }
      }
    });
  }

  for (const { message, recordIds } of units.warnings()) {
    warnAboutElements(pass, recordIds, message);
    pass.unitWarnings.push(message);
    console.warn(`[StepExporter] ${message}`);
  }

  // Point every affected type object's HasPropertySets at the psets this
  // export generated. One loop, because a type whose affected psets produced
  // no replacement content (a deletion) needs exactly the same resolution
  // with an empty replacement map.
  const typeOwners = new Set([...pass.typeOwnedPsetNamesByEntity.keys(), ...pass.typeOwnedQuantityIdsByEntity.keys()]);
  for (const entityId of typeOwners) {
    const typeOwnedPsetNames = pass.typeOwnedPsetNamesByEntity.get(entityId) ?? new Set<string>();
    const modificationKinds: ModificationKind[] = [];
    if (pass.typeOwnedPsetNamesByEntity.has(entityId)) modificationKinds.push('property-set');
    if (pass.typeOwnedQuantityIdsByEntity.has(entityId)) modificationKinds.push('quantity-set');
    // `entityId` here is a TYPE object rather than an element; `willBeEmitted`
    // resolves either the same way (#2030).
    if (!pass.willBeEmitted(entityId)) continue;
    const propertyResolved = resolveTypeOwnedPsetIds(
      pass.typeOwnedPsetIdsByEntity.get(entityId) ?? [],
      typeOwnedPsetNames,
      generatedTypeOwnedPsetIds.get(entityId) ?? new Map(),
      (psetId) => pass.retainedSourceTypePsets.get(entityId)?.has(psetId) ? null : getPropertySetName(ctx, psetId),
    );
    const quantityReplacements = pass.typeOwnedQuantityIdsByEntity.get(entityId);
    const exact = chronologicalReplacements.get(entityId);
    const resolved = propertyResolved.flatMap(id => {
      if (exact?.has(id)) {
        const replacement = exact.get(id);
        return replacement == null ? [] : [replacement];
      }
      if (!quantityReplacements?.has(id)) return [id];
      const replacement = quantityReplacements.get(id);
      return replacement === null || replacement === undefined ? [] : [replacement];
    });
    resolved.push(...(addedChronological.get(entityId) ?? []), ...(pass.addedTypeOwnedQuantityIds.get(entityId) ?? []));
    // Drop source pset ids omitted from output (subset exclusion, visibility, deletion)
    // while keeping newly generated replacement ids (absent from `pass.effective`).
    const emittedResolved = mayNameOmittedRefs && isOmittedFromOutput
      ? resolved.filter((id) => !isOmittedFromOutput(id))
      : resolved;
    if (pass.effective.isOverlayCreated(entityId)) {
      // No source line to rewrite: the new-entities pass writes this record
      // from its authored payload, so the list rides in as a slot override.
      pass.overlayTypeOwnedPsets.set(
        entityId,
        emittedResolved.length > 0 ? emittedResolved.map((id) => `#${id}`) : null,
      );
      continue;
    }
    // This line REPLACES the one the source-iteration pass would have
    // written — `rewrittenEntityIds` makes that pass skip the entity — so it
    // has to carry the entity's other edits too, and it has to apply them
    // the way that pass does. It used to replace slot 5 and nothing else,
    // which dropped the rename in `setAttribute(id,'Name',…)` +
    // `addPropertySet(id,…)`, and then, once renames were special-cased
    // here, still dropped retypes and positional edits — same line, same
    // silence. So run the ONE pipeline both passes share and replace
    // `HasPropertySets` on its output. Order matters: see
    // {@link applySourceLineMutations}.
    const record = pass.effective.get(entityId);
    let sourceLine: string | null = null;
    let mutated: SourceLineMutations | null = null;
    // One narrowed block for both calls: `record` is in scope for the decode
    // AND for the record type below, with no non-null assertion to keep true
    // by hand. `byteOffset >= 0` is the same "are there real source bytes"
    // test the source-iteration pass makes — an overlay-authored record
    // carries `-1` there, and decoding from it would read another entity's
    // bytes rather than fall through to the no-source-bytes branch.
    // `isReadableSourceRef` folds in the `byteOffset >= 0 && byteLength > 0`
    // test this used to make by hand, and adds the bound the invariant used
    // to supply (#2491).
    if (record && pass.isReadableSourceRef(record)) {
      sourceLine = decodeRange(
        ctx.dataStore.source,
        record.byteOffset,
        record.byteOffset + record.byteLength,
      );
      // The RECORD's class is the from-type: the bytes are still the source
      // class, whatever `typeOf` now says the entity effectively is.
      //
      // The reporting travels with the call (`applySourceLineMutationsReported`)
      // because this rewrite REPLACES the source-iteration pass's line for these
      // ids (`rewrittenEntityIds`) — a refusal reported only there would be
      // silent for exactly the entities this branch owns, and a pass that
      // remembered one of the two warnings would be silent about the other.
      const refused: string[] = [];
      mutated = applySourceLineMutationsReported(
        ctx.applySourceLineMutations,
        refused,
        entityId,
        sourceLine,
        record.type,
        pass.modifiedAttributes.get(entityId),
        pass.sourceSchema,
        pass.overlayActive,
        undefined,
        pass.countSchema,
      );
      warnAboutRecords(pass, [entityId], ...refused);
    }
    if (mutated === null) {
      // `willBeEmitted` already required real source bytes for a non-overlay
      // record, so this is only reachable with no source buffer at all —
      // in which case the source-iteration pass never ran either and there is
      // nothing to lose. Say it anyway; the pset edit is still going nowhere.
      warnAboutRecords(pass, [entityId], typeOwnedPsetRewriteWarning(entityId, 'no-source-bytes'));
      // The line above IS the report, so the ledger must not add a second,
      // vaguer one blaming the delta format for a drop the format did not
      // cause.
      for (const kind of modificationKinds) pass.modifications.acknowledgeUndelivered(entityId, kind);
      continue;
    }
    const preNarrow = rewriteTypeOwnedPsetLine(mutated.text, resolved);
    const { line, repointed } = emittedResolved.length === resolved.length
      ? preNarrow
      : rewriteTypeOwnedPsetLine(mutated.text, emittedResolved);
    if (repointed) {
      // A repoint that resolves to the list the line ALREADY names changes
      // nothing, and it is reachable: deleting a pset name the type object
      // does not own leaves every original id in place (it is "affected" but
      // matches none of them) and generates no replacement, so slot 5 comes
      // back byte-identical. Compare BEFORE omitted-ref narrowing so dropping
      // an excluded/deleted sibling pset does not falsely claim a delivered
      // property-set edit or emit an unchanged entity in a delta. A FULL
      // export still emits the narrowed `line`: `rewrittenEntityIds` made the
      // source-iteration pass skip this entity (#2469).
      const changed = preNarrow.line !== sourceLine;
      if (options.deltaOnly !== true || changed) {
        pass.rewrittenEntityLines.set(entityId, line);
        noteRoundedRecord(pass, entityId, mutated.type, mutated.rounded);
      }
      // A rewritten source line IS in the delta — the one in-place change a
      // delta does carry today (#2462). The repoint itself delivers the
      // property-set edit that put this host in the loop; the rest of the
      // line delivers whichever in-place edits the pipeline applied to it.
      if (changed) {
        for (const kind of modificationKinds) pass.modifications.recordEmitted(entityId, kind);
        recordSourceLineDelivery(pass.modifications, entityId, mutated);
        // `rewrittenEntityIds` made the source-iteration pass skip this
        // host, so this line is the ONLY place a full export can see its
        // named-attribute edits land — per site, not per feature (#2483).
        nominateDeliveredInPlaceEdits(pass.modifications, entityId, mutated, pass.inPlaceNominees);
      }
      continue;
    }
    // A malformed source line — too few arguments to have a slot 5, or not
    // parseable as a STEP record at all. The entity must still come out:
    // `rewrittenEntityIds` made the source-iteration pass skip it, so
    // dropping the line here deletes the whole record from the file (#2469).
    warnAboutRecords(pass, [entityId], typeOwnedPsetRewriteWarning(entityId, 'unparseable-line'));
    // Same as the `no-source-bytes` branch: the property-set edit is
    // genuinely undelivered — the repoint is what would have delivered it and
    // it did not happen — but this warning already says so, precisely, so the
    // ledger stays quiet about that pair rather than duplicating it. (When
    // the affected psets produced replacement content, the property-set pass
    // above has already recorded the emission, and an emission outranks an
    // acknowledgement.)
    for (const kind of modificationKinds) pass.modifications.acknowledgeUndelivered(entityId, kind);
    // `line` is byte-for-byte what the source-iteration pass would have
    // written, so emit it wherever that pass would have run. Under
    // `deltaOnly` it does not run, and a line the mutation pipeline left
    // identical to its source is not a change — it has no place in a delta.
    const changed = line !== sourceLine;
    if (options.deltaOnly !== true || changed) {
      pass.rewrittenEntityLines.set(entityId, line);
      noteRoundedRecord(pass, entityId, mutated.type, mutated.rounded);
    }
    // The ledger stays honest about WHICH modification landed: the
    // property-set edit that nominated this host is the thing that just
    // failed, so only the entity's OTHER edits are in this line. Under the
    // per-kind keying that comes out as `attribute/retype/positional:
    // delivered, property-set: undelivered` — the host still counts once,
    // because a real change of its did land.
    if (changed) {
      recordSourceLineDelivery(pass.modifications, entityId, mutated);
      // Same site rule as the repoint branch above: the failed repoint is
      // what did not land, and the line still carries the host's OTHER edits.
      nominateDeliveredInPlaceEdits(pass.modifications, entityId, mutated, pass.inPlaceNominees);
    }
  }


}
