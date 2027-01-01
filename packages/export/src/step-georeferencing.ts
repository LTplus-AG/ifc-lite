/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The georeferencing phase of `StepExporter.export()` (#2475 step 2a): the
 * `IfcProjectedCRS` / `IfcMapConversion` edits and creations, plus the map-unit
 * and representation-context resolution they depend on.
 *
 * Unlike `step-file-assembly.ts` and `type-owned-psets.ts`, this phase is not a
 * pure function of its inputs: it allocates express ids from the exporter's own
 * counter and reads the store through the exporter's `EntityExtractor`. Those
 * three dependencies are injected as {@link GeorefContext} rather than hoisted
 * onto the pass — `nextExpressId` is incremented at six further, unrelated
 * sites in the exporter, so moving it would change what it computes, not merely
 * where it is named. The callback follows
 * `type-owned-psets.ts:resolveTypeOwnedPsetIds` and its `nameOf` callback.
 *
 * {@link applyGeoreferencingMutations} mutates the pass in place and returns
 * nothing, because two consumers read its output at a distance: the `deltaOnly`
 * empty-export early return checks `pass.newGeorefLines.length`, and the
 * assembly loop some 330 lines later is where those lines become bytes.
 */

import { laterGeoreferenceProject, type IfcDataStore, type EntityExtractor } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { linkConversionToCrs, refuseUnreachableCrsEdit, targetCrsOf } from './step-georef-target.js';
import { escapeStepString, textEdit, toStepReal } from './step-serialization.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { hasGeorefEdits } from './step-coordinate-options.js';
import { resolveMapUnitReference } from './step-map-unit.js';
import { contextProject, hasFileUnit, isUnitProjectDeleted, refuseUnreadableUnit, repairedSetProject } from './step-georef-set-units.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { georefRefusal, reportWarning, type WarningDetailSink } from './export-warning-details.js';

/**
 * Every concrete class carrying an IfcMapConversion's attributes, in the
 * UPPERCASE spelling `EffectiveEntityIndex.byType` is keyed by. Kept beside
 * `@ifc-lite/parser`'s `MAP_CONVERSION_TYPE_NAMES`, which is the same list in
 * the mixed-case spelling the read path uses — the reader and the writer must
 * agree on what counts as a map conversion, or the exporter duplicates a
 * record the reader can see.
 */
const MAP_CONVERSION_STEP_TYPES: readonly string[] = [
  'IFCMAPCONVERSION',
  'IFCMAPCONVERSIONSCALED',
];

/**
 * The exporter state this phase cannot read off the pass.
 *
 * `allocateExpressId` is `StepExporter`'s own `nextExpressId++`, injected so
 * that the ids this phase hands out stay in the same sequence as every other
 * allocation in the export.
 */
export interface GeorefLookupContext {
  readonly dataStore: IfcDataStore;
  readonly entityExtractor: EntityExtractor | null;
}

export interface GeorefContext extends GeorefLookupContext {
  readonly mutationView: MutablePropertyView | null;
  /** `() => this.nextExpressId++` on the exporter. */
  readonly allocateExpressId: () => number;
  /** `options.deltaOnly === true`: the only option this phase reads beyond
   *  `georefMutations` itself, and the one that decides whether an edit the
   *  delta cannot carry is nominated to the ledger. */
  readonly deltaOnly: boolean;
  /** To read a project's units as they are written (#14634). */
  readonly propertySets: PropertySetContext;
}

/**
 * Apply `options.georefMutations` to `pass`, in place.
 *
 * The caller owns the `options.applyMutations !== false && options.georefMutations`
 * gate; reaching here means georeferencing edits were both requested and enabled.
 */
export function applyGeoreferencingMutations(
  pass: ExportPass,
  georefMutations: NonNullable<StepExportOptions['georefMutations']>,
  ctx: GeorefContext,
): void {
  const gm = georefMutations;
  // `effective.byType`, not the raw index: a source IfcProjectedCRS the
  // session tombstoned is still in `dataStore.entityIndex`, so the modify
  // branch below would queue attribute edits against an id the
  // source-iteration pass then skips — the replacement georeferencing
  // vanishes from the file with no error. `effective.byType` drops
  // tombstones and adds overlay-created records, which the new-entities
  // pass applies `modifiedAttributes` to, so both branches agree on which
  // georeferencing entities exist (#2048).
  const existingCrsIds = pass.effective.byType.get('IFCPROJECTEDCRS');
  // `byType` is keyed by the RAW STEP type name, so the supertype key alone
  // does not see IFC4X3's concrete IfcMapConversionScaled. Missing it left a
  // file that HAS a map conversion looking like one that has none: the modify
  // branch below found nothing, and a create branch ran instead — emitting a
  // SECOND coordinate operation against the same source CRS while the file's
  // own scaled one stayed put, which is not a file any consumer can read
  // unambiguously. The six attributes edited below are IfcMapConversion's own
  // and are edited BY NAME, which the scaled subtype inherits unchanged, so
  // modifying it in place is well-defined (its extra FactorX/Y/Z sit after
  // them and are left alone).
  const existingMcIds = MAP_CONVERSION_STEP_TYPES.flatMap(
    (typeName) => pass.effective.byType.get(typeName) ?? [],
  );

  if (hasGeorefEdits(gm)) refuseUnreadableUnit(pass, ctx.propertySets, existingMcIds[0], Boolean(gm.sourceCrs?.length));
  // A CRS edit is about the CRS the conversion targets; else the file's first (no conversion), or its only one, which the conversion without a live target then takes.
  const targetCrsId = existingMcIds.length ? targetCrsOf(pass.effective, ctx, existingMcIds[0]) : undefined;
  const editedCrsId = targetCrsId !== undefined && existingCrsIds?.includes(targetCrsId) ? targetCrsId : existingCrsIds?.[0];
  if (gm.projectedCRS) refuseUnreachableCrsEdit(pass, ctx, existingMcIds[0], targetCrsId, existingCrsIds);

  // Modify existing IfcProjectedCRS
  if (gm.projectedCRS && editedCrsId !== undefined) {
    const entityId = editedCrsId;
    if (!pass.modifiedAttributes.has(entityId)) {
      pass.modifiedAttributes.set(entityId, new Map());
    }
    const attrMap = pass.modifiedAttributes.get(entityId)!;
    const crs = gm.projectedCRS;
    let changed = false;
    if (crs.name !== undefined) { attrMap.set('Name', textEdit(crs.name)); changed = true; }
    if (crs.description !== undefined) { attrMap.set('Description', textEdit(crs.description)); changed = true; }
    if (crs.geodeticDatum !== undefined) { attrMap.set('GeodeticDatum', textEdit(crs.geodeticDatum)); changed = true; }
    if (crs.verticalDatum !== undefined) { attrMap.set('VerticalDatum', textEdit(crs.verticalDatum)); changed = true; }
    if (crs.mapProjection !== undefined) { attrMap.set('MapProjection', textEdit(crs.mapProjection)); changed = true; }
    if (crs.mapZone !== undefined) { attrMap.set('MapZone', textEdit(crs.mapZone)); changed = true; }
    if (crs.mapUnit !== undefined) {
      const mapUnitRef = resolveMapUnitReference(String(crs.mapUnit), pass.newGeorefLines, ctx);
      // A refused unit clears MapUnit rather than leaving the file's own in
      // place: the caller asked for a DIFFERENT unit, so the one already
      // there is known to be wrong, and `$` is the only honest answer this
      // exporter can write (#3274).
      if (mapUnitRef === null) {
        reportWarning(pass, 'georefMapUnit', { unit: String(crs.mapUnit) });
        attrMap.set('MapUnit', '$');
      } else {
        attrMap.set('MapUnit', `#${mapUnitRef}`);
      }
      changed = true;
    }
    if (changed) {
      if (existingMcIds.length && targetCrsId !== entityId) linkConversionToCrs(pass, ctx.deltaOnly, existingMcIds[0], entityId);
      pass.modifiedEntities.add(entityId);
      // Queued as attribute edits, which only the source-iteration pass
      // writes — so under `deltaOnly` this nominates and settle decides.
      // Recorded even when the host is already in `modifiedEntities`: that
      // guard existed to stop a second COUNT, which the ledger now handles
      // per entity, and suppressing the nomination would hide a dropped
      // georeferencing edit behind an unrelated edit to the same record.
      //
      // `changed` above is INTENT — a field was supplied, not a field that
      // differs from the one in the file. Writing `name: 'EPSG:2056'` over
      // an IfcProjectedCRS already named `EPSG:2056` leaves the line
      // byte-identical, so a full export waits for the rewrite exactly as
      // the plain attribute site does (#2483).
      if (pass.hasEmittableHostBytes(entityId)) {
        pass.inPlaceNominees.georeferencing.add(entityId);
        if (ctx.deltaOnly) pass.modifications.nominate(entityId, 'georeferencing');
      }
    }
  }

  // Modify existing IfcMapConversion
  if (gm.mapConversion && existingMcIds?.length) {
    const entityId = existingMcIds[0];
    if (!pass.modifiedAttributes.has(entityId)) {
      pass.modifiedAttributes.set(entityId, new Map());
    }
    const attrMap = pass.modifiedAttributes.get(entityId)!;
    const mc = gm.mapConversion;
    let changed = false;
    if (mc.eastings !== undefined) { attrMap.set('Eastings', String(mc.eastings)); changed = true; }
    if (mc.northings !== undefined) { attrMap.set('Northings', String(mc.northings)); changed = true; }
    if (mc.orthogonalHeight !== undefined) { attrMap.set('OrthogonalHeight', String(mc.orthogonalHeight)); changed = true; }
    if (mc.xAxisAbscissa !== undefined) { attrMap.set('XAxisAbscissa', String(mc.xAxisAbscissa)); changed = true; }
    if (mc.xAxisOrdinate !== undefined) { attrMap.set('XAxisOrdinate', String(mc.xAxisOrdinate)); changed = true; }
    if (mc.scale !== undefined) { attrMap.set('Scale', String(mc.scale)); changed = true; }
    // FactorX/Y/Z exist only on IFC4X3's IfcMapConversionScaled. Editing them
    // on a plain IfcMapConversion would need a class change this branch does
    // not make, so it is refused rather than silently dropped.
    // Only an existing scaled conversion supplies omitted factors (#14852).
    const scaled = pass.effective.byType.get('IFCMAPCONVERSIONSCALED')?.includes(entityId) === true;
    const factors = requestedFactors(mc, pass, scaled);
    if (factors && !scaled) reportWarning(pass, 'georefFactorsOnUnscaled');
    else if (factors) {
      const raw = [mc.factorX, mc.factorY, mc.factorZ];
      (['FactorX', 'FactorY', 'FactorZ'] as const).forEach((name, i) => {
        if (factors[i] !== null) attrMap.set(name, String(raw[i]));
      });
      changed = true;
    }
    if (changed) {
      pass.modifiedEntities.add(entityId);
      // Same as the IfcProjectedCRS branch above, effect gate included.
      if (pass.hasEmittableHostBytes(entityId)) {
        pass.inPlaceNominees.georeferencing.add(entityId);
        if (ctx.deltaOnly) pass.modifications.nominate(entityId, 'georeferencing');
      }
    }
  }

  // CREATE new georef entities when file has none
  if (gm.projectedCRS && !existingCrsIds?.length) {
    const crs = gm.projectedCRS;
    const crsId = ctx.allocateExpressId();
    // IfcProjectedCRS(Name, Description, GeodeticDatum, VerticalDatum, MapProjection, MapZone, MapUnit)
    const name = crs.name ? `'${escapeStepString(String(crs.name))}'` : '$';
    const desc = crs.description ? `'${escapeStepString(String(crs.description))}'` : '$';
    const datum = crs.geodeticDatum ? `'${escapeStepString(String(crs.geodeticDatum))}'` : '$';
    const vDatum = crs.verticalDatum ? `'${escapeStepString(String(crs.verticalDatum))}'` : '$';
    const proj = crs.mapProjection ? `'${escapeStepString(String(crs.mapProjection))}'` : '$';
    const zone = crs.mapZone ? `'${escapeStepString(String(crs.mapZone))}'` : '$';
    let mapUnitRef = '$';
    // `!== undefined`, as in the existing-CRS path: an empty MapUnit is one this exporter cannot express, and the caller is told.
    if (crs.mapUnit !== undefined) {
      const resolved = resolveMapUnitReference(String(crs.mapUnit), pass.newGeorefLines, ctx);
      if (resolved === null) reportWarning(pass, 'georefMapUnit', { unit: String(crs.mapUnit) });
      else mapUnitRef = `#${resolved}`;
    }
    pass.newGeorefLines.push(`#${crsId}=IFCPROJECTEDCRS(${name},${desc},${datum},${vDatum},${proj},${zone},${mapUnitRef});`);
    pass.newEntityCount++;

    if (existingMcIds.length) linkConversionToCrs(pass, ctx.deltaOnly, existingMcIds[0], crsId);
    else if (gm.mapConversion) createMapConversion(pass, ctx, crsId, gm.mapConversion, gm.sourceCrs);
    else if (!gm.sourceCrs?.length) throw georefRefusal('georefNoPosition');
  } else if (gm.mapConversion && !existingMcIds?.length && existingCrsIds?.length) {
    // CRS exists but no MapConversion — create just the conversion
    createMapConversion(pass, ctx, existingCrsIds[0], gm.mapConversion, gm.sourceCrs);
  } else if (gm.mapConversion && !existingMcIds?.length && !existingCrsIds?.length) {
    if (!gm.sourceCrs?.length) throw georefRefusal('georefNoCrs');
    reportWarning(pass, 'georefNoCrs');
  }
}

/**
 * FILE_SCHEMA identifiers whose schema declares `IfcMapConversionScaled`.
 * Of the schemas bundled in `packages/codegen/schemas/`, only `IFC4X3.exp`
 * (`IFC4X3_DEV_923b0514`, a post-RC4 development snapshot of what was
 * released as IFC4X3_ADD2) declares it; `IFC4_ADD2_TC1`, `IFC4X1` and
 * `IFC4X2` do not, and no `IFC4X3_RC*` schema is bundled to say otherwise.
 * `IFC4X3` is the bare family identifier, which this exporter writes as
 * `IFC4X3_ADD2` (#5351). Anything else, the RC identifiers among them, fails
 * closed.
 */
const SCALED_FILE_SCHEMAS: ReadonlySet<string> = new Set(['IFC4X3', 'IFC4X3_ADD2']);

/** Whether a file declaring FILE_SCHEMA `fileSchema` may contain `IfcMapConversionScaled`. */
export function declaresMapConversionScaled(fileSchema: string): boolean {
  return SCALED_FILE_SCHEMAS.has(fileSchema.trim().toUpperCase());
}

type MapConversionRequest = NonNullable<NonNullable<StepExportOptions['georefMutations']>['mapConversion']>;

/**
 * Create an IfcMapConversion from a request. A create needs the whole position
 * (Eastings, Northings, OrthogonalHeight): a partial edit whose target record
 * no longer exists (deleted since) is refused with a warning, never written
 * with the missing fields guessed as 0.
 */
function createMapConversion(pass: ExportPass, ctx: GeorefContext, crsId: number, mc: MapConversionRequest, sourceCrs: readonly number[] | undefined): void {
  const given = (v: unknown) => v !== undefined && v !== null && !Number.isNaN(Number(v));
  if (![mc.eastings, mc.northings, mc.orthogonalHeight].every(given)) {
    // An unplanned caller (the viewer) never reads warnings: it gets a thrown error, not a 0-filled or dropped position.
    if (!sourceCrs?.length) throw georefRefusal('georefPartialPosition');
    reportWarning(pass, 'georefPartialPosition');
    return;
  }
  // The planner names the SourceCRS; a host that does not plan (the viewer) leaves it to the file's own contexts.
  const contextId = sourceCrs === undefined || sourceCrs.length === 0 ? findPreferredGeometricRepresentationContextId(pass, ctx)
    : sourceCrs.find((id) => pass.effective.typeOf(id) === 'IFCGEOMETRICREPRESENTATIONCONTEXT') ?? null;
  // Emitting it anyway would leave `SourceCRS` pointing at nothing. The file cannot say it was left out, so the caller is told (#2067).
  if (!contextId) {
    // With several projects the file may have contexts, none of which takes the values (#14634).
    const others = !sourceCrs?.length && !!pass.effective.byType.get('IFCGEOMETRICREPRESENTATIONCONTEXT')?.length;
    if (others && isUnitProjectDeleted(pass, ctx.propertySets)) return reportWarning(pass, 'georefDeletedProject');
    return reportWarning(pass, others && (pass.effective.byType.get('IFCPROJECT')?.length ?? 0) > 1 ? 'georefOtherUnitContext' : 'georefNoContext');
  }
  pass.newGeorefLines.push(mapConversionLine(ctx.allocateExpressId(), contextId, crsId, mc, pass, pass.schemaToken));
  pass.newEntityCount++;
}

/**
 * The requested FactorX/Y/Z, or `null` when none was asked for. A record that
 * is `scaled` already states all three, so an edit may give some of them (the
 * others come back as null and stay as they are). Otherwise a partial triple
 * is reported and treated as none: IfcMapConversionScaled has no optional
 * factor, and filling the gap with 1.0 would be a guessed scale. A factor that
 * is not a finite number refuses all of them, in both cases.
 */
function requestedFactors(mc: MapConversionRequest, sink: WarningDetailSink, scaled: boolean): (number | null)[] | null;
function requestedFactors(mc: MapConversionRequest, sink: WarningDetailSink): number[] | null;
function requestedFactors(mc: MapConversionRequest, sink: WarningDetailSink, scaled = false): (number | null)[] | null {
  const given = [mc.factorX, mc.factorY, mc.factorZ];
  // A null is a factor nobody gave (`Number(null)` is 0, a mandatory FactorX of 0).
  if (given.every((f) => f == null)) return null;
  if (given.some((f) => (f == null ? !scaled : !Number.isFinite(Number(f))))) {
    reportWarning(sink, 'georefPartialFactors');
    return null;
  }
  return given.map((f) => (f == null ? null : Number(f)));
}

/**
 * A new IfcMapConversion line — or IFC4X3's IfcMapConversionScaled when all
 * three factors were requested (its first eight attributes are the
 * supertype's, FactorX/Y/Z follow).
 */
function mapConversionLine(id: number, contextId: number, crsId: number, mc: MapConversionRequest, sink: WarningDetailSink, fileSchema: string): string {
  const eastings = toStepReal(Number(mc.eastings) || 0);
  const northings = toStepReal(Number(mc.northings) || 0);
  const height = toStepReal(Number(mc.orthogonalHeight) || 0);
  const abscissa = mc.xAxisAbscissa !== undefined ? toStepReal(Number(mc.xAxisAbscissa)) : '$';
  const ordinate = mc.xAxisOrdinate !== undefined ? toStepReal(Number(mc.xAxisOrdinate)) : '$';
  const scale = mc.scale !== undefined ? toStepReal(Number(mc.scale)) : '$';
  // IfcMapConversion(SourceCRS, TargetCRS, Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale)
  const head = `#${contextId},#${crsId},${eastings},${northings},${height},${abscissa},${ordinate},${scale}`;
  let factors = requestedFactors(mc, sink);
  if (factors && !declaresMapConversionScaled(fileSchema)) {
    reportWarning(sink, 'georefScaledUndeclared', { schema: fileSchema });
    factors = null;
  }
  return factors
    ? `#${id}=IFCMAPCONVERSIONSCALED(${head},${factors.map(toStepReal).join(',')});`
    : `#${id}=IFCMAPCONVERSION(${head});`;
}

/**
 * `effective` again: the id returned here becomes the new IfcMapConversion's
 * SourceCRS, so a tombstoned context would leave the created line pointing at
 * a record the export skips — a dangling reference and an invalid file.
 *
 * In a file with several projects the edited georeference may belong to a later
 * one in another length unit: its values are in that project's unit, so only a
 * context of that project can take them (#14634).
 */
function findPreferredGeometricRepresentationContextId(pass: ExportPass, ctx: GeorefContext): number | null {
  if (!ctx.entityExtractor) return null;

  // The edit is in the unit of the project the opened file names, wherever this session moved its objects since.
  const owner = laterGeoreferenceProject(ctx.dataStore) ?? repairedSetProject(pass, ctx.propertySets);
  // @raw-entity-enumeration-ok effective.byType chooses live contexts; source byId only restricts to records this source-byte reader can decode
  const contextIds = (pass.effective.byType.get('IFCGEOMETRICREPRESENTATIONCONTEXT') ?? [])
    .filter((id) => {
      // @raw-entity-enumeration-ok the same restriction to source records
      if (!ctx.dataStore.entityIndex.byId.has(id)) return false;
      // As written: this session may have given the context to another project.
      const project = contextProject(pass, ctx.propertySets, id);
      return owner === undefined ? hasFileUnit(pass, ctx.propertySets, project) : project === owner;
    });
  let first3dContext: number | null = null;

  for (const contextId of contextIds) {
    // @raw-entity-enumeration-ok point read of one source-backed effective context selected above
    const contextRef = ctx.dataStore.entityIndex.byId.get(contextId);
    const context = contextRef ? ctx.entityExtractor.extractEntity(contextRef) : null;
    if (!context) continue;

    const attrs = context.attributes ?? [];
    const contextType = typeof attrs[1] === 'string' ? attrs[1].trim().toUpperCase() : '';
    const dimension = typeof attrs[2] === 'number' ? attrs[2] : null;

    if (dimension === 3 && first3dContext === null) {
      first3dContext = contextId;
    }

    if (contextType === 'MODEL' && dimension === 3) {
      return contextId;
    }
  }

  return first3dContext ?? contextIds[0] ?? null;
}
