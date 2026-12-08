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

import { asSourceBytes, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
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
import { rulesFor } from './schema-converter-value-forms.js';
import { toStepReal } from './step-serialization.js';
import { readStepSlots } from './step-argument-parser.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { holdsValue, withoutComments } from './step-comment-skip.js';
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

/** Resolve area and volume with their declared unit, falling back to the corresponding power of length. */
export function contentUnitFactors(
  source: ProjectUnits | undefined,
  target: ProjectUnits | undefined,
  sourceLength: number,
  targetLength: number,
): ContentUnitFactors {
  const scale = (units: ProjectUnits | undefined, type: 'AREAUNIT' | 'VOLUMEUNIT', fallback: number) => {
    const declared = units?.resolvedForUnitType(type)?.siScale;
    return declared !== undefined && Number.isFinite(declared) && declared > 0 ? declared : fallback;
  };
  const ratio = (type: 'AREAUNIT' | 'VOLUMEUNIT', power: number) => computeNormalizeFactor(
    scale(source, type, sourceLength ** power),
    scale(target, type, targetLength ** power),
  );
  return {
    length: computeNormalizeFactor(sourceLength, targetLength),
    area: ratio('AREAUNIT', 2),
    volume: ratio('VOLUMEUNIT', 3),
    profileFactors: profileMeasureFactors(source, target, sourceLength, targetLength),
  };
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
  primaryLength: number,
  primaryUnits: ProjectUnits | undefined,
  rescaleUnits = false,
): Map<string, ModelOrigin> {
  const origins = new Map<string, ModelOrigin>();
  models.forEach((model, index) => {
    if (!model.dataStore.source) return;
    const length = resolveLength(model);
    const factors = index === 0 || !rescaleUnits || unitScalesEqual(length, primaryLength)
      ? IDENTITY_UNIT_FACTORS
      : contentUnitFactors(readProfileProjectUnits(model.dataStore), primaryUnits, length, primaryLength);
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
  const type = span.type.toUpperCase();

  let text = converting
    ? decodeTypedPropertyRecord(origin.bytes, span, sourceSchema, targetSchema)
    : origin.bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);

  if (scaling && factors !== undefined) {
    try {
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
      // Only finish upgrades. Downgraded dates stay strings, and downgraded durations are already in seconds.
      text = sourceSchema === 'IFC2X3' ? finishTemporalValues(converted, enums, origin) : converted;
    } catch {
      // swallow-ok: unconvertible record cannot be verified for content unification and stays separate
      return null;
    }
  }

  return sourceSchema === 'IFC2X3' && targetSchema === 'IFC2X3'
    ? legacyDurationsInSeconds(text, type, origin.timeScale)
    : text;
}

/** Downgrades produce seconds before emission. Compare legacy durations in that same unit. */
function legacyDurationsInSeconds(text: string, type: string, timeScale: ModelOrigin['timeScale']): string | null {
  if (type !== 'IFCWORKPLAN' && type !== 'IFCWORKSCHEDULE') return text;
  const scale = timeScale?.() ?? 1;
  if (scale === 1) return text;
  const record = readStepSlots(text, Number.MAX_SAFE_INTEGER);
  const { rules, arity } = rulesFor('IFC4', 'IFC2X3', type);
  if (!record || record.slots.length !== arity) return null;
  const slots = [...record.slots];
  for (const { index, forms } of rules) {
    if (forms.get('S') !== 'D-' || !holdsValue(slots[index])) continue;
    const seconds = parseStepNumber(withoutComments(slots[index])) * scale;
    if (!Number.isFinite(seconds)) return null;
    slots[index] = toStepReal(seconds);
  }
  return record.prefix + slots.join(',') + record.suffix;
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
