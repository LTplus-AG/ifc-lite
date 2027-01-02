/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit extraction for IFC files
 *
 * Extracts length unit scale factor from IFCPROJECT -> IFCUNITASSIGNMENT -> IFCSIUNIT/IFCCONVERSIONBASEDUNIT
 * Used to convert elevation values and other length measurements to meters.
 */

import type { EntityRef } from './types.js';
import { EntityExtractor } from './entity-extractor.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { resolveOwningIfcProjectId, type RelatedLookup } from './owning-project.js';
import { firstIdByByteOffset } from './file-order.js';
import { extractProjectUnits } from './project-units.js';
import { declaredLengthUnitScale } from './declared-length-unit.js';
import { conversionFactorScale, enumAt, lengthConversion, namedLengthFactor, referenceAt, unitRecordReader } from './conversion-factor-scale.js';
import { declared, defaulted, unknownPrefixReason, unknownUnitMessage, unfollowedChain, unusableFactor, withoutPrefix, type ResolvedLengthUnit } from './length-unit-source.js';

export { resolveOwningIfcProjectId, type RelatedLookup } from './owning-project.js';
export type { LengthUnitSource, ResolvedLengthUnit } from './length-unit-source.js';
export { declareLengthUnitScale } from './declared-length-unit.js';

/**
 * SI Prefix multipliers, keyed by the members of the `IfcSIPrefix` EXPRESS
 * enumeration — that enumeration is the authority for which prefixes a unit
 * can carry, so a reader that knows only a subset silently reports the base
 * unit and is wrong by the missing prefix's own factor.
 *
 * Exported for the same reason as {@link CONVERSION_BASED_UNIT_FACTORS}: the
 * georeferencing extractor resolves an `IfcProjectedCRS` MapUnit through the
 * SAME table this one uses for the project length unit. It previously carried
 * a private four-entry copy (MILLI/CENTI/DECI/KILO), so a MapUnit in any
 * other prefix read back as plain metres.
 */
export const SI_PREFIX_MULTIPLIERS: Readonly<Record<string, number>> = Object.freeze({
  'ATTO': 1e-18,
  'FEMTO': 1e-15,
  'PICO': 1e-12,
  'NANO': 1e-9,
  'MICRO': 1e-6,
  'MILLI': 1e-3,   // Most common: millimeters
  'CENTI': 1e-2,   // Centimeters
  'DECI': 1e-1,    // Decimeters
  'DECA': 1e1,
  'HECTO': 1e2,
  'KILO': 1e3,
  'MEGA': 1e6,
  'GIGA': 1e9,
  'TERA': 1e12,
  'PETA': 1e15,
  'EXA': 1e18,
});

/**
 * Known conversion factors for imperial/conversion-based units to meters.
 *
 * Exported so the georeferencing extractor resolves an `IfcProjectedCRS`
 * MapUnit through the SAME table this one uses for the project length unit —
 * two length-unit readers on the same file that disagree would put the model
 * and its map coordinates on different scales.
 */
export const CONVERSION_BASED_UNIT_FACTORS: Record<string, number> = {
  'FOOT': 0.3048,
  'FEET': 0.3048,
  "'FOOT'": 0.3048,
  'INCH': 0.0254,
  "'INCH'": 0.0254,
  'YARD': 0.9144,
  "'YARD'": 0.9144,
  'MILE': 1609.344,
  "'MILE'": 1609.344,
  // The quoted spelling is a real, if rare, branch: a STEP name attribute
  // written as `''FEET''` in the file decodes (doubled-quote escaping) to
  // the four-character string `'FEET'`, complete with embedded quote
  // characters, and is looked up here verbatim. FEET was missing this entry
  // even though every other spelling in the table has one.
  "'FEET'": 0.3048,
};

/**
 * The multiplier of an IfcSIUnit's Prefix, as `enumAt` reads it. An absent one is the base unit; so is one that is not an
 * `IfcSIPrefix` member, but that is a guess and goes to `onUnknown`. Twin of `si_prefix_scale` in rust/core/src/units_prefix.rs.
 */
export function siPrefixScale(prefix: string | undefined, onUnknown: (prefix: string) => void): number {
  if (prefix === undefined) return 1.0;
  const multiplier = SI_PREFIX_MULTIPLIERS[prefix];
  if (multiplier === undefined) onUnknown(prefix);
  return multiplier ?? 1.0;
}

/**
 * De-duplicates the "unknown unit, defaulting to meters" warning per
 * `entityIndex` (i.e. per parsed model), so a caller that re-derives the
 * scale many times for the same store — {@link extractWallSegmentsForStorey}
 * runs once per storey, {@link resolveSpatialAnchor} once per generated
 * space — doesn't flood the console with the same diagnosis. A different
 * model (a different `entityIndex` object) still gets its own warning: the
 * latch is keyed on object identity, not a module-global boolean.
 */
const warnedEntityIndexes = new WeakSet<object>();

/**
 * Warn once per model that the length unit could not be resolved and the
 * caller is falling back to an unconfirmed 1.0 (meters). See issue #2104:
 * without this, a millimetre model whose unit declaration is malformed reads
 * as metres with no signal that the value is a guess rather than a fact.
 */
function warnUnknownUnit(entityIndex: object, message: string, warn: (message: string) => void = console.warn): void {
  if (warnedEntityIndexes.has(entityIndex)) return;
  warnedEntityIndexes.add(entityIndex);
  warn(`[UnitExtractor] ${message}`);
}

/**
 * Extract length unit scale factor from IFC file
 *
 * Follows the chain: IFCPROJECT → IFCUNITASSIGNMENT → IFCSIUNIT/IFCCONVERSIONBASEDUNIT
 * Returns the multiplier to convert coordinates to meters.
 *
 * Every `1.0` this function returns for a path OTHER than "IFCSIUNIT length
 * unit with no prefix" is an unconfirmed default, not a confirmed metre
 * declaration — those paths call {@link warnUnknownUnit} exactly once per
 * `entityIndex` so the ambiguity is visible instead of silent (#2104). The
 * no-prefix IFCSIUNIT case is a genuine, confirmed "this file declares
 * meters" and intentionally does not warn.
 *
 * @param source - The IFC file bytes, either raw or behind {@link IfcSourceBytes}
 * @param entityIndex - Entity index with byId and byType maps
 * @param projectId - Optional express id of the specific `IFCPROJECT` to read
 *   units from. Most files declare exactly one, so the default (the file's
 *   first `IFCPROJECT`) is correct for the overwhelmingly common case; pass
 *   this explicitly when resolving units for an entity that may belong to a
 *   later `IFCPROJECT` in a multi-project (federated-merge, see #1332) file
 *   — see {@link resolveOwningIfcProjectId}.
 * @returns Scale factor to apply to length values (e.g., 0.001 for millimeters)
 */
export function extractLengthUnitScale(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined }; byType: Map<string, number[]> },
  projectId?: number
): number {
  return resolveLengthUnit(source, entityIndex, projectId).scale;
}

/**
 * {@link extractLengthUnitScale} plus where the scale came from (#7395, see
 * `LengthUnitSource`). A defaulted unit warns to the console once per
 * `entityIndex`, and is also sent to `onDiagnostic` when given.
 * A partial reader can supply `onWarning` to hold the console warning until it knows the result is final.
 */
export function resolveLengthUnit(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined }; byType: Map<string, number[]> },
  projectId?: number,
  onDiagnostic?: (message: string) => void,
  onWarning?: (message: string) => void,
): ResolvedLengthUnit {
  // A format with no IfcProject to read stated its scale up front, with the source its reader gave (IFCX:
  // `default`, the file declares none). No reason, so it is neither warned about nor reported on every call.
  const stated = declaredLengthUnitScale(entityIndex);
  if (stated !== undefined) return stated;

  // Find IFCPROJECT
  // @raw-entity-enumeration-ok source parser selects the file's IfcProject to establish its declared units
  const projectIds = entityIndex.byType.get('IFCPROJECT') || [];
  // @raw-entity-enumeration-ok source parser picks the IfcProject with the earliest file byteOffset
  const resolvedProjectId = projectId ?? firstIdByByteOffset(projectIds, entityIndex.byId);
  const resolved = resolvedProjectId === undefined
    ? defaulted('No IFCPROJECT found')
    : resolveLengthUnitForProjectId(resolvedProjectId, source, entityIndex);
  if (resolved.reason !== undefined) {
    const message = unknownUnitMessage(resolved.reason, resolved.assumption);
    warnUnknownUnit(entityIndex, message, onWarning);
    onDiagnostic?.(`units: ${message}`);
  }
  return resolved;
}

/**
 * Same resolution as {@link resolveLengthUnit}, but for an EXPLICIT
 * `IFCPROJECT` id rather than always the first one found. Factored out so
 * {@link resolveEntityLengthUnitScale} and other {@link resolveOwningIfcProjectId}
 * callers can resolve the scale of a specific project in a multi-project
 * file (a {@link MergedExporter} federated output — see that module)
 * without duplicating the unit-chain walk.
 */
function resolveLengthUnitForProjectId(
  projectId: number,
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined }; byType: Map<string, number[]> }
): ResolvedLengthUnit {
  const extractor = new EntityExtractor(source);

  // @raw-entity-enumeration-ok dereference the parsed IfcProject before reading UnitsInContext
  const projectRef = entityIndex.byId.get(projectId);
  if (!projectRef) {
    return defaulted('IFCPROJECT reference could not be resolved');
  }

  const projectEntity = extractor.extractEntity(projectRef);
  if (!projectEntity) {
    return defaulted('IFCPROJECT entity could not be read');
  }

  // IFCPROJECT attributes:
  // [0] GlobalId, [1] OwnerHistory, [2] Name, [3] Description, [4] ObjectType,
  // [5] LongName, [6] Phase, [7] RepresentationContexts, [8] UnitsInContext
  const attrs = projectEntity.attributes || [];
  const unitsRef = attrs[8];

  if (typeof unitsRef !== 'number' || !extractor.isReference(projectRef, 8)) {
    return defaulted('No UnitsInContext reference');
  }

  // Resolve IFCUNITASSIGNMENT
  // @raw-entity-enumeration-ok follow the source IfcUnitAssignment reference
  const unitAssignmentRef = entityIndex.byId.get(unitsRef);
  if (!unitAssignmentRef) {
    return defaulted('UnitsInContext reference could not be resolved');
  }

  const unitAssignment = extractor.extractEntity(unitAssignmentRef);
  if (!unitAssignment || unitAssignment.type.toUpperCase() !== 'IFCUNITASSIGNMENT') {
    return defaulted('UnitsInContext did not resolve to an IFCUNITASSIGNMENT');
  }

  // Guard against missing attributes
  if (!unitAssignment.attributes || !Array.isArray(unitAssignment.attributes)) {
    return defaulted('IFCUNITASSIGNMENT has no readable attributes');
  }

  // IFCUNITASSIGNMENT has a single attribute: Units (list of references)
  if (!Array.isArray(unitAssignment.attributes[0])) {
    return defaulted('IFCUNITASSIGNMENT.Units is not a list');
  }

  let unknownPrefix: string | undefined;
  const onUnknownPrefix = (prefix: string) => { unknownPrefix = prefix; };

  // Search for length unit
  const read = unitRecordReader(source, entityIndex);
  for (const unitRef of extractor.referencesInList(unitAssignmentRef, 0)) {
    const unitEntity = read(unitRef);
    if (!unitEntity) continue;

    const unitType = unitEntity.type;

    // Handle IFCSIUNIT
    if (unitType === 'IFCSIUNIT') {
      // IFCSIUNIT: [0] Dimensions, [1] UnitType, [2] Prefix, [3] Name
      if (enumAt(unitEntity, 1) !== 'LENGTHUNIT') continue;

      const scale = siPrefixScale(enumAt(unitEntity, 2), onUnknownPrefix);
      return unknownPrefix === undefined ? declared(scale) : defaulted(unknownPrefixReason(unknownPrefix));
    }

    const conversion = lengthConversion(unitEntity);
    if (conversion === 'unsupported') {
      return { ...unusableFactor(), reason: `${unitType} #${unitRef} has no usable length ratio` };
    }
    if (conversion === 'ratio') {
      const known = namedLengthFactor(unitEntity.attributes[2]);
      if (known !== undefined) return declared(known);

      // Else its ConversionFactor (IFCMEASUREWITHUNIT: [0] ValueComponent, [1] UnitComponent)
      const factor = referenceAt(unitEntity, 3);
      if (factor === undefined) continue;
      const scale = conversionFactorScale(read, factor, 'LENGTHUNIT', onUnknownPrefix);
      // Parity with Rust, whose geometry refuses to mesh against an unusable factor: the unit is unknown.
      if (scale === undefined) return unusableFactor();
      if (scale === 'unfollowed') return unfollowedChain();
      return unknownPrefix === undefined ? declared(scale) : withoutPrefix(unknownPrefixReason(unknownPrefix), scale);
    }
  }

  // No length unit found, default to meters
  return defaulted('No LENGTHUNIT found in IFCUNITASSIGNMENT');
}

/**
 * Resolve the length unit scale that applies to ONE entity, correctly for a
 * multi-`IfcProject` file (a {@link MergedExporter} `unitReconciliation: 'auto'`
 * federated export: a model whose length unit differs from the first model's
 * keeps its own `IfcProject`/`IfcUnitAssignment` rather than being rescaled —
 * see that module's docs).
 *
 * {@link extractLengthUnitScale} (and the `dataStore.lengthUnitScale` it feeds)
 * answers for the FIRST `IfcProject` only. That is exactly right for the
 * overwhelmingly common single-project file, but silently wrong for a
 * federated entity that belongs to a LATER project: e.g. a material layer's
 * `LayerThickness` is a raw literal in ITS OWN project's unit, and scaling it
 * by the first project's factor corrupts the value by whatever ratio
 * separates the two units (a millimetre federated model read back with the
 * metres factor turns a 300 mm layer into a fabricated "300 m" one).
 *
 * Resolves the entity's owning project via {@link resolveOwningIfcProjectId} and
 * reads that project's units, falling back to the first project's scale when
 * the walk can't place the entity, OR when the owning project's own
 * `UnitsInContext` declares no `LENGTHUNIT` at all (`UnitsInContext` is
 * OPTIONAL on `IfcContext`, so a federated model can legitimately arrive
 * with none). {@link extractLengthUnitScale} answers an unconfirmed `1.0`
 * for that case too - absence reading as success - which would silently
 * rescale a millimetre-authored value owned by such a project by 1000x
 * instead of taking the file-wide answer, the same safe-miss direction
 * {@link extractLengthUnitScale} already documents for every other ambiguous
 * case. A `LENGTHUNIT` that is declared but unreadable is not absence: the
 * other project's unit is not its unit either.
 */
export function resolveEntityLengthUnitScale(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined }; byType: Map<string, number[]> },
  relationships: RelatedLookup,
  expressId: number,
): number {
  const ownerId = resolveOwningIfcProjectId(entityIndex, relationships, expressId);
  if (ownerId === undefined) return extractLengthUnitScale(source, entityIndex);

  const units = extractProjectUnits(source, entityIndex, ownerId);
  return units.resolvedForUnitType('LENGTHUNIT') !== undefined || units.isUnreadable('LENGTHUNIT')
    ? extractLengthUnitScale(source, entityIndex, ownerId)
    : extractLengthUnitScale(source, entityIndex);
}
