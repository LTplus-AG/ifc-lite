/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "What changed" detail for a single compare entry (issue #924).
 *
 * The diff engine classifies (added / modified / deleted) and says *which
 * signals* changed (`changeKinds`), but not *what*. This computes the
 * human-readable per-field delta lazily on selection — it re-extracts both
 * revisions of the entity from their `IfcDataStore`s and walks attributes +
 * property sets + resolved materials, plus a geometry summary (box-centre move
 * / bbox reshape, or a composed-placement move for a geometry-less product —
 * `geometrySummary.ts`). Kept out of the engine result so a 100k-entity diff
 * stays cheap; only the selected element is described.
 */

import type { DiffEntry } from '@ifc-lite/diff';
import { RelationshipType } from '@ifc-lite/data';
import {
  extractAllEntityAttributes,
  extractAllMaterialsOnDemand,
  extractClassificationsOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { lensMaterialNames } from '@ifc-lite/rules';
import { getViewerState } from '@/store/viewerStoreHandle';
import type { FederatedModel } from '../../store/types.js';
import type { CompareRef } from './buildFingerprints.js';
import { changedTexts, displayValue, propertyField, quantityField, sameCompared, type ComparedField } from './comparedField.js';
import { classificationLabel } from '../lens-classification-labels.js';
import { projectUnitsByEntity } from '../units/entity-owner-units.js';
import { isGeometricDataName } from './geometricData.js';
import { compareProperties, compareQuantities } from './comparePropertySets.js';
import {
  fromEntityAabb,
  meshBounds,
  placementMoveSummary,
  summarizeElementChange,
  type GeometrySummary,
  type WorldAabb,
} from './geometrySummary.js';
import { totalYupOffset } from '../geo/coordinate-frame.js';
import { storedFlatWorldBox } from '../geometry-backing/stored-flat-evidence.js';

/** One changed/added/removed field between the A and B revisions. */
export interface FieldDelta {
  /** `attribute` = root attribute (Name/Description/…); `property` = Pset member;
   *  `quantity` = quantity-set member (Volume/Area/Length/…). */
  category: 'attribute' | 'property' | 'quantity';
  /** Property-/quantity-set name (undefined for root attributes). */
  group?: string;
  name: string;
  /** Display value in A (undefined = absent in A → added in B). */
  before?: string;
  /** Display value in B (undefined = absent in B → removed). */
  after?: string;
  kind: 'changed' | 'added' | 'removed';
}

export interface ChangeDetail {
  /** Non-geometric attribute/property changes (the "Data" story). */
  data: FieldDelta[];
  /** Geometry move/reshape summary, or null when geometry didn't change. */
  geometry: GeometrySummary | null;
  /** True when `data` is empty but the data hash still flagged a change —
   *  i.e. the only data difference was geometric (placement/quantity) and is
   *  intentionally not shown as data. */
  dataOnlyGeometric: boolean;
}

/** The bare enum token IFC emits when a `PredefinedType` (or other enum) is set
 *  to a custom value. On its own it is meaningless; the real label lives in a
 *  companion attribute. */
const USER_DEFINED_TOKEN = 'USERDEFINED';

/**
 * Display a value, expanding the bare {@link USER_DEFINED_TOKEN} enum token with
 * its companion qualifier so Version Compare shows e.g. `USERDEFINED (origin)`
 * instead of a meaningless `USERDEFINED` (#1401). `companion` is the resolved
 * user-defined label for the *same* revision (ObjectType on occurrences,
 * ElementType on type objects); a missing or self-referential companion leaves
 * the token unqualified. The raw {@link displayValue} (and the equality checks
 * {@link sameValue} and {@link sameCompared}) are untouched; only the
 * presentation string gains the qualifier.
 */
function displayEnumValue(value: unknown, companion: string | undefined): string {
  const display = displayValue(value);
  if (display !== USER_DEFINED_TOKEN || !companion || companion === display) return display;
  return `${display} (${companion})`;
}

/** A property or quantity as its row shows it: one that is compared as 0, such as -1e-17, reads 0 and not with its digits. */
function displayField({ value, zero }: ComparedField, companion: string | undefined): string {
  return zero && typeof value === 'number' && Number(value.toFixed(4)) === 0 ? '0' : displayEnumValue(value, companion);
}

/** The user-defined qualifier for one revision: `ObjectType` on occurrences or
 *  `ElementType` on type objects. Both already sit in the extracted attribute
 *  map (via {@link extractAllEntityAttributes} / `getObjectType`), so a
 *  `PredefinedType` that reads `USERDEFINED` can borrow the real label from
 *  here (#1401). */
function userDefinedCompanion(data: ExtractedData): string | undefined {
  const raw = data.attributes.get('ObjectType') ?? data.attributes.get('ElementType');
  if (raw == null) return undefined;
  const label = displayValue(raw);
  return label && label !== '∅' ? label : undefined;
}

/** Are two attribute values equal for display purposes (stable, type-loose). */
function sameValue(a: unknown, b: unknown): boolean {
  return displayValue(a) === displayValue(b);
}

interface ExtractedData {
  attributes: Map<string, unknown>;
  properties: FieldMap;
  quantities: FieldMap;
}

/** Set and member name -> its values: a set can hold one name twice, and an element two sets of one name. */
type FieldMap = Map<string, ComparedField[]>;

function addField(map: FieldMap, field: ComparedField): void {
  const key = JSON.stringify([field.group, field.name]);
  const fields = map.get(key);
  if (fields) fields.push(field);
  else map.set(key, [field]);
}

function extractData(store: IfcDataStore, localId: number): ExtractedData {
  const units = projectUnitsByEntity(store)(localId);
  const attributes = new Map<string, unknown>();
  attributes.set('Name', store.entities.getName(localId) || undefined);
  attributes.set('Description', store.entities.getDescription(localId) || undefined);
  attributes.set('ObjectType', store.entities.getObjectType(localId) || undefined);
  for (const attr of extractAllEntityAttributes(store, localId)) {
    // Skip GlobalId (identity, never a "change") + any geometric/placement attr.
    if (attr.name === 'GlobalId') continue;
    if (isGeometricDataName(attr.name)) continue;
    if (attr.value == null || attr.value === '') continue;
    // A number to 4 decimals, as noise is no change. `|| 0` turns -0 into 0.
    attributes.set(attr.name, typeof attr.value === 'number' ? Number(attr.value.toFixed(4)) || 0 : attr.value);
  }

  const properties: FieldMap = new Map();
  for (const set of compareProperties(store, localId)) {
    for (const prop of set.properties) {
      if (isGeometricDataName(prop.name) || isGeometricDataName(set.name)) continue;
      addField(properties, propertyField(set.name, prop, units, store));
    }
  }

  // Quantities mirror the data fingerprint (buildFingerprints.ts) so an added /
  // removed / edited quantity surfaces here as a concrete field delta (#1198).
  const quantities: FieldMap = new Map();
  for (const set of compareQuantities(store, localId)) {
    if (isGeometricDataName(set.name)) continue;
    for (const qty of set.quantities) {
      if (isGeometricDataName(qty.name)) continue;
      addField(quantities, quantityField(set.name, qty, units));
    }
  }
  return { attributes, properties, quantities };
}

function diffData(a: ExtractedData, b: ExtractedData): FieldDelta[] {
  const out: FieldDelta[] = [];

  // Per-revision qualifier for any value that resolves to the bare USERDEFINED
  // enum token (#1401). Appended only to the display string, never the
  // comparison key (sameValue stays on the raw value).
  const aCompanion = userDefinedCompanion(a);
  const bCompanion = userDefinedCompanion(b);

  // Root attributes
  const attrNames = new Set([...a.attributes.keys(), ...b.attributes.keys()]);
  for (const name of attrNames) {
    const av = a.attributes.get(name);
    const bv = b.attributes.get(name);
    if (av == null && bv == null) continue;
    if (av != null && bv != null) {
      if (!sameValue(av, bv)) out.push({ category: 'attribute', name, before: displayEnumValue(av, aCompanion), after: displayEnumValue(bv, bCompanion), kind: 'changed' });
    } else if (bv != null) {
      out.push({ category: 'attribute', name, after: displayEnumValue(bv, bCompanion), kind: 'added' });
    } else {
      out.push({ category: 'attribute', name, before: displayEnumValue(av, aCompanion), kind: 'removed' });
    }
  }

  // Grouped property-set + quantity-set members (same added/removed/changed
  // logic; quantities are surfaced for #1198).
  diffFieldMap(a.properties, b.properties, 'property', out, aCompanion, bCompanion);
  diffFieldMap(a.quantities, b.quantities, 'quantity', out, aCompanion, bCompanion);

  // Attributes first, then properties, then quantities; alphabetical within.
  const rank: Record<FieldDelta['category'], number> = { attribute: 0, property: 1, quantity: 2 };
  return out.sort((x, y) =>
    rank[x.category] - rank[y.category] ||
    (x.group ?? '').localeCompare(y.group ?? '') ||
    x.name.localeCompare(y.name),
  );
}

/** Emit added/removed/changed deltas for one keyed field map (properties or
 *  quantities) into `out`. `aCompanion` / `bCompanion` qualify a bare
 *  USERDEFINED enum value (a custom property enum) with the element's
 *  user-defined label for display only (#1401); they never fire for quantities
 *  (numeric) and never change the comparison key. */
function diffFieldMap(
  a: FieldMap,
  b: FieldMap,
  category: 'property' | 'quantity',
  out: FieldDelta[],
  aCompanion?: string,
  bCompanion?: string,
): void {
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const key of keys) {
    // Of several values with one name, the equal ones belong together, whatever their order. The rest are paired in order.
    const right = [...(b.get(key) ?? [])];
    const left = (a.get(key) ?? []).filter((field) => {
      const same = right.findIndex((other) => sameCompared(field, other));
      if (same >= 0) right.splice(same, 1);
      return same < 0;
    });
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const af = left[i];
      const bf = right[i];
      const { group, name } = (af ?? bf)!;
      if (af && bf) {
        const [before, after] = changedTexts(af, bf, (field) => displayField(field, field === af ? aCompanion : bCompanion));
        out.push({ category, group, name, before, after, kind: 'changed' });
      } else if (bf) {
        out.push({ category, group, name, after: displayField(bf, bCompanion), kind: 'added' });
      } else if (af) {
        out.push({ category, group, name, before: displayField(af, aCompanion), kind: 'removed' });
      }
    }
  }
}

/** The assigned types (DefinesByType) by name and class, as the data fingerprint has them. It ignores their GlobalIds. */
function assignedTypes(store: IfcDataStore, localId: number): Array<{ name: string; type: string }> {
  return store.relationships.getRelated(localId, RelationshipType.DefinesByType, 'inverse')
    .map((typeId) => ({ name: store.entities.getName(typeId), type: store.entities.getTypeName(typeId) }));
}

/** A row for the assigned types: by name, and with the class where the names are the same. Without a name, the class stands alone. */
function addTypeRow(out: FieldDelta[], a: ReturnType<typeof assignedTypes>, b: ReturnType<typeof assignedTypes>): void {
  const names = (types: typeof a) => types.map(({ name, type }) => name || type);
  const full = (types: typeof a) => types.map(({ name, type }) => (name ? `${name} (${type})` : type));
  if (!addLabelRow(out, 'Type assignment', names(a), names(b))) addLabelRow(out, 'Type assignment', full(a), full(b));
}

/**
 * The element's resolved material names.
 *
 * Mirrors the `materials` slice of the data fingerprint
 * (`buildFingerprints.ts`) so the panel explains exactly the thing that moved
 * the hash.
 */
function materialLabels(store: IfcDataStore, localId: number): string[] {
  return extractAllMaterialsOnDemand(store, localId).flatMap(lensMaterialNames);
}

/** The element's classifications, without blank ones like in the data fingerprint. */
function classificationLabels(store: IfcDataStore, localId: number): string[] {
  return extractClassificationsOnDemand(store, localId).map(classificationLabel).filter(Boolean);
}

/**
 * A row for labels that differ, whatever their order, as the fingerprint sorts them too. They are compared one by one: a
 * label can hold a comma, so 'A' and 'B' can read like the single label 'A, B'. Then each one stands in quotes.
 * Returns whether they differ.
 */
function addLabelRow(out: FieldDelta[], name: string, a: readonly string[], b: readonly string[]): boolean {
  const quoted = (labels: readonly string[]) => labels.map((label) => JSON.stringify(label)).join(', ');
  const before = [...a].sort(), after = [...b].sort();
  if (quoted(before) === quoted(after)) return false;
  const plain = (labels: readonly string[]) => labels.join(', ');
  const text = plain(before) === plain(after) ? quoted : plain;
  const kind = a.length && b.length ? 'changed' : b.length ? 'added' : 'removed';
  out.push({ category: 'attribute', name, before: a.length ? text(before) : undefined, after: b.length ? text(after) : undefined, kind });
  return true;
}

/** An element's absolute box: from its meshes, or from the stored copy a reopened model left them in (#14770). */
function elementWorldBox(model: FederatedModel | undefined, ref: CompareRef): WorldAabb | null {
  if (!model?.geometryResult) return null;
  const own = meshBounds(model.geometryResult.meshes, ref.globalId, totalYupOffset(model.geometryResult.coordinateInfo));
  const stored = own ? undefined : storedFlatWorldBox(getViewerState(), model.id, ref.globalId);
  return stored ? fromEntityAabb(stored) : own;
}

function geometrySummary(
  a: FederatedModel | undefined,
  aRef: CompareRef,
  b: FederatedModel | undefined,
  bRef: CompareRef,
): GeometrySummary | null {
  // Each side folds its OWN model's render-to-world shift: the two revisions
  // may have chosen different RTC offsets, and a side that lost its wasm box
  // to the NaN drop must land in the same absolute frame as a side that kept
  // it (#2659).
  const ba = elementWorldBox(a, aRef);
  const bb = elementWorldBox(b, bRef);
  // No boxes to compare. For a pair that is geometry-less on BOTH sides (the
  // summary checks `ref.meshed` — missing boxes alone also describe a
  // GPU-instanced entity, which must stay on the box path), the geometry
  // signal came from the composed world placement (`buildFingerprints.ts`).
  // Describe THAT, rather than falling through to the box comparison, which has nothing to compare.
  if (!ba && !bb) {
    const placement = placementMoveSummary(a, aRef, b, bRef);
    if (placement) return placement;
    // Both sides are the recorded-geometry-less case
    // (`ref.meshed === false` on BOTH — `placementMoveSummary` re-checks this
    // itself) and the placement composition abstained (unreadable chain,
    // cycle, missing store). There is no box AND no trustworthy placement
    // delta, so there is no summary at all.
    if (aRef.meshed === false && bRef.meshed === false) return null;
  }
  return summarizeElementChange(ba, aRef, bb, bRef);
}


/**
 * Describe what changed for one `modified` compare entry. Returns null for
 * non-modified entries (added/deleted/unchanged have no A↔B field delta).
 */
export function describeChange(
  entry: DiffEntry<CompareRef>,
  models: ReadonlyMap<string, FederatedModel>,
): ChangeDetail | null {
  if (entry.state !== 'modified' || !entry.base || !entry.head) return null;
  const aRef = entry.base.ref;
  const bRef = entry.head.ref;
  const aStore = models.get(aRef.modelId)?.ifcDataStore;
  const bStore = models.get(bRef.modelId)?.ifcDataStore;

  // Only describe data when the data signal is in scope — `changeKinds` is
  // already scope-filtered by the engine, so a Geometry-scope diff shows the
  // move only (no data), and vice versa. This keeps the detail panel as cleanly
  // separated as the list badges.
  const data: FieldDelta[] = [];
  if (entry.changeKinds.includes('data')) {
    // IFC type change (the engine counts a type flip as a data change).
    if (entry.base.ifcType !== entry.head.ifcType) {
      data.push({ category: 'attribute', name: 'Type', before: entry.base.ifcType, after: entry.head.ifcType, kind: 'changed' });
    }
    if (aStore && bStore) {
      data.push(...diffData(extractData(aStore, aRef.localId), extractData(bStore, bRef.localId)));
      // These three are in the data fingerprint, so a change of one has to be explained.
      addTypeRow(data, assignedTypes(aStore, aRef.localId), assignedTypes(bStore, bRef.localId));
      // Compared as resolved NAMES, so a re-save that only renumbered the `IfcMaterial` produces no row.
      addLabelRow(data, 'Material', materialLabels(aStore, aRef.localId), materialLabels(bStore, bRef.localId));
      addLabelRow(data, 'Classification', classificationLabels(aStore, aRef.localId), classificationLabels(bStore, bRef.localId));
    }
  }

  // A spatial re-parenting (#5214) is its own change kind: the element moved to
  // another storey, space or building with no attribute or geometry change.
  // Without this row the panel rendered nothing for an entry the list badges
  // as modified (#5309).
  if (entry.changeKinds.includes('container')) {
    data.push({
      category: 'attribute',
      name: 'Spatial container',
      before: entry.base.container,
      after: entry.head.container,
      kind: 'changed',
    });
  }

  const geometry = entry.changeKinds.includes('geometry')
    ? geometrySummary(models.get(aRef.modelId), aRef, models.get(bRef.modelId), bRef)
    : null;

  const dataOnlyGeometric = entry.changeKinds.includes('data') && data.length === 0;

  return { data, geometry, dataOnlyGeometric };
}
