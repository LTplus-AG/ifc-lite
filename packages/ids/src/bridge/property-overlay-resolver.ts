/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { type IfcDataStore } from '@ifc-lite/parser';

import type { PropertySetInfo } from '../types.js';

import { fromSi, isIdentity, toSi } from './measure-conversion.js';
import { ordinaryViewGroupOf } from './compose-property-sets.js';
import { isPredefinedProperty } from './predefined-property-sets.js';
import { collectAllPropertySets } from './properties.js';
import { copyOwnUnit, ownUnitOf } from './project-property.js';
import {
  ownUnitConversionFor,
  resolveEntityMeasureScales,
  toBaseSI,
  toRaw,
  type EntityMeasureScales,
} from './units.js';

/**
 * One pending, in-memory correction to a property value, applied on top
 * of the canonical (parsed) projection without re-exporting the model.
 * Mirrors the viewer's `MutablePropertyView` mutation shape without a
 * dependency on `@ifc-lite/mutations` — callers (the viewer) adapt their
 * mutation view's per-entity mutation list into this shape.
 */
export interface PropertyOverride {
  /** Property set name, exactly as written (case-sensitive). */
  psetName: string;
  /** Property name, exactly as written (case-sensitive). */
  propName: string;
  /** The corrected value, or `null`/`deleted` to remove the property. */
  value: string | number | boolean | null;
  /** True when the property was deleted rather than set. */
  deleted?: boolean;
  /**
   * The IFC measure dataType (e.g. `"IFCLENGTHMEASURE"`) `value` was
   * scaled against at WRITE time. Only consulted when this override
   * targets a property that doesn't already exist (below): the
   * existing-entry branch always prefers the entity's OWN stored
   * `dataType`, since that is authoritative over whatever the caller
   * happened to pass. Absent/undefined behaves exactly as before — no
   * scale applied, value spliced in as-is.
   */
  dataType?: string;
}

/**
 * Resolves the pending property overrides for one entity, or `undefined`
 * when the entity has none. Called on every property read, so it must be
 * cheap (an O(1)/O(mutations-for-entity) map lookup, not a scan).
 */
export type PropertyOverlayResolver = (expressId: number) => PropertyOverride[] | undefined;

/**
 * Property sets for `expressId`, with any pending overlay writes applied
 * on top of the canonical (parsed) result. The canonical projection stays
 * the single source of truth for pset unwrapping/merging — the overlay
 * only patches the specific properties it names, so an entity with no
 * overrides sees byte-identical output to the no-overlay path, and an
 * entity WITH overrides keeps every other property untouched.
 *
 * An override's OWN value, however, does still go through unit
 * conversion here (`toBaseSI` below, keyed off the same
 * `resolveEntityMeasureScales` the canonical projection uses): a
 * `PropertyOverride.value` is written in the model's raw storage frame
 * (mirroring `MutablePropertyView.setProperty`), the same frame the
 * canonical projection's OWN properties start in before
 * `projectProperty` scales them — so splicing it in unconverted would
 * leave it in the wrong unit frame relative to its neighbours.
 *
 * Pset/property name matching here is deliberately CASE-INSENSITIVE, to
 * match `getPropertyValue`/`getPropertySets` in ./data-accessor.ts (both
 * compare via `.toLowerCase()`, to tolerate real-world IFC files with
 * inconsistent Pset/property-name casing). An exact-case `find`/`findIndex`
 * here would silently miss a base property whose stored name differs only
 * in case from the override's target: the override would land as a NEW,
 * separately-cased property instead of replacing the existing one, and
 * `getPropertyValue`'s case-insensitive scan would then return the OLD,
 * uncorrected entry (it iterates in array order and the untouched base
 * property comes first) — a correction that reads back as applied through
 * this same accessor (case-insensitively) yet never becomes visible to a
 * re-run of IDS validation through the very same accessor. Matching
 * case-insensitively here, and preserving each existing entry's own
 * stored casing on update, keeps this merge and the read path that
 * consumes it in agreement.
 */
export function resolveEffectivePropertySets(
  store: IfcDataStore,
  expressId: number,
  propertyOverlay: PropertyOverlayResolver | undefined
): PropertySetInfo[] {
  const overrides = propertyOverlay?.(expressId);
  if (!overrides || overrides.length === 0) return collectAllPropertySets(store, expressId);
  // The entries a correction writes with no unit, and below their copies: an
  // override of one is read in the project unit (#7542, `existingToBaseSI`).
  const writtenWithoutUnit = new Set<object>();
  const base = collectAllPropertySets(store, expressId, writtenWithoutUnit);

  // Deep-clone only what we might mutate (psets/properties arrays), so the
  // base projection's cached/shared objects are never touched.
  const viewGroupByCopy = new WeakMap<PropertySetInfo, symbol>();
  const predefinedPropCopy = new WeakSet<object>();
  const result = base.map((pset) => {
    const copySet: PropertySetInfo = {
      ...pset,
      properties: pset.properties.map((p) => {
        const copy = { ...p };
        copyOwnUnit(p, copy);
        if (writtenWithoutUnit.has(p)) writtenWithoutUnit.add(copy);
        if (isPredefinedProperty(p)) predefinedPropCopy.add(copy);
        return copy;
      }),
    };
    const group = ordinaryViewGroupOf(pset);
    if (group) viewGroupByCopy.set(copySet, group);
    return copySet;
  });

  // The overlay's raw values (a `PropertyOverride.value` mirrors whatever
  // was written through `MutablePropertyView.setProperty`, e.g. an IDS
  // correction — see property-overlay-resolver.ts's own module doc) live
  // in the SAME raw, author-unit frame `base`'s own properties started in
  // BEFORE `projectProperty` (properties.ts) ran them through
  // `applyUnitConversion`. Splicing an override in unconverted would leave
  // it in the wrong frame relative to every other property in the same
  // pset — under a `MILLI` project, a raw `0.9` reads as `0.9` base-SI
  // metres instead of the `0.0009` it actually is. `resolveEntityMeasureScales`
  // is the SAME per-entity resolver `collectAllPropertySets`/`projectProperty`
  // already used to build `base`, so this can't drift into a second,
  // parallel unit path.
  const scales = resolveEntityMeasureScales(store, expressId);

  for (const override of overrides) {
    const psetLower = override.psetName.toLowerCase();
    const propLower = override.propName.toLowerCase();
    // EVERY set sharing this name, not just the first: an entity can
    // legitimately carry more than one `IfcPropertySet`/`IfcElementQuantity`
    // with the same name — one from the type, one from the occurrence, or
    // several `IfcRelDefinesByProperties` on the occurrence itself (see
    // `collectAllPropertySets`'s doc and pset-lookup.ts's module doc, the
    // settled semantics `getPropertyValue`/`getPropertySets` below already
    // scan). A plain `.find()` here would silently operate on whichever
    // same-named set happens to come first, even when the targeted
    // property lives on a LATER one — see ifc-lite issue for the executed
    // repro (a correction landing on the wrong set, or a delete that
    // silently no-ops).
    const matchingSets = result.filter((p) => p.name.toLowerCase() === psetLower);

    if (override.deleted) {
      // Remove the property from EVERY same-named set that carries it, not
      // only the first. `getPropertyValue` scans same-named sets in order
      // and returns the first match: leaving a stale copy on a later
      // same-named set would let it resurface on the very next read,
      // making the deletion look like it silently never took effect.
      for (const pset of matchingSets) {
        pset.properties = pset.properties.filter((p) => p.name.toLowerCase() !== propLower);
      }
      continue;
    }

    // The specific same-named set that actually carries this property, preferring
    // ordinary-owned properties over predefined attributes when both exist.
    const targetSet =
      matchingSets.find((p) =>
        p.properties.some((prop) => prop.name.toLowerCase() === propLower && !predefinedPropCopy.has(prop))
      ) ??
      matchingSets.find((p) =>
        p.properties.some((prop) => prop.name.toLowerCase() === propLower)
      );

    if (targetSet) {
      const baseIdx = targetSet.properties.findIndex((p) => p.name.toLowerCase() === propLower);
      const baseExisting = targetSet.properties[baseIdx];
      const baseWithoutUnit = writtenWithoutUnit.has(baseExisting);
      const group = viewGroupByCopy.get(targetSet);
      // Propagate updates across every fanned-out view sharing this ordinary set
      // without touching independent same-named sets.
      const targets = group ? matchingSets.filter((p) => viewGroupByCopy.get(p) === group) : [targetSet];
      for (const set of targets) {
        const idx = set.properties.findIndex((p) => p.name.toLowerCase() === propLower);
        const template = idx >= 0 ? set.properties[idx] : baseExisting;
        const withoutUnit = idx >= 0 ? writtenWithoutUnit.has(template) : baseWithoutUnit;
        // Keep the property's OWN stored name/casing AND dataType — only
        // its value changes. The existing entry's `dataType` (resolved by
        // `projectProperty` from the IFC schema, not from this override)
        // is what tells `toBaseSI` whether — and by which dimension — to
        // scale: a non-measure property (IFCLABEL, boolean, identifier)
        // has no scale and passes through untouched.
        const replacement = {
          ...template,
          value: existingToBaseSI(template, withoutUnit, override.value, scales),
        };
        // Keep its own Unit so a later override of the same property in this
        // array converts in that unit too. An entry written with no unit now
        // holds such a value, so a later override reads in the project unit.
        if (!withoutUnit) copyOwnUnit(template, replacement);
        if (idx >= 0) set.properties[idx] = replacement;
        else set.properties.push(replacement);
      }
    } else if (matchingSets.length > 0) {
      // No same-named set carries this property yet — a PROPERTY_MISSING
      // correction (#3943): the property is being CREATED, not updated, so
      // there is no existing entry whose `dataType` `toBaseSI` could key
      // off. Fall back to the dataType the override itself carries (see
      // `PropertyOverride.dataType`'s doc) and run it through the SAME
      // `toBaseSI` helper as the branch above.
      //
      // Which same-named set a brand-new property should land on is
      // genuinely ambiguous when more than one exists — IFC does not
      // distinguish between them. We put it on the FIRST same-named set (and
      // every fanned-out view sharing that ordinary set): that matches this
      // function's own pre-existing single-pset behaviour exactly (there is
      // only one candidate when a collision isn't present), and it guarantees
      // the new property is the one `getPropertyValue`'s first-match-wins scan
      // returns on the very next read, regardless of how many same-named sets
      // exist.
      const first = matchingSets[0];
      const group = viewGroupByCopy.get(first);
      const targets = group ? matchingSets.filter((p) => viewGroupByCopy.get(p) === group) : [first];
      const value = toBaseSI(override.value, override.dataType, scales);
      for (const set of targets) {
        set.properties.push({
          name: override.propName,
          value,
          // Carry `undefined` through as-is when the caller didn't supply
          // a dataType — do NOT default to `''`. `''` is falsy exactly like
          // `undefined` at every dataType gate, so defaulting to it here
          // used to silently disable dataType-constrained IDS checks on a
          // property a user created to fix a PROPERTY_MISSING finding
          // (ifc-lite #5224). `undefined` is the correct "unrecorded"
          // representation per `PropertySetInfo`'s dataType doc.
          dataType: override.dataType,
        });
      }
    } else {
      // No same-named set at all yet — a correction whose pset doesn't
      // exist on the entity. Same "no existing entry" dataType reasoning
      // as directly above.
      result.push({
        name: override.psetName,
        properties: [{
          name: override.propName,
          value: toBaseSI(override.value, override.dataType, scales),
          // See the sibling push() above — carry undefined, never ''.
          dataType: override.dataType,
        }],
      });
    }
  }

  return result;
}

type ProjectedProperty = PropertySetInfo['properties'][number];

/**
 * An override of an EXISTING property is written in that property's raw
 * frame: its own `Unit` when it declares one (#7395), else the project's.
 * An entry a correction cannot edit in place (`withoutUnit`) takes the
 * project's (#7542): every quantity, and every entry inherited from the
 * type. The viewer writes its correction as a new property with no unit
 * (see `collectAllPropertySets`).
 */
function existingToBaseSI(
  existing: ProjectedProperty,
  withoutUnit: boolean,
  value: PropertyOverride['value'],
  scales: EntityMeasureScales
): PropertyOverride['value'] {
  const own = withoutUnit ? undefined : ownUnitOf(existing);
  if (!own) return toBaseSI(value, existing.dataType, scales);
  const c = ownUnitConversionFor(existing.dataType, own.siScale, own.symbol, own.siOffset);
  return typeof value === 'number' && !isIdentity(c) ? toSi(value, c!) : value;
}

/**
 * The inverse of what {@link resolveEffectivePropertySets} applies to an
 * override: convert a base-SI value (an IDS literal, or a correction typed to
 * satisfy one) into the raw frame `psetName`.`propName` on `expressId` is
 * stored in — the property's own `Unit` when it declares one, else the
 * project unit for `dataType` (or, when omitted, the property's own
 * dataType). A property the entity does not carry yet takes the project
 * unit, matching how a created override is read back. So does an entry a
 * correction cannot edit in place (#7542): every quantity, and every entry
 * the entity inherits from its type. The viewer writes that correction as a
 * new property with no unit (see `collectAllPropertySets`).
 */
export function propertyValueToRaw(
  store: IfcDataStore,
  expressId: number,
  psetName: string,
  propName: string,
  dataType: string | undefined,
  value: string | number | boolean
): string | number | boolean {
  const psetLower = psetName.toLowerCase();
  const propLower = propName.toLowerCase();
  const writtenWithoutUnit = new Set<object>();
  let existing: ProjectedProperty | undefined;
  let predefinedMatch: ProjectedProperty | undefined;
  for (const pset of collectAllPropertySets(store, expressId, writtenWithoutUnit)) {
    if (pset.name.toLowerCase() !== psetLower) continue;
    for (const p of pset.properties) {
      if (p.name.toLowerCase() !== propLower) continue;
      if (!isPredefinedProperty(p)) {
        existing = p;
        break;
      }
      predefinedMatch ??= p;
    }
    if (existing) break;
  }
  existing ??= predefinedMatch;
  const effectiveType = dataType ?? existing?.dataType;
  const own = existing && !writtenWithoutUnit.has(existing) ? ownUnitOf(existing) : undefined;
  if (own) {
    const c = ownUnitConversionFor(effectiveType, own.siScale, own.symbol, own.siOffset);
    return typeof value === 'number' && !isIdentity(c) ? fromSi(value, c!) : value;
  }
  return toRaw(value, effectiveType, resolveEntityMeasureScales(store, expressId)) as string | number | boolean;
}
