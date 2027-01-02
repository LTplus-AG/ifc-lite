/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC STEP file exporter
 *
 * Exports IFC data store to ISO 10303-21 STEP format.
 * Supports applying property and root attribute mutations before export.
 */

import { finishStepConversion } from './schema-converter-step-finish.js';
import { hasGeorefEdits } from './step-coordinate-options.js'; import { georefRefusal } from './export-warning-details.js';
import type { IfcDataStore, IfcSourceHeader } from '@ifc-lite/parser';
import { EntityExtractor, parseSourceHeader } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { fileSchemaIdentifier, type ResolvedStepTargetSchema, type StepTargetIdentifier } from '@ifc-lite/data';
import { normalizeStepExportOptions, notifyStepWarnings, resolveStepExportSchema } from './step-export-warnings.js';
import { needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import { getCompleteEntityIndex, scanMaxExpressId } from './entity-iteration.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { writeSourceEntityLines } from './step-source-iteration.js';
import { reportFinishedRecords } from './step-late-warnings.js';
import { writeOverlayCreatedEntities } from './step-overlay-entities.js';
import { cascadeWithheldRecords } from './step-withheld-cascade.js';
import { convertAppendedLines, generatePropertyAndQuantitySetEntities } from './step-property-sets.js';
import { placeAnchoredQuantityRelations } from './step-quantity-set-sources.js';
import {
  allocatedExpressId,
  resolveFallbackOwnerHistoryRef,
  type OwnerHistoryCache,
  type PropertySetContext,
} from './step-property-set-readers.js';
import { type GeorefContext } from './step-georeferencing.js';
import { collectModifications, type CollectionContext } from './step-collection.js';
import { normalizeCoordinateMetadata } from './step-map-unit-normalization.js';
import { normalizeMapGeometry } from './step-map-transform.js';
import { finishStepWork, runStepWork, snapshotStepOptions } from './step-work.js';
import { reportStepExportProgress } from './step-export-progress.js';
import { assembleExportResult } from './step-header.js';
import { applySourceLineMutations } from './step-attribute-mutations.js';
import { settledStepView, snapshotStepView } from './step-view-snapshot.js';
import { trySourceSave } from './step-source-save.js';
import { assertStepRecordsAvailable } from './step-tabular-refusal.js';

/**
 * The export vocabulary lives in `step-export-types.ts` (#2475). Re-exported
 * here, unchanged, so that the package entry point and the seven sibling
 * modules that import `ExportPass` / `SourceLineMutations` from this file
 * carry on doing exactly that -- the split moved declarations, not call sites.
 */
export type {
  StepExportOptions,
  StepExportProgress,
  StepExportResult,
  SourceLineMutations,
  ExportPass,
} from './step-export-types.js';
// Only the three this file's own body still names. `StepExportProgress` and
// `SourceLineMutations` are re-exported above but never referenced here, and
// importing them too raises TS6196 under --noUnusedLocals.
import type { StepExportOptions, StepExportResult, ExportPass } from './step-export-types.js';
import { buildExportPass } from './step-pass-builder.js';
import { evaluateOmissionPredicates } from './step-omission-predicates.js';
import { noteBoundariesLeftOut } from './schema-converter-space-boundary.js';
import { isGeometryEntity } from './step-geometry-types.js';
import { buildSourceIterationContext, buildOverlayEntitiesContext } from './step-export-contexts.js';

/** IFC STEP file exporter. */
export class StepExporter {
  private dataStore: IfcDataStore;
  private mutationView: MutablePropertyView | null;
  private nextExpressId = 1;
  /** `ExportPass.countSchema` of the export that is running. */
  private countSchema: IfcSchemaVersion | undefined;
  private entityExtractor: EntityExtractor | null;
  /**
   * The owner-history memos the property-set and quantity-set generators read.
   *
   * Owned here and handed to `step-property-set-readers.ts` BY REFERENCE rather than
   * stored on its context: the reset below is an `export()`-level statement,
   * and the comment there is where "per export, not per exporter" is argued.
   * Moving the storage into a per-export context would make that reset
   * implicit — the same invariant, in a place nothing says it (#2475 step 2b).
   */
  private ownerHistory: OwnerHistoryCache = { fallbackRef: undefined, byEntity: new Map() };
  /**
   * "Can this record's line actually be read out of this store's source?"
   * (`source-ref-bounds.ts`, #2491). Built once — `dataStore` is assigned in
   * the constructor and never reassigned — so the gates outside `export`'s
   * closure share one predicate instead of rebuilding it per call.
   */
  private isReadableSourceRef: ReturnType<typeof createSourceRefReader>;

  constructor(dataStore: IfcDataStore, mutationView?: MutablePropertyView) {
    this.dataStore = dataStore;
    this.isReadableSourceRef = createSourceRefReader(dataStore.source);
    this.mutationView = mutationView || null;
    this.entityExtractor = dataStore.source ? new EntityExtractor(dataStore.source) : null;
  }

  /**
   * Export to STEP format. Uses the file's own schema version when `schema` is omitted
   * (throwing naming `schema` if unknown or unwritable); delivers warnings once to
   * `onWarnings`, or logs one `console.warn` summary when `onWarnings` is omitted.
   * Sandbox scripts and remote backends cannot pass callbacks.
   */
  export(options?: Omit<StepExportOptions, 'schema'> & { schema?: StepTargetIdentifier }): StepExportResult;
  export(options: StepExportOptions): StepExportResult;
  export(options?: Omit<StepExportOptions, 'schema'> & { schema?: StepTargetIdentifier }): StepExportResult {
    const opts = normalizeStepExportOptions(options);
    const resolved = resolveStepExportSchema(this.dataStore, opts.schema);
    const onWarnings = opts.onWarnings;
    if (opts.normalizeMapGeometry) throw new Error('Map geometry normalization requires exportAsync().');
    const settled = this.mutationView && settledStepView(this.dataStore, this.mutationView, opts);
    const prepared = finishStepWork((settled === this.mutationView ? this : new StepExporter(this.dataStore, settled ?? undefined)).preparePass(opts as StepExportOptions, resolved.explicitTarget, resolved.schema));
    return notifyStepWarnings('result' in prepared ? prepared.result : finishStepWork(assembleExportResult(prepared.pass)), onWarnings);
  }

  private *preparePass(
    options: StepExportOptions,
    explicitTarget: ResolvedStepTargetSchema | undefined,
    resolvedSchema?: IfcSchemaVersion,
  ): Generator<void, { pass: ExportPass } | { result: StepExportResult }> {
    assertStepRecordsAvailable(this.dataStore);
    const sourceSchema = (this.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4';
    const schema: IfcSchemaVersion = explicitTarget?.family ?? resolvedSchema ?? sourceSchema;
    const sourceSave = trySourceSave(this.dataStore, this.mutationView, options, schema);
    if (sourceSave) return { result: sourceSave };
    const overlayNextId = this.mutationView?.peekNextExpressId?.() ?? 1;
    this.nextExpressId = Math.max((yield* scanMaxExpressId(getCompleteEntityIndex(this.dataStore))) + 1, overlayNextId);

    // Both owner-history caches are per-EXPORT, not per-exporter: they now
    // depend on `willBeEmitted`, which depends on this call's options. Reusing
    // one exporter for a `visibleOnly` export and then a full one would
    // otherwise answer the second from the first one's closure.
    this.ownerHistory.fallbackRef = undefined;
    this.ownerHistory.byEntity.clear();

    const converting = needsConversion(sourceSchema, schema);

    // Read ONCE, here, and consumed everywhere below instead of re-spelling
    // `options.applyMutations !== false` per site. `options` is the caller's
    // object and this export re-enters it dozens of times; an accessor that
    // answered differently on the second read would have let the effective
    // index be built WITH the overlay while a later guard — including the
    // relationship-filter precondition — decided there was none. Reading each
    // option that feeds that precondition exactly once makes the two agree by
    // construction rather than by every site happening to spell it the same
    // way (adversarial review of #2668's replacement gate).
    const applyMutations = options.applyMutations !== false;
    // Same, for the other option the precondition reads. `isGeometryExcluded`
    // below and both output passes' own geometry skips consume this one const,
    // so "the gate thinks geometry is included while the predicate thinks it is
    // excluded" is not a state this export can reach.
    const excludeGeometry = options.includeGeometry === false;

    if (schema === 'IFC2X3' && applyMutations && hasGeorefEdits(options.georefMutations)) {
      throw georefRefusal('georefIfc2x3');
    }

    // Round-trip header fidelity: prefer the verbatim source HEADER fields so
    // a re-export reproduces the original FILE_DESCRIPTION items + exact
    // FILE_SCHEMA token instead of a fresh ifc-lite header. The parser stores
    // `sourceHeader`; fall back to parsing the (always-present) source bytes so
    // cache-restored stores — which don't carry `sourceHeader` — still work.
    const sourceHeader: IfcSourceHeader | undefined =
      this.dataStore.sourceHeader
      ?? (this.dataStore.source.byteLength > 0
        ? parseSourceHeader(this.dataStore.source)
        : undefined);

    // Preserve the exact FILE_SCHEMA identifier (e.g. IFC4X3_ADD2) only when we
    // are NOT converting schemas; otherwise declare the target family's file
    // identifier (IFC4X3 is written as IFC4X3_ADD2, #5351).
    const schemaToken: string =
      !converting && sourceHeader?.schemaIdentifiers?.[0]
        ? sourceHeader.schemaIdentifiers[0]
        : (explicitTarget?.token ?? fileSchemaIdentifier(schema));

    // The one construction site for the state this export shares across its
    // seven phases, built in `step-pass-builder.ts` (#2475). `ExportPass` in
    // `step-export-types.ts` says what belongs on it and what deliberately
    // does not.
    //
    // What comes back is the object the phases below MUTATE -- notably
    // `collectModifications`, which fills in the `allowedEntityIds` /
    // `hiddenProductIds` that the pass's own predicates close over. Do not
    // copy it; `step-pass-builder.test.ts` is what stops that.
    const pass: ExportPass = buildExportPass({
      dataStore: this.dataStore,
      mutationView: this.mutationView,
      isGeometryEntity,
      options,
      schema,
      sourceSchema,
      converting,
      applyMutations,
      excludeGeometry,
      sourceHeader,
      schemaToken,
    });
    this.countSchema = pass.countSchema;

    // Visible-only closure, overlay mutation grouping, and georeferencing
    // edits — everything `pass` needs before the omission predicates below,
    // and before the output passes that consume them, can run (#2475, the
    // collection block).
    const notFullSourceExport = options.deltaOnly || converting || (schema !== 'IFC4' && schema !== 'IFC4X3');
    if (notFullSourceExport && (options.normalizeMapUnitsToMetres || options.normalizeVerticalDatumToEgm2008)) {
      throw new Error('Map-unit and vertical datum normalization require a full export to the source IFC4 or IFC4X3 schema.');
    }
    if (options.normalizeMapGeometry && (notFullSourceExport || excludeGeometry)) {
      throw new Error('Map geometry normalization requires a full geometry export to the source IFC4 or IFC4X3 schema.');
    }
    yield* collectModifications(pass, options, applyMutations, this.collectionContext());
    // Edited source style assignments reach the D57 flatten before any styled item is written (#7801).
    pass.styleFlatten?.noteEdited(this.dataStore, (id, text, type) => { const t = applySourceLineMutations(this.mutationView, id, text, type, pass.modifiedAttributes.get(id), pass.sourceSchema, pass.overlayActive).text; return t === text ? null : t; });
    noteBoundariesLeftOut(pass, this.dataStore); // #11457, before any record is converted

    // Which ids this export may still NAME, now that the collection phase has
    // decided which ids it is WRITING (#2475). Must stay here, between those
    // two -- see `step-omission-predicates.ts` for why the position is load
    // bearing rather than stylistic.
    const omission = yield* evaluateOmissionPredicates(
      pass,
      options,
      applyMutations,
      excludeGeometry,
      this.mutationView,
    );
    // A deltaOnly export with nothing to say is already finished.
    if (omission.kind === 'short-circuit') return { result: omission.result };
    const { isOmittedFromOutput, mayNameOmittedRefs } = omission; pass.styleFlatten?.retainGrids((id) => !isOmittedFromOutput(id));

    // The owner history an IFC2X3 downgrade reuses for `$` OwnerHistory slots
    // (#4686): the same surviving one the generated property sets fall back to.
    if (converting && schema === 'IFC2X3') {
      pass.slotFill.prefer(resolveFallbackOwnerHistoryRef(this.propertySetContext(), pass.willBeEmitted, pass.effective));
    }

    // Write every source-backed record this export keeps (#2475 step 2d),
    // preceded — inside that call — by the shared-atom retention that decides
    // which member atoms the skip sets may still drop.
    yield* writeSourceEntityLines(pass, options, mayNameOmittedRefs, isOmittedFromOutput, buildSourceIterationContext(this.dataStore, this.mutationView, () => this.propertySetContext()));

    // Generated property/quantity sets and the type-object `HasPropertySets`
    // rewrite that resolves against them, in that one order (#2475 steps 2b
    // and 2c). `pass.rewrittenEntityLines`, this call's output, is flushed
    // just below — after the quantity-set loop inside it, as it always was.
    const generatedSetsStart = pass.entities.length;
    yield* generatePropertyAndQuantitySetEntities(pass, options, this.propertySetContext(), mayNameOmittedRefs, isOmittedFromOutput);
    const generatedRanges = placeAnchoredQuantityRelations(pass, generatedSetsStart, pass.entities.length);

    // The rewritten type-object lines, then the new georeferencing entities
    // (IfcProjectedCRS, IfcMapConversion), through the one emit path every
    // appended record takes, so a converting export converts them (#7682).
    pass.entities.push(...convertAppendedLines(pass, options, [...pass.rewrittenEntityLines.values()]));
    const appendedStart = pass.entities.length;
    pass.entities.push(...convertAppendedLines(pass, options, pass.newGeorefLines));

    // Add overlay-created entities (store.addEntity / mutationView.createEntity),
    // applying the same filters as the source-iteration pass (#2475 step 2e).
    yield* writeOverlayCreatedEntities(
      pass,
      options,
      excludeGeometry,
      applyMutations,
      mayNameOmittedRefs,
      isOmittedFromOutput,
      buildOverlayEntitiesContext(this.dataStore, this.mutationView, this.propertySetContext().allocateExpressId),
    );

    // Complete map metadata adaptation before optional Rust planning and assembly.
    normalizeCoordinateMetadata(pass, options, () => allocatedExpressId(this.nextExpressId++));
    const countedRanges = yield* cascadeWithheldRecords(pass, [...generatedRanges, [appendedStart, pass.entities.length]]);
    this.nextExpressId = yield* finishStepConversion(pass, this.nextExpressId, countedRanges, options.keepQuantityNumbers, applyMutations ? this.mutationView?.getTypeMutations?.() : undefined);
    reportFinishedRecords(pass);
    return { pass };
  }

  /**
   * Async STEP export yielding between batches without exposing partially written edits.
   * Uses the file's own schema version when `schema` is omitted (throwing naming `schema`
   * if unknown or unwritable); calls `onWarnings` once when warnings occur. Sandbox
   * scripts and remote backends cannot pass callbacks.
   */
  exportAsync(options?: Omit<StepExportOptions, 'schema'> & { schema?: StepTargetIdentifier }): Promise<StepExportResult>;
  exportAsync(options: StepExportOptions): Promise<StepExportResult>;
  async exportAsync(options?: Omit<StepExportOptions, 'schema'> & { schema?: StepTargetIdentifier }): Promise<StepExportResult> {
    const opts = normalizeStepExportOptions(options);
    const resolved = resolveStepExportSchema(this.dataStore, opts.schema);
    const onWarnings = opts.onWarnings;
    const totalEntities = getCompleteEntityIndex(this.dataStore).size;
    await reportStepExportProgress(opts.onProgress, 'preparing', 0, totalEntities);
    await reportStepExportProgress(opts.onProgress, 'entities', 0.1, totalEntities);
    const result = await this.writeSnapshot(opts as StepExportOptions, resolved.explicitTarget, resolved.schema);
    await reportStepExportProgress(opts.onProgress, 'assembling', 0.95, totalEntities);
    return notifyStepWarnings(result, onWarnings);
  }

  /** Capture edits at invocation, before yielding. Use for a confirmed upload
   * that must exclude even edits made during the first progress turns. */
  async exportSnapshotAsync(options: Omit<StepExportOptions, 'onProgress'>): Promise<StepExportResult> {
    const opts = normalizeStepExportOptions(options);
    const resolved = resolveStepExportSchema(this.dataStore, opts.schema);
    const onWarnings = opts.onWarnings;
    return notifyStepWarnings(await this.writeSnapshot(opts as StepExportOptions, resolved.explicitTarget, resolved.schema), onWarnings);
  }

  private async writeSnapshot(
    options: StepExportOptions,
    target: ResolvedStepTargetSchema | undefined,
    resolvedSchema?: IfcSchemaVersion,
  ): Promise<StepExportResult> {
    const started = performance.now();
    const live = this.mutationView;
    const captured = snapshotStepOptions(options);
    const snapshot = live ? snapshotStepView(live) : undefined;
    const writer = new StepExporter({ ...this.dataStore }, (snapshot && settledStepView(this.dataStore, snapshot, captured)) ?? live ?? undefined);
    const work = writer.preparePass(captured, target, resolvedSchema);
    // Partial views without snapshot support must finish the live read synchronously.
    const prepared = live && !snapshot ? finishStepWork(work) : await runStepWork(work, started);
    if ('pass' in prepared && captured.normalizeMapGeometry) {
      await normalizeMapGeometry(prepared.pass, id => { writer.nextExpressId = Math.max(writer.nextExpressId, id + 1); });
    }
    return 'result' in prepared ? prepared.result : runStepWork(assembleExportResult(prepared.pass));
  }

  /**
   * Export only property/quantity changes (lightweight export)
   */
  exportPropertiesOnly(options: Omit<StepExportOptions, 'includeGeometry'>): StepExportResult {
    return this.export({
      ...options,
      includeGeometry: false,
      deltaOnly: true,
    });
  }

  /** Exporter state `step-georeferencing.ts` needs beyond `pass` (#2475 2a). */
  private georefContext(deltaOnly: boolean): GeorefContext {
    return {
      dataStore: this.dataStore,
      mutationView: this.mutationView,
      entityExtractor: this.entityExtractor,
      allocateExpressId: () => allocatedExpressId(this.nextExpressId++),
      deltaOnly, propertySets: this.propertySetContext(),
    };
  }

  /** Exporter state the property-set phase needs beyond `pass` (#2475 2b/2c). */
  private propertySetContext(): PropertySetContext {
    return {
      dataStore: this.dataStore,
      entityExtractor: this.entityExtractor,
      mutationView: this.mutationView,
      isReadableSourceRef: this.isReadableSourceRef,
      allocateExpressId: () => allocatedExpressId(this.nextExpressId++),
      ownerHistory: this.ownerHistory,
      countSchema: this.countSchema,
      applySourceLineMutations: (...args) => applySourceLineMutations(this.mutationView, ...args),
    };
  }

  /** Exporter state `step-collection.ts` needs beyond `pass` (#2475). */
  private collectionContext(): CollectionContext {
    return {
      dataStore: this.dataStore,
      mutationView: this.mutationView,
      propertySetContext: () => this.propertySetContext(),
      georefContext: (deltaOnly) => this.georefContext(deltaOnly),
    };
  }

}

/**
 * Quick export function for simple use cases.
 * Returns content as a string (may fail for very large files due to V8 string limit).
 * For large files, use StepExporter directly and work with the Uint8Array content.
 */
export function exportToStep(dataStore: IfcDataStore, options?: Partial<StepExportOptions>): string {
  const opts = normalizeStepExportOptions(options);
  const result = new StepExporter(dataStore).export({
    ...opts,
    // Default to the source schema when omitted; explicit invalid/blank values fail in StepExporter.
    schema: opts.schema !== undefined ? opts.schema : ((dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4'),
  });
  return new TextDecoder().decode(result.content);
}
