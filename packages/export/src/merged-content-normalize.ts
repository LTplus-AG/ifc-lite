/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-schema and cross-unit record normalisation for merged content keys
 * (#12720, TypeScript twin of `rust/export/src/merged/content_norm.rs`).
 *
 * When two merged models differ in source schema or declared length unit,
 * {@link normalizeRecordForContentKey} brings each record (and any member
 * expanded by `stepContentKey`) into the merge's primary unit and target
 * schema before hashing. Models already sharing the target schema and primary
 * units take a zero-conversion fast path.
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { unitScalesEqual } from './merged-context.js';
import { mergedEnums } from './merged-header.js';
import { inheritedUnitLookup } from './merged-inherited-units.js';
import { profileMeasureFactors, readProfileProjectUnits } from './merged-profile-units.js';
import { DATE_CARRIERS } from './schema-calendar-date-values.js';
import { Ifc2x3SlotFill } from './schema-converter-ifc2x3-slots.js';
import type { EnumReconciliation } from './schema-converter-enums.js';
import { decodeTypedPropertyRecord } from './schema-converter-typed-properties.js';
import { outputRecordId } from './schema-converter-unrooted-upgrade.js';
import { convertStepLine, needsConversion, type IfcSchemaVersion } from './schema-converter.js';
import { sourceTimeScale } from './schema-project-time-unit.js';
import { forEachExpressRef } from './step-ref-scan.js';
import { computeNormalizeFactor, rescaleEntityLengths } from './unit-normalize.js';
import type { ModelOrigin, RecordSpan } from './merged-content-guids.js';

/** Source-to-primary multiplicative factors for dimensional attributes. */
export interface ContentUnitFactors {
  readonly length: number;
  readonly area: number;
  readonly volume: number;
  readonly profileFactors?: ReadonlyMap<string, number>;
}

export const IDENTITY_UNIT_FACTORS: ContentUnitFactors = { length: 1, area: 1, volume: 1 };

export function factorsAreIdentity(factors: ContentUnitFactors | undefined): boolean {
  if (factors === undefined) return true;
  if (factors.length !== 1 || factors.area !== 1 || factors.volume !== 1) return false;
  if (factors.profileFactors) {
    for (const f of factors.profileFactors.values()) {
      if (f !== 1) return false;
    }
  }
  return true;
}

function unitRatio(modelScale: number, primaryScale: number): number {
  return unitScalesEqual(modelScale, primaryScale) ? 1 : computeNormalizeFactor(modelScale, primaryScale);
}

/**
 * Build the per-model {@link ModelOrigin} map for one merged export.
 *
 * Non-identity unit scaling factors are computed ONLY when `rescaleUnits` is
 * true (`unitReconciliation === 'normalize'`) AND the model's length scale
 * differs from `primary.length`, matching `MergedExporter.resolveModelMode`:
 * on the equal-length fast path (or under `assume-shared` / `auto`), emission
 * leaves length, area, and volume raw values unscaled, so content keys must
 * compare raw values unscaled too.
 */
export function buildModelOrigins<M extends { id: string; dataStore: IfcDataStore }>(
  models: readonly M[],
  targetSchema: IfcSchemaVersion,
  resolveLength: (model: M) => number,
  resolveDerived: (ds: IfcDataStore, wantType: 'AREAUNIT' | 'VOLUMEUNIT', lengthScale: number, power: number) => number,
  primary: { length: number; area: number; volume: number },
  rescaleUnits = false,
): Map<string, ModelOrigin> {
  const origins = new Map<string, ModelOrigin>();
  const primaryProfileUnits = rescaleUnits && models[0] ? readProfileProjectUnits(models[0].dataStore) : undefined;
  models.forEach((model, index) => {
    if (!model.dataStore.source) return;
    const length = resolveLength(model);
    const factors: ContentUnitFactors = index === 0 || !rescaleUnits || unitScalesEqual(length, primary.length) ? IDENTITY_UNIT_FACTORS : {
      length: unitRatio(length, primary.length),
      area: unitRatio(resolveDerived(model.dataStore, 'AREAUNIT', length, 2), primary.area),
      volume: unitRatio(resolveDerived(model.dataStore, 'VOLUMEUNIT', length, 3), primary.volume),
      profileFactors: profileMeasureFactors(readProfileProjectUnits(model.dataStore), primaryProfileUnits, length, primary.length),
    };
    let timeScale: { value: number | undefined } | undefined;
    origins.set(model.id, {
      schema: (model.dataStore.schemaVersion as IfcSchemaVersion) || 'IFC4',
      targetSchema,
      scale: length,
      factors,
      units: inheritedUnitLookup(model.dataStore),
      timeScale: () => (timeScale ??= { value: sourceTimeScale(model.dataStore) }).value,
      bytes: asSourceBytes(model.dataStore.source),
      index: getCompleteEntityIndex(model.dataStore),
    });
  });
  return origins;
}

/**
 * Decode, rescale into the merge's primary unit, and schema-convert one source
 * record into the merge's target schema for content-keying. Returns `null` if
 * the record cannot be verified (malformed or unconvertible), keeping it apart.
 */
export function normalizeRecordForContentKey(origin: ModelOrigin, span: RecordSpan): string | null {
  const sourceSchema = (origin.schema as IfcSchemaVersion) || 'IFC4';
  const targetSchema = origin.targetSchema ?? sourceSchema;
  const converting = needsConversion(sourceSchema, targetSchema);
  const factors = origin.factors;
  const scaling = !factorsAreIdentity(factors);

  if (!converting && !scaling) {
    return origin.bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);
  }

  let text = converting
    ? decodeTypedPropertyRecord(origin.bytes, span, sourceSchema, targetSchema)
    : origin.bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);

  if (scaling && factors !== undefined) {
    try {
      const type = span.type.toUpperCase();
      const legacySchema = sourceSchema === 'IFC2X3' ? 'IFC2X3' : undefined;
      // Emission leaves a record with an explicit unit unscaled, so its key does too.
      text = origin.units.rescale(type, outputRecordId(text), text, text, (record, cells) =>
        rescaleEntityLengths(record, type, factors.length, factors.area, factors.volume, factors.profileFactors, legacySchema, cells));
    } catch {
      // swallow-ok: unscalable record cannot be verified for content unification and stays separate
      return null;
    }
  }

  if (converting) {
    try {
      const enums = mergedEnums(targetSchema);
      enums.forms.durations.upgradeScale = origin.timeScale;
      const converted = convertStepLine(
        text,
        sourceSchema,
        targetSchema,
        undefined,
        new Ifc2x3SlotFill(),
        undefined,
        undefined,
        enums,
        Number.MAX_SAFE_INTEGER,
      );
      if (converted === null) return null;
      // Only an upgrade is finished. A downgrade writes new date records the key would read as bare refs, so its
      // dates stay strings; its durations are written in a unit only the output knows, so the record is unverified.
      if (sourceSchema !== 'IFC2X3' && enums.forms.durations.defers()) return null;
      text = sourceSchema === 'IFC2X3' ? finishTemporalValues(converted, enums, origin) : converted;
    } catch {
      // swallow-ok: unconvertible record cannot be verified for content unification and stays separate
      return null;
    }
  }

  return text;
}

/**
 * Finish the deferred work-control durations and IFC2X3 calendar dates of `text` as emission does
 * after the merge (`finishMergedConversion`): durations in the model's project time unit, and dates
 * read from the date records the model holds, so equal values key alike (#12720). A keyed record is
 * never a date record, so it stays first.
 */
function finishTemporalValues(text: string, enums: EnumReconciliation, origin: ModelOrigin): string {
  if (!enums.forms.durations.defers() && !enums.forms.dates.defers()) return text;
  const lines = [text];
  const seen = new Set<number>();
  const visit = (record: string) => forEachExpressRef(record, (id) => {
    const span = seen.has(id) ? undefined : origin.index.get(id);
    seen.add(id);
    if (span && DATE_CARRIERS.has(span.type.toUpperCase())) {
      const carrier = origin.bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);
      lines.push(carrier);
      visit(carrier);
    }
    return false;
  });
  visit(text);
  enums.forms.durations.finish(lines, Number.MAX_SAFE_INTEGER);
  enums.forms.dates.finish(lines, Number.MAX_SAFE_INTEGER);
  return lines[0];
}
