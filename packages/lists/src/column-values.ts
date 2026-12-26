/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { roundedPropertyValue, type Property, type QuantitySet, type Quantity } from '@ifc-lite/data';
import { parsePropertyValue } from '@ifc-lite/encoding';
import { compileNameMatcher } from './name-pattern.js';
import { extractGeometryColumnValue } from './geometry-column.js';
import { openingDimensionQuantity } from './opening-dimension.js';
import { getAttributeValue } from './entity-attributes.js';
import { classificationRefsInSystem } from './classification-system.js';
import type { ListDataProvider, ListPropertySet, CellValue, ColumnDefinition } from './types.js';

/** Per-column derived unit metadata, keyed by column index (see `executeList`). */
export interface ColumnMeta {
  quantityType?: number;
  dataType?: string;
}

/**
 * `zone` column/condition modes that carry a VOLUME rather than a name.
 *
 * The basis is IN THE MODE NAME, not in a tooltip: a list cell is one number
 * and a zone volume derived from a net wall is not comparable to one derived
 * from a gross wall (the convention #2199 settled and #2508 adopts). These
 * report the `mesh` basis — the as-built geometry, after opening cuts — which
 * is the only basis whose split is measured rather than inferred. The declared
 * net / gross breakdowns live in the properties panel, where there is room to
 * show all of them side by side.
 *
 * Lower-cased here so the engine, the unit tagging below and the picker cannot
 * drift on capitalisation.
 */
export const ZONE_MODE_VOLUME = 'volume (mesh)';
export const ZONE_MODE_BREAKDOWN = 'volume breakdown (mesh)';

/** `QuantityType.Volume` — spelled out rather than importing `@ifc-lite/data`
 *  into the engine for one number. */
const VOLUME_QUANTITY_TYPE = 2;

/** True when a `zone` column's mode makes its cells volumes, so the shared
 *  per-column unit resolver converts and labels them like any other declared
 *  volume (issue #1573's single-target normalization). */
export function isZoneVolumeMode(mode: string | undefined): boolean {
  return (mode ?? '').toLowerCase() === ZONE_MODE_VOLUME;
}

/**
 * Resolve a `zone` column/condition (issue #1810): `zoneSetId` identifies
 * which zone set (durable id, not display name — sets can be renamed);
 * `mode` selects `Zone` (default — the zone name, or every straddled zone's
 * name joined when the element crosses a boundary) or `Straddles` (boolean),
 * matched case-insensitively like `spatial`'s level selector. `null` when the
 * provider has no zone data (no zones defined, or this element was never
 * classified).
 */
export function getZoneValue(
  entityId: number,
  zoneSetId: string,
  mode: string,
  provider: ListDataProvider,
): CellValue {
  const normalized = mode.toLowerCase();
  // The two volume modes (#2508) resolve against the apportionment cache, not
  // the classification, and are `null` until the user asks for one — so adding
  // the column never triggers a model-wide clip.
  if (normalized === ZONE_MODE_VOLUME || normalized === ZONE_MODE_BREAKDOWN) {
    const split = provider.getZoneVolumeShares?.(entityId, zoneSetId);
    if (!split) return null;
    if (normalized === ZONE_MODE_VOLUME) return split.homeValue;
    if (split.shares.length === 0) return null;
    return split.shares.map((s) => `${s.zoneName}: ${s.value}`).join(', ');
  }
  const assignment = provider.getZoneAssignment?.(entityId, zoneSetId);
  if (!assignment) return null;
  if (normalized === 'straddles') return assignment.straddles;
  if (assignment.straddles && assignment.touchedZoneNames.length > 0) {
    return uniqueJoin(assignment.touchedZoneNames);
  }
  return assignment.zoneName;
}

/**
 * Resolve a `spatial` column/condition to a spatial-container name at the
 * requested level. `propertyName` selects the level, matched
 * CASE-INSENSITIVELY so a hand-edited / imported list with `container` resolves
 * the Container level rather than silently falling through. An empty or
 * genuinely unrecognised level still falls back to `Storey`, so level-less
 * lists authored before the level existed keep resolving the storey name.
 * `Container` is the element's IMMEDIATE container (nearest
 * IfcRelContainedInSpatialStructure parent, any level); `Project` is constant
 * per model.
 */
export function getSpatialValue(
  entityId: number,
  level: string,
  provider: ListDataProvider,
): CellValue {
  switch (level.toLowerCase()) {
    case 'container':
      return provider.getContainerName?.(entityId) || null;
    case 'building':
      return provider.getBuildingName?.(entityId) || null;
    case 'site':
      return provider.getSiteName?.(entityId) || null;
    case 'project':
      return provider.getProjectName?.() || null;
    case 'storey':
    default:
      return provider.getStoreyName?.(entityId) || null;
  }
}

// ============================================================================
// Column Value Extraction
// ============================================================================

type RowSets<T> = (name: string) => T[];
type ColumnSetReader<T> = (entityId: number) => RowSets<T>;

/** At wider selections, reading the entity's sets once costs less than probing each name. */
export const MAX_NAMED_SET_READ_NAMES = 4;

// Let the existing matcher handle all slash-prefixed selectors, including
// malformed patterns whose warning is emitted when first evaluated.
const canReadNamedSet = (name: string) => !name.startsWith('/');

function columnSetReader<T>(
  columns: ColumnDefinition[],
  source: 'property' | 'quantity',
  readAll: (id: number) => T[],
  readNamed: ((id: number, name: string) => T[] | undefined) | undefined,
): ColumnSetReader<T> | undefined {
  const names = new Set(columns.filter(column => column.source === source).map(column => column.psetName ?? ''));
  if (names.size === 0) return undefined;
  // Once many names are requested, visiting each candidate for each name can
  // cost more than decoding the entity's sets in a single pass.
  if (!readNamed || names.size > MAX_NAMED_SET_READ_NAMES) return id => {
    const sets = readAll(id);
    return () => sets;
  };
  return id => {
    const sets = new Map<string, T[]>();
    for (const name of names) {
      const found = readNamed(id, name);
      if (found === undefined) {
        const all = readAll(id);
        return () => all;
      }
      sets.set(name, found);
    }
    return name => sets.get(name) ?? [];
  };
}

export function columnSetReaders(columns: ColumnDefinition[], provider: ListDataProvider, materialLayers: boolean) {
  const plain = (provider.getPropertySetsByName || provider.getQuantitySetsByName)
    && columns.every(column => (column.source !== 'property' && column.source !== 'quantity') || canReadNamedSet(column.psetName ?? ''));
  return {
    properties: columnSetReader<ListPropertySet>(columns, 'property', id => provider.getPropertySets(id),
      plain && provider.getPropertySetsByName ? (id, name) => provider.getPropertySetsByName!(id, name) : undefined),
    quantities: materialLayers ? undefined : columnSetReader(columns, 'quantity', id => provider.getQuantitySets(id),
      plain && provider.getQuantitySetsByName ? (id, name) => provider.getQuantitySetsByName!(id, name) : undefined),
  };
}

export function extractColumnValues(
  columns: ColumnDefinition[],
  entityId: number,
  provider: ListDataProvider,
  columnMeta: ColumnMeta[],
  setReaders: ReturnType<typeof columnSetReaders>,
  materialLayers: boolean,
): CellValue[] {
  const psets = setReaders.properties?.(entityId);
  const qsets = setReaders.quantities?.(entityId);

  // Type-inherited sets are fetched lazily — only when an instance-level lookup
  // misses — so the common case (property lives on the instance) never pays for
  // resolving the element's IfcTypeProduct. Cached per entity across columns.
  let typePsets: ListPropertySet[] | undefined;
  let typeQsets: QuantitySet[] | undefined;
  const getTypePsets = (): ListPropertySet[] => {
    if (typePsets === undefined) typePsets = provider.getTypePropertySets?.(entityId) ?? [];
    return typePsets;
  };
  const getTypeQsets = (): QuantitySet[] => {
    if (typeQsets === undefined) typeQsets = provider.getTypeQuantitySets?.(entityId) ?? [];
    return typeQsets;
  };

  const values: CellValue[] = new Array(columns.length);
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    switch (col.source) {
      case 'attribute': values[i] = getAttributeValue(entityId, col.propertyName, provider); break;
      case 'property': {
        // Automatic Type fallback (issue #1745): instance psets win; only when
        // the instance has no matching property do we consult the type's.
        let prop = findPropertyEntry(psets?.(col.psetName ?? '') ?? [], col.psetName ?? '', col.propertyName);
        if (!prop) prop = findPropertyEntry(getTypePsets(), col.psetName ?? '', col.propertyName);
        values[i] = prop ? resolvePropertyValue(roundedPropertyValue(prop)) : null;
        if (prop?.dataType && columnMeta[i].dataType === undefined) columnMeta[i].dataType = prop.dataType;
        break;
      }
      case 'quantity': {
        if (materialLayers) { values[i] = null; break; }
        let quant = findQuantityEntry(qsets?.(col.psetName ?? '') ?? [], col.psetName ?? '', col.propertyName);
        if (!quant) quant = findQuantityEntry(getTypeQsets(), col.psetName ?? '', col.propertyName) ?? openingDimensionQuantity(entityId, col.psetName ?? '', col.propertyName, provider);
        values[i] = quant ? formatQuantityValue(quant) : null;
        if (quant && columnMeta[i].quantityType === undefined) columnMeta[i].quantityType = quant.type;
        break;
      }
      case 'material': {
        if (materialLayers) { values[i] = null; break; }
        const names = provider.getMaterialNames?.(entityId) ?? [];
        values[i] = names.length > 0 ? uniqueJoin(names) : null;
        break;
      }
      case 'classification': {
        const refs = classificationRefsInSystem(provider.getClassifications?.(entityId) ?? [], col.psetName);
        const codes = refs.map(r => r.code || r.name || '').filter(s => s.length > 0);
        values[i] = codes.length > 0 ? uniqueJoin(codes) : null;
        break;
      }
      case 'spatial': values[i] = getSpatialValue(entityId, col.propertyName, provider); break;
      case 'model': values[i] = provider.getModelName?.() || null; break;
      case 'zone':
        values[i] = getZoneValue(entityId, col.psetName ?? '', col.propertyName, provider);
        if (isZoneVolumeMode(col.propertyName) && columnMeta[i].quantityType === undefined) {
          columnMeta[i].quantityType = VOLUME_QUANTITY_TYPE;
        }
        break;
      case 'geometry':
        values[i] = extractGeometryColumnValue(entityId, col.propertyName, provider, columnMeta[i]);
        break;
      case 'customGrouping': values[i] = provider.getCustomGroup?.(entityId, { id: col.psetName, name: col.propertyName }) ?? null; break;
      default:
        values[i] = null;
    }
  }
  return values;
}

/** Join a list of strings into a single cell value, de-duplicated and
 *  order-preserving (an element can repeat a material across layers). */
function uniqueJoin(values: string[]): string {
  return Array.from(new Set(values)).join(', ');
}

// ============================================================================
// Value Accessors
// ============================================================================

export function getPropertyValue(
  entityId: number,
  psetName: string,
  propName: string,
  provider: ListDataProvider,
): CellValue {
  const sets = (canReadNamedSet(psetName) && provider.getPropertySetsByName?.(entityId, psetName))
    || provider.getPropertySets(entityId);
  const prop = findPropertyEntry(sets, psetName, propName)
    // Type fallback (issue #1745) so conditions filter on type-inherited values too.
    ?? findPropertyEntry(provider.getTypePropertySets?.(entityId) ?? [], psetName, propName);
  return prop ? resolvePropertyValue(roundedPropertyValue(prop)) : null;
}

export function getQuantityValue(
  entityId: number,
  qsetName: string,
  quantName: string,
  provider: ListDataProvider,
): CellValue {
  const sets = (canReadNamedSet(qsetName) && provider.getQuantitySetsByName?.(entityId, qsetName))
    || provider.getQuantitySets(entityId);
  const quant = findQuantityEntry(sets, qsetName, quantName)
    ?? findQuantityEntry(provider.getTypeQuantitySets?.(entityId) ?? [], qsetName, quantName) ?? openingDimensionQuantity(entityId, qsetName, quantName, provider);
  return quant ? formatQuantityValue(quant) : null;
}

/** Find the raw matching property entry (name + value + dataType), so
 *  callers that need the measure `dataType` (issue #1573) don't have to
 *  re-walk the sets. */
function findPropertyEntry(psets: ListPropertySet[], psetName: string, propName: string): Property | undefined {
  // Set and property names support Bonsai-style `/regex/` patterns, so one
  // column can pull a value from several psets at once (issue #1591); a plain
  // name stays an exact match.
  const matchSet = compileNameMatcher(psetName);
  const matchProp = compileNameMatcher(propName);
  for (const pset of psets) {
    if (matchSet(pset.name)) {
      for (const prop of pset.properties) {
        if (matchProp(prop.name)) return prop;
      }
    }
  }
  return undefined;
}

/**
 * Resolve a stored IFC property value to a clean display value.
 * Handles typed arrays [IFCTYPE, value], boolean enums (.T./.F./.U.), etc.
 *
 * NOT STEP decoding: the value arrives already decoded from the parse boundary,
 * and `parsePropertyValue` deliberately does not decode a second time (that
 * collapses `\\` twice — see its own note).
 */
function resolvePropertyValue(value: unknown): CellValue {
  if (value === null || value === undefined) return null;

  const parsed = parsePropertyValue(value);
  const display = parsed.displayValue;

  // Return null for em-dash (null indicator)
  if (display === '\u2014') return null;

  // Try to preserve numeric values for sorting
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return display; // "True"/"False"

  // For typed values like [IFCREAL, 5.3], check if the resolved value is numeric
  if (Array.isArray(value) && value.length === 2 && typeof value[1] === 'number') {
    return value[1];
  }

  return display;
}

/** Find the raw matching quantity entry (name + value + type), so callers
 *  that need the `QuantityType` (issue #1573) don't have to re-walk the
 *  sets. */
function findQuantityEntry(qsets: QuantitySet[], qsetName: string, quantName: string): Quantity | undefined {
  // Qset and quantity names support `/regex/` patterns too (see findPropertyEntry).
  const matchSet = compileNameMatcher(qsetName);
  const matchQuant = compileNameMatcher(quantName);
  for (const qset of qsets) {
    if (matchSet(qset.name)) {
      for (const quant of qset.quantities) {
        if (matchQuant(quant.name)) return quant;
      }
    }
  }
  return undefined;
}

function formatQuantityValue({ value, explicitUnit, explicitUnitUnresolved }: Quantity): CellValue {
  // A non-finite value has no number to show.
  if (!Number.isFinite(value)) return null;
  // A number whose own Unit has no place in the column is text, so that no sum or sort takes it for one (#14926).
  if (explicitUnitUnresolved) return explicitUnit ? `${value} ${explicitUnit} ?` : `${value} ?`;
  // Otherwise the raw number, to preserve numeric sorting (display formatting is the UI's).
  return value;
}
