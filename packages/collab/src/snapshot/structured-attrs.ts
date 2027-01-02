/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structured-branch ↔ namespaced-attribute conversion (#1031).
 *
 * The Y.Doc keeps psets / quantities / classifications / materials /
 * geometryRef as dedicated CRDT branches so concurrent edits to
 * different branches never conflict, but the IFCX wire type only has
 * `attributes` / `children` / `inherits`. At the snapshot boundary the
 * structured branches fold into ordinary attributes; `seedFromIfcx`
 * re-inflates them, so structured edits survive snapshot → seed
 * round-trips.
 *
 * Representation (the convention the MCP draft tools, the merge
 * engine's `pset:`/`qset:` component keys, scope verification, and the
 * IFC4→5 migration already share):
 *   - pset property  → `bsi::ifc::v5a::<Set>::<Prop>` with the full
 *     typed PropertyValue object as the attribute value;
 *   - quantity       → `bsi::ifc::v5a::<Qto_Set>::<Name>` with the raw
 *     number as the attribute value;
 *   - classifications / materials / geometryRef → single attributes
 *     under the `ifclite::` extension namespace (whole-array values:
 *     the Y.Array is the unit users edit, and merge granularity at the
 *     array level matches that).
 *
 * Inflation is shape-gated so legacy flat attributes written by the
 * IFC4→IFC5 migration (raw values under the same v5a keys) stay flat:
 * only PropertyValue-shaped objects inflate into psets, and numbers
 * inflate into quantities unless the set is `Pset_`-named — the
 * migration only ever emits `Pset_*` set names, so that exclusion is
 * exactly the legacy population, and custom quantity-set names still
 * round-trip. Both directions are inverse to each other, so
 * flatten(inflate(x)) == x and a doc holding the same key in both the
 * flat and structured branch serializes deterministically (structured
 * wins).
 */

import { ATTR, IFCLITE_ATTR, V5A_ATTR_PREFIX, isTypedPropertyValue, parseV5aKey } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import {
  GEOMETRY_KEY,
  geometryMap,
  type ClassificationRef,
  type GeometryRefRecord,
  type MaterialAssignment,
  type PropertyValue,
} from '../doc/schema.js';

// Re-exported for existing consumers; the canonical definition lives in
// @ifc-lite/ifcx next to the routing rule that shares the dialect.
export { V5A_ATTR_PREFIX };

/**
 * Numbers under `Pset_*` sets never inflate into quantities: the
 * IFC4→IFC5 migration writes raw scalars under `Pset_*` keys only, so
 * this exclusion keeps exactly that legacy population flat while any
 * other set name (Qto_* or custom) round-trips as a quantity.
 */
const PSET_SET_RE = /^Pset_/;

/** `Qto_*` members route to quantities even when wrapped in a typed record. */
const QTO_SET_RE = /^Qto_/;

/**
 * Shape test for the typed PropertyValue record — the canonical wire
 * shape every writer and reader shares (`isTypedPropertyValue` in
 * `@ifc-lite/ifcx`). Strict on purpose: legacy migrated attributes
 * carry raw scalars, never `{type, value}` objects, so this is what
 * disambiguates pset inflation from "leave it as a flat attribute".
 */
export function isPropertyValueShaped(value: unknown): value is PropertyValue {
  return isTypedPropertyValue(value);
}

function isClassificationRefShaped(value: unknown): value is ClassificationRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.system === 'string' && typeof record.code === 'string';
}

function isMaterialAssignmentShaped(value: unknown): value is MaterialAssignment {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof (value as Record<string, unknown>).materialId === 'string';
}

/**
 * Provenance fields that ride on the wire under `IFCLITE_ATTR.META`.
 *
 * An allowlist, not `meta` wholesale: `ifcClass` already has a wire home
 * (`bsi::ifc::class`) and `schemaVersion` is re-derived by the reader, so
 * carrying them here would give two writers for one fact. Every key
 * listed is fixed when the entity is created — see the `META` doc
 * comment in `@ifc-lite/ifcx` for why that matters.
 */
export const PROVENANCE_META_KEYS = [
  'createdBy',
  'createdAt',
  'lastEditedBy',
  'lastEditedAt',
  'previousPath',
] as const;

/** The structured branches `entityToJSON` exposes alongside attributes. */
export interface StructuredBranchesJSON {
  psets: Record<string, Record<string, PropertyValue>>;
  quantities: Record<string, Record<string, number>>;
  classifications: ClassificationRef[];
  materials: MaterialAssignment[];
  geometryRefs: string[];
}

/**
 * Wire form of a geometry reference whose target record is known at
 * snapshot time: carrying the record (sans CRDT version vector) keeps
 * the round-trip self-contained — a seed can recreate the geometry map
 * entry instead of restoring a dangling ref. A bare `geomId` string is
 * still valid for refs whose geometry hydrates out-of-band (blob sync).
 */
export interface GeometryRefCarrier {
  geomId: string;
  type?: string;
  source?: string;
  blobHash?: string;
  params?: Record<string, unknown>;
  bbox?: number[];
}

export interface FlattenOptions {
  /**
   * Resolve a geometry record for a geomId (typically from the doc's
   * top-level geometry map). When it returns one, the carrier embeds it;
   * otherwise only the id travels.
   */
  geometryRecordFor?: (geomId: string) => Omit<GeometryRefCarrier, 'geomId'> | undefined;
  /** Keep `{ literal }` STEP-quoting markers (internal layer merges only; file snapshots flatten to plain text). */
  preserveLiteralText?: boolean;
}

/** Exactly `{ literal: <text> }`, as `stepString` makes it. */
export function isLiteralText(value: unknown): value is { literal: string } {
  return value !== null && typeof value === 'object' && Object.keys(value).length === 1
    && typeof (value as { literal?: unknown }).literal === 'string';
}

/** Attribute key for one pset property / quantity; `parseV5aKey` says how a set name ending in ":" is written. */
export function structuredAttributeKey(setName: string, name: string): string {
  const written = setName.endsWith(':') ? `::${setName.slice(0, -1)}` : setName;
  return `${V5A_ATTR_PREFIX}${written}::${name}`;
}

/**
 * Fold an entity's structured branches into its flat attribute record.
 * Structured values overwrite same-key flat attributes — the typed
 * branch is the newer write path, so it wins deterministically.
 */
export function flattenStructuredBranches(
  json: {
    attributes: Record<string, unknown>;
    /**
     * Per-entity provenance. Optional so a caller assembling only the
     * structured branches (tests, partial views) need not synthesize an
     * empty record; `entityToJSON` always supplies it.
     */
    meta?: Record<string, unknown>;
  } & StructuredBranchesJSON,
  options: FlattenOptions = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...json.attributes };
  // Every IFCX file writer comes through here. `{ literal }` tells a STEP writer to quote the text (#9876);
  // IFCX file readers take such a value only as plain text (#14568). Internal layer merges keep the marker.
  if (!options.preserveLiteralText) {
    for (const [key, value] of Object.entries(out)) {
      if (key.startsWith(ATTR.PROP_PREFIX) && isLiteralText(value)) out[key] = value.literal;
    }
  }

  for (const [setName, props] of Object.entries(json.psets)) {
    for (const [propName, value] of Object.entries(props)) {
      out[structuredAttributeKey(setName, propName)] = { ...value };
    }
  }
  for (const [setName, qtys] of Object.entries(json.quantities)) {
    for (const [qtyName, value] of Object.entries(qtys)) {
      out[structuredAttributeKey(setName, qtyName)] = value;
    }
  }
  if (json.classifications.length > 0) {
    out[IFCLITE_ATTR.CLASSIFICATIONS] = json.classifications.map((ref) => ({ ...ref }));
  }
  if (json.materials.length > 0) {
    out[IFCLITE_ATTR.MATERIALS] = json.materials.map((mat) => ({ ...mat }));
  }
  if (json.geometryRefs.length > 0) {
    // One ref keeps the legacy scalar wire shape (string or carrier) so
    // single-geometry snapshots stay byte-identical; several refs ride as
    // an ordered list of the same per-ref shapes.
    const entries = json.geometryRefs.map((geomId) => {
      const record = options.geometryRecordFor?.(geomId);
      return record ? ({ geomId, ...record } satisfies GeometryRefCarrier) : geomId;
    });
    out[IFCLITE_ATTR.GEOMETRY_REF] = entries.length === 1 ? entries[0] : entries;
  }

  // Provenance last, and only when there is some: an entity that knows
  // nothing about its own origin emits exactly the bytes it did before
  // this carrier existed, rather than an empty object that every
  // consumer would have to learn to ignore.
  const provenance: Record<string, unknown> = {};
  for (const key of PROVENANCE_META_KEYS) {
    const value = json.meta?.[key];
    if (value !== undefined) provenance[key] = value;
  }
  if (Object.keys(provenance).length > 0) {
    out[IFCLITE_ATTR.META] = provenance;
  }

  return out;
}

export interface InflatedAttributes extends StructuredBranchesJSON {
  /** Shape-gated provenance read off `IFCLITE_ATTR.META` (strings only). */
  meta: Record<string, string>;
  /** Whatever didn't inflate — stays in the flat attributes branch. */
  attributes: Record<string, unknown>;
  geometryRefRecord?: GeometryRefRecord;
  /** Embedded geometry records to recreate in the doc's geometry map, if carried. */
  geometryCarriers: GeometryRefCarrier[];
}

/**
 * Inverse of `flattenStructuredBranches`: split an IFCX attribute
 * record into the flat remainder and the structured branches. Keys
 * whose values don't pass the shape gates stay flat (legacy migrated
 * raw values, foreign data under colliding namespaces).
 */
export function inflateStructuredAttributes(
  attributes: Record<string, unknown>,
): InflatedAttributes {
  const flat: Record<string, unknown> = Object.create(null);
  const psets: Record<string, Record<string, PropertyValue>> = Object.create(null);
  const quantities: Record<string, Record<string, number>> = Object.create(null);
  let classifications: ClassificationRef[] = [];
  let materials: MaterialAssignment[] = [];
  let geometryRefs: string[] = [];
  const geometryCarriers: GeometryRefCarrier[] = [];
  const meta: Record<string, string> = {};

  for (const [key, value] of Object.entries(attributes)) {
    if (key === IFCLITE_ATTR.META) {
      // Shape-gated like every other carrier: a foreign value under this
      // key stays a flat attribute rather than being read as provenance.
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        for (const provKey of PROVENANCE_META_KEYS) {
          const provValue = (value as Record<string, unknown>)[provKey];
          // Strings only. Every provenance field is a string, and a
          // foreign wire is not a reason to widen what lands in the doc
          // — `privacy.ts` writes `null` to mean "redacted", which is
          // the same statement as "absent" once it reaches a reader.
          if (typeof provValue === 'string') meta[provKey] = provValue;
        }
        continue;
      }
      flat[key] = value;
      continue;
    }
    if (key === IFCLITE_ATTR.CLASSIFICATIONS) {
      // `[].every(...)` is vacuously true, so an empty array must be
      // excluded explicitly — otherwise it inflates into an empty
      // structured branch that `flattenStructuredBranches` then never
      // re-emits, silently dropping an explicit "cleared" state.
      if (Array.isArray(value) && value.length > 0 && value.every(isClassificationRefShaped)) {
        classifications = value.map((ref) => ({ ...ref }));
        continue;
      }
      flat[key] = value;
      continue;
    }
    if (key === IFCLITE_ATTR.MATERIALS) {
      // Same empty-array exclusion as classifications above.
      if (Array.isArray(value) && value.length > 0 && value.every(isMaterialAssignmentShaped)) {
        materials = value.map((mat) => ({ ...mat }));
        continue;
      }
      flat[key] = value;
      continue;
    }
    if (key === IFCLITE_ATTR.GEOMETRY_REF) {
      // Scalar (string or carrier) is the single-ref wire shape; a list of
      // the same per-ref shapes carries multi-geometry entities. Anything
      // else stays flat.
      const entries = Array.isArray(value) ? value : [value];
      const ids: string[] = [];
      const carriers: GeometryRefCarrier[] = [];
      let recognized = entries.length > 0;
      for (const entry of entries) {
        if (typeof entry === 'string') {
          ids.push(entry);
        } else if (isGeometryRefCarrierShaped(entry)) {
          ids.push(entry.geomId);
          carriers.push({ ...entry });
        } else {
          recognized = false;
          break;
        }
      }
      if (recognized) {
        geometryRefs = ids;
        geometryCarriers.push(...carriers);
        continue;
      }
      flat[key] = value;
      continue;
    }

    {
      const v5a = parseV5aKey(key);
      if (v5a) {
        const { setName, name } = v5a;
        // Qto_* members are quantities before anything else: a typed
        // record under a quantity set (e.g. written by a draft
        // set_property op) unwraps to its number — otherwise the value
        // would land in psets and compete with later quantity edits on
        // the same wire key. The quantities branch stores plain numbers,
        // so the raw number is the canonical re-flattened shape.
        if (QTO_SET_RE.test(setName)) {
          const candidate = isPropertyValueShaped(value) ? value.value : value;
          if (typeof candidate === 'number' && Number.isFinite(candidate)) {
            (quantities[setName] ??= Object.create(null))[name] = candidate;
            continue;
          }
        }
        if (isPropertyValueShaped(value)) {
          (psets[setName] ??= Object.create(null))[name] = { ...value };
          continue;
        }
        if (typeof value === 'number' && Number.isFinite(value) && !PSET_SET_RE.test(setName)) {
          (quantities[setName] ??= Object.create(null))[name] = value;
          continue;
        }
      }
    }

    flat[key] = value;
  }

  return {
    attributes: flat,
    psets,
    quantities,
    classifications,
    materials,
    geometryRefs,
    geometryRefRecord: geometryRefs.length > 0 ? { geomIds: geometryRefs } : undefined,
    geometryCarriers,
    meta,
  };
}

function isGeometryRefCarrierShaped(value: unknown): value is GeometryRefCarrier {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof (value as Record<string, unknown>).geomId === 'string';
}

/**
 * `FlattenOptions.geometryRecordFor` backed by `doc`'s geometry map.
 * The CRDT version vector is replica bookkeeping and never travels.
 */
export function geometryRecordLookup(
  doc: Y.Doc,
): (geomId: string) => Omit<GeometryRefCarrier, 'geomId'> | undefined {
  return (geomId) => {
    const entry = geometryMap(doc).get(geomId) as Y.Map<unknown> | undefined;
    if (!entry) return undefined;
    const record: Omit<GeometryRefCarrier, 'geomId'> = {};
    const type = entry.get(GEOMETRY_KEY.TYPE);
    if (typeof type === 'string') record.type = type;
    const source = entry.get(GEOMETRY_KEY.SOURCE);
    if (typeof source === 'string') record.source = source;
    const blobHash = entry.get(GEOMETRY_KEY.BLOB_HASH);
    if (typeof blobHash === 'string') record.blobHash = blobHash;
    const params = entry.get(GEOMETRY_KEY.PARAMS);
    if (params instanceof Y.Map && params.size > 0) {
      const plain: Record<string, unknown> = {};
      for (const [k, v] of params.entries()) plain[k] = v;
      record.params = plain;
    }
    const bbox = entry.get(GEOMETRY_KEY.BBOX);
    if (Array.isArray(bbox)) record.bbox = bbox as number[];
    return record;
  };
}
