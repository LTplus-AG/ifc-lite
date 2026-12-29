/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity retype (reassign class) materialization for STEP export.
 *
 * Mirrors IfcOpenShell's `ifcopenshell.util.schema.reassign_class`: an entity
 * keeps its expressId (so geometry / placement / representation and every
 * `IfcRel*` reference — all keyed by `#id` — carry over unchanged) while its
 * class keyword and attribute layout are swapped to the target class.
 *
 * Attributes are re-laid-out BY NAME against the target class's declared
 * attribute list:
 *   - attributes the target class doesn't declare are dropped
 *     (e.g. IFC2X3 `IfcBuildingElementProxy.CompositionType` when retyping to
 *      `IfcColumn`, which has no 9th attribute);
 *   - attributes the target declares but the source lacks become `$`;
 *   - the `PredefinedType` enum is validated against the target class's
 *     domain — an out-of-domain carried value is dropped, and an explicit
 *     out-of-domain override falls back to `USERDEFINED` + `ObjectType`.
 *
 * For the common building-element subtypes (Proxy ↔ Column / Beam / Member /
 * Plate / Wall) the IFC4 attribute layout is identical, so the re-layout is an
 * identity and only the keyword (and optionally PredefinedType) changes — the
 * raw argument tokens are preserved byte-for-byte.
 */

import { getEntitiesIfc2x3, getEntitiesIfc4Express, getEntitiesIfc4x3 } from '@ifc-lite/data';
import { resolvePredefinedTypeChoice } from '@ifc-lite/mutations';
import type { IfcAttributeValue } from '@ifc-lite/parser';
import { escapeStepString } from './step-serialization.js';
import { frameArgs, stepRecordFrame } from './step-record-frame.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import type { IfcSchemaVersion } from './schema-converter.js';

interface RetypeEntityInfo {
  readonly attributes: readonly string[];
  readonly predefinedTypes: readonly string[];
}

function buildSchemaMap(
  list: ReadonlyArray<{ name: string; attributes: readonly string[]; predefinedTypes: readonly string[] }>,
): Map<string, RetypeEntityInfo> {
  const map = new Map<string, RetypeEntityInfo>();
  for (const entity of list) {
    map.set(entity.name.toUpperCase(), {
      attributes: entity.attributes,
      predefinedTypes: entity.predefinedTypes,
    });
  }
  return map;
}

// Built on first use: the tables decode on first use too, and loading this
// module must not decode them (the viewer's startup chunks carry it).
let schemaMaps: Record<IfcSchemaVersion, Map<string, RetypeEntityInfo>> | undefined;
function getSchemaMaps(): Record<IfcSchemaVersion, Map<string, RetypeEntityInfo>> {
  if (schemaMaps === undefined) schemaMaps = buildSchemaMaps();
  return schemaMaps;
}

function buildSchemaMaps(): Record<IfcSchemaVersion, Map<string, RetypeEntityInfo>> {
  return {
  IFC2X3: buildSchemaMap(getEntitiesIfc2x3()),
  // Not the raw `ENTITIES_IFC4`: retyping into one of its phantom IFC4
  // entities wrote a class IFC4 lacks, and into `IfcCartesianPointList3D`
  // appended a `TagList` IFC4 never had (#5204).
  IFC4: buildSchemaMap(getEntitiesIfc4Express()),
  IFC4X3: buildSchemaMap(getEntitiesIfc4x3()),
  // IFC5 isn't STEP; never reached for retype, but keep the lookup total.
  IFC5: buildSchemaMap(getEntitiesIfc4x3()),
  };
}

/**
 * Look up a class's attribute layout + PredefinedType domain for a schema.
 * Falls back to the IFC4 registry for vendor extensions absent from the
 * requested schema's bundle, then to `null` for genuinely unknown classes.
 */
export function lookupEntityInfo(schema: IfcSchemaVersion, name: string): RetypeEntityInfo | null {
  const upper = name.toUpperCase();
  const maps = getSchemaMaps();
  return maps[schema]?.get(upper) ?? maps.IFC4.get(upper) ?? null;
}

/** Strip the dot-wrapping from a STEP enum token: `.ELEMENT.` → `ELEMENT`. */
function enumValue(token: string): string | null {
  const t = token.trim();
  if (t.length >= 2 && t.startsWith('.') && t.endsWith('.')) {
    return t.slice(1, -1);
  }
  return null;
}

/** A named choice carried to a new class must fit that class. Its own choice is written by the retype (#15380). */
export function namedAfterRetype(
  edits: Map<string, string>, target: { newType: string },
  schema: IfcSchemaVersion, rejected?: (name: string, reason: string) => void,
): Map<string, string> {
  const name = 'PredefinedType', value = edits.get(name);
  if (value === undefined) return edits;
  const res = resolvePredefinedTypeChoice(target.newType, value, 'named', schema);
  // Keep missing-slot diagnostics on the regular named-attribute path so existing messages stay consistent.
  if (!res.warning || !res.hasSlot) return edits;
  rejected?.(name, res.warning);
  const remaining = new Map(edits);
  remaining.delete(name);
  return remaining;
}

/** The same check for a positional edit of the slot that is PredefinedType in the
 * new class: it is written after the retype, by index, and would put any token there (#15380).
 * An accepted value becomes the enum token, however it was spelled. */
export function positionalsAfterRetype(
  edits: Map<number, IfcAttributeValue> | null, newType: string,
  schema: IfcSchemaVersion, rejected?: (name: string, reason: string) => void,
): Map<number, IfcAttributeValue> | null {
  const name = 'PredefinedType';
  const slot = edits?.size ? lookupEntityInfo(schema, newType)?.attributes.indexOf(name) ?? -1 : -1;
  const value = edits?.get(slot);
  if (!edits || value === undefined || value === null) return edits;
  const { warning, predefinedType } = resolvePredefinedTypeChoice(newType, typeof value === 'string' ? value : JSON.stringify(value), 'positional', schema);
  const checked = new Map(edits);
  if (!warning) return checked.set(slot, predefinedType ? `.${predefinedType}.` : null);
  rejected?.(name, warning);
  checked.delete(slot);
  return checked;
}

export interface RetypeArgsResult {
  tokens: string[];
  /** True when the layout was resolved from schema; false ⇒ keyword-only swap. */
  resolved: boolean;
}

/**
 * Re-lay-out an entity's STEP argument tokens for a new class.
 *
 * `argTokens` are already-serialized STEP fragments (as produced by
 * {@link splitTopLevelStepArguments}). Returns a fresh token array in the target
 * class's attribute order. When source or target layout can't be resolved
 * from the schema (vendor extension, malformed), `resolved` is false and the
 * caller should fall back to a keyword-only swap.
 */
export function retypeArgTokens(
  argTokens: string[],
  sourceType: string,
  newType: string,
  predefinedType: string | null | undefined,
  schema: IfcSchemaVersion,
  onRejected?: (name: string, reason: string) => void,
): RetypeArgsResult {
  const sourceInfo = lookupEntityInfo(schema, sourceType);
  const targetInfo = lookupEntityInfo(schema, newType);

  // Without both layouts we can't map by name. Fall back to keyword-only swap,
  // preserving the original argument list verbatim.
  if (!sourceInfo || !targetInfo) {
    return { tokens: argTokens.slice(), resolved: false };
  }

  // Map source attribute NAME → its serialized token.
  const byName = new Map<string, string>();
  const span = Math.min(sourceInfo.attributes.length, argTokens.length);
  for (let i = 0; i < span; i++) {
    byName.set(sourceInfo.attributes[i], argTokens[i]);
  }

  const tokens = targetInfo.attributes.map((name) => byName.get(name) ?? '$');

  const predefinedIdx = targetInfo.attributes.indexOf('PredefinedType');
  if (predefinedType != null && predefinedType !== '') {
    const res = resolvePredefinedTypeChoice(newType, predefinedType, 'class', schema);
    if (res.warning) {
      onRejected?.('PredefinedType', res.warning);
    } else if (predefinedIdx >= 0) {
      if (res.predefinedType === null || res.predefinedType === undefined) {
        tokens[predefinedIdx] = '$';
      } else {
        tokens[predefinedIdx] = `.${res.predefinedType}.`;
        if (res.objectType !== undefined && res.objectTypeAttribute) {
          const labelIdx = targetInfo.attributes.indexOf(res.objectTypeAttribute);
          if (labelIdx >= 0) tokens[labelIdx] = `'${escapeStepString(res.objectType)}'`;
        }
      }
    }
  } else if (predefinedIdx >= 0) {
    // No override: sanitize a carried-over enum that isn't valid for the
    // target class. PredefinedType is optional, so dropping to `$` is valid.
    const carried = enumValue(tokens[predefinedIdx]);
    if (carried !== null && !targetInfo.predefinedTypes.includes(carried)) {
      tokens[predefinedIdx] = '$';
    }
  }

  return { tokens, resolved: true };
}

/**
 * Rewrite a raw STEP entity line to a new IFC class.
 *
 * `entityText` is a single STEP record (`#123=IFCFOO(...);`, possibly with a
 * trailing newline). Returns the rewritten line, or the original unchanged if
 * it can't be parsed.
 *
 * `schema` is the schema the raw text is in (the source schema). When the
 * exporter is ALSO converting to a different output schema, the retype runs
 * first in the source schema and the converter runs after. A narrow edge
 * follows from that ordering: if the target class gains a `PredefinedType`
 * slot only in the OUTPUT schema (e.g. IFC2X3 `IfcColumn` → IFC4 `IfcColumn`),
 * an explicit override has no slot to land in and is dropped. Retyping within
 * a single schema (the common case) is unaffected.
 */
export function retypeStepLine(
  entityText: string,
  sourceType: string,
  newType: string,
  predefinedType: string | null | undefined,
  schema: IfcSchemaVersion,
  onRejected?: (name: string, reason: string) => void,
): string {
  // The one record frame (#7682): trivia between the `)` and the `;` is valid
  // Part 21, and a literal `');'` bound dropped every retype on such a record.
  const frame = stepRecordFrame(entityText);
  const newUpper = newType.toUpperCase();
  if (frame === null) return entityText;
  const { head } = frame;
  // Validating, not permissive: the re-layout below maps source slot i to the
  // attribute NAME at position i, so a mis-scanned list renames every slot
  // after the first swallowed comma. On the #4125 record — two undoubled
  // apostrophes, which leave quote parity even and paren depth at zero — the
  // permissive split returned seven parts for a nine-attribute class, and the
  // rewrite emitted ELEVEN top-level arguments because one part still carried
  // two commas of its own. A `null` here means the line is left exactly as the
  // source wrote it, which the caller reads as `retyped: false`.
  const argTokens = splitTopLevelStepArguments(frameArgs(entityText, frame));
  if (argTokens === null) return entityText;
  const { tokens, resolved } = retypeArgTokens(argTokens, sourceType, newType, predefinedType, schema, onRejected);

  // The keyword is swapped in place: every other character of the record
  // (trivia around it, the closing `)`, `;` and anything after) is kept.
  const before = entityText.slice(0, head.typeStart);
  if (!resolved) {
    // Keyword-only swap: keep the original argument list verbatim.
    return `${before}${newUpper}${entityText.slice(head.typeEnd)}`;
  }
  return `${before}${newUpper}${entityText.slice(head.typeEnd, head.open + 1)}${tokens.join(',')}${entityText.slice(frame.close)}`;
}
