/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { getCanonicalEntityName } from '@ifc-lite/parser';

/**
 * A profile entity read back as a `ProfileSection` (charter #6232, D2): the
 * inverse of `emitProfileSection`, for the inspector's Profile section, for
 * split (a piece of an I-beam is an I-beam) and for one undo of a change.
 *
 * Attribute positions come from the model's schema registry. Supported optional
 * radii survive an edit or split; a populated geometry attribute the shared
 * builder cannot reproduce refuses editing rather than silently changing the
 * section. Invalid dimensions also read as null.
 */

import { fromNativeLength } from '../anchor.js';
import { validateProfileSection, type ProfileSection, type ProfileSectionType } from '../profile.js';
import { getAttributeNamesAcrossSchemas, getSchemaRegistryForVersion } from '@ifc-lite/parser';

/** IFC class (upper case, as STEP stores it) to section type and the attribute names from index 3. */
const LAYOUT: Readonly<Record<string, { type: ProfileSectionType; names: readonly string[] }>> = {
  IFCRECTANGLEPROFILEDEF: { type: 'Rectangle', names: ['XDim', 'YDim'] },
  IFCISHAPEPROFILEDEF: { type: 'I', names: ['OverallWidth', 'OverallDepth', 'WebThickness', 'FlangeThickness'] },
  IFCLSHAPEPROFILEDEF: { type: 'L', names: ['Depth', 'Width', 'Thickness'] },
  IFCTSHAPEPROFILEDEF: { type: 'T', names: ['Depth', 'FlangeWidth', 'WebThickness', 'FlangeThickness'] },
  IFCUSHAPEPROFILEDEF: { type: 'U', names: ['Depth', 'FlangeWidth', 'WebThickness', 'FlangeThickness'] },
  IFCCSHAPEPROFILEDEF: { type: 'C', names: ['Depth', 'Width', 'WallThickness', 'Girth'] },
  IFCCIRCLEPROFILEDEF: { type: 'Circle', names: ['Radius'] },
  IFCRECTANGLEHOLLOWPROFILEDEF: { type: 'RectangleHollow', names: ['XDim', 'YDim', 'WallThickness'] },
  IFCCIRCLEHOLLOWPROFILEDEF: { type: 'CircleHollow', names: ['Radius', 'WallThickness'] },
};

/** A REAL attribute: a plain number, or the `{ real }` wrapper the overlay keeps a whole-number REAL in. */
function realOf(raw: unknown): number | null {
  const value = typeof raw === 'object' && raw !== null && 'real' in raw ? (raw as { real: unknown }).real : raw;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Optional geometry the shared ProfileSection/emitProfileSection can reproduce. */
const OPTIONAL: Readonly<Partial<Record<ProfileSectionType, readonly string[]>>> = {
  I: ['FilletRadius'], L: ['FilletRadius'], T: ['FilletRadius'], U: ['FilletRadius'],
  C: ['InternalFilletRadius'], RectangleHollow: ['InnerFilletRadius', 'OuterFilletRadius'],
};

/** Assemble a typed `ProfileSection` variant from extracted metre values without double casts. */
function assembleSection(type: ProfileSectionType, values: ReadonlyMap<string, number>): ProfileSection | null {
  switch (type) {
    case 'Rectangle': {
      const XDim = values.get('XDim'), YDim = values.get('YDim');
      return XDim !== undefined && YDim !== undefined ? { Type: 'Rectangle', XDim, YDim } : null;
    }
    case 'I': {
      const OverallWidth = values.get('OverallWidth'), OverallDepth = values.get('OverallDepth'),
        WebThickness = values.get('WebThickness'), FlangeThickness = values.get('FlangeThickness');
      if (OverallWidth === undefined || OverallDepth === undefined || WebThickness === undefined || FlangeThickness === undefined) return null;
      const FilletRadius = values.get('FilletRadius');
      return { Type: 'I', OverallWidth, OverallDepth, WebThickness, FlangeThickness, ...(FilletRadius !== undefined ? { FilletRadius } : {}) };
    }
    case 'L': {
      const Depth = values.get('Depth'), Width = values.get('Width'), Thickness = values.get('Thickness');
      if (Depth === undefined || Width === undefined || Thickness === undefined) return null;
      const FilletRadius = values.get('FilletRadius');
      return { Type: 'L', Depth, Width, Thickness, ...(FilletRadius !== undefined ? { FilletRadius } : {}) };
    }
    case 'T': {
      const Depth = values.get('Depth'), FlangeWidth = values.get('FlangeWidth'),
        WebThickness = values.get('WebThickness'), FlangeThickness = values.get('FlangeThickness');
      if (Depth === undefined || FlangeWidth === undefined || WebThickness === undefined || FlangeThickness === undefined) return null;
      const FilletRadius = values.get('FilletRadius');
      return { Type: 'T', Depth, FlangeWidth, WebThickness, FlangeThickness, ...(FilletRadius !== undefined ? { FilletRadius } : {}) };
    }
    case 'U': {
      const Depth = values.get('Depth'), FlangeWidth = values.get('FlangeWidth'),
        WebThickness = values.get('WebThickness'), FlangeThickness = values.get('FlangeThickness');
      if (Depth === undefined || FlangeWidth === undefined || WebThickness === undefined || FlangeThickness === undefined) return null;
      const FilletRadius = values.get('FilletRadius');
      return { Type: 'U', Depth, FlangeWidth, WebThickness, FlangeThickness, ...(FilletRadius !== undefined ? { FilletRadius } : {}) };
    }
    case 'C': {
      const Depth = values.get('Depth'), Width = values.get('Width'),
        WallThickness = values.get('WallThickness'), Girth = values.get('Girth');
      if (Depth === undefined || Width === undefined || WallThickness === undefined || Girth === undefined) return null;
      const InternalFilletRadius = values.get('InternalFilletRadius');
      return { Type: 'C', Depth, Width, WallThickness, Girth, ...(InternalFilletRadius !== undefined ? { InternalFilletRadius } : {}) };
    }
    case 'Circle': {
      const Radius = values.get('Radius');
      return Radius !== undefined ? { Type: 'Circle', Radius } : null;
    }
    case 'RectangleHollow': {
      const XDim = values.get('XDim'), YDim = values.get('YDim'), WallThickness = values.get('WallThickness');
      if (XDim === undefined || YDim === undefined || WallThickness === undefined) return null;
      const InnerFilletRadius = values.get('InnerFilletRadius');
      const OuterFilletRadius = values.get('OuterFilletRadius');
      return {
        Type: 'RectangleHollow',
        XDim,
        YDim,
        WallThickness,
        ...(InnerFilletRadius !== undefined ? { InnerFilletRadius } : {}),
        ...(OuterFilletRadius !== undefined ? { OuterFilletRadius } : {}),
      };
    }
    case 'CircleHollow': {
      const Radius = values.get('Radius'), WallThickness = values.get('WallThickness');
      return Radius !== undefined && WallThickness !== undefined ? { Type: 'CircleHollow', Radius, WallThickness } : null;
    }
  }
}

/** Read a profile in metres without dropping geometry when it is rebuilt. */
export function sectionFromProfile(
  stepType: string,
  attributes: readonly unknown[],
  lengthUnitScale: number,
  schemaVersion = 'IFC4',
): ProfileSection | null {
  const upper = stepType.toUpperCase();
  const layout = LAYOUT[upper];
  if (!layout || !Number.isFinite(lengthUnitScale) || lengthUnitScale <= 0) return null;
  let declared: readonly string[] | undefined;
  if (schemaVersion === 'IFC2X3' || schemaVersion === 'IFC4' || schemaVersion === 'IFC4X3') {
    const registry = getSchemaRegistryForVersion(schemaVersion);
    const name = getCanonicalEntityName(registry, upper);
    declared = name ? registry.entities[name].allAttributes?.map((attribute) => attribute.name) : undefined;
  } else if (schemaVersion === 'IFC5' && layout.type === 'Rectangle') {
    // IFCX adapts positional attributes using this same canonical name list.
    // Basic rectangular authoring remains supported; profiled emission refuses IFC5.
    declared = getAttributeNamesAcrossSchemas(stepType);
  }
  if (!declared || declared.length === 0) return null;
  // Extra positional values cannot be recreated by a builder using this registry.
  if (attributes.slice(declared.length).some((value) => value != null)) return null;
  const values = new Map<string, number>();
  const optional = OPTIONAL[layout.type] ?? [];
  for (let i = 3; i < declared.length; i++) {
    const field = declared[i];
    const required = layout.names.includes(field);
    const raw = attributes[i];
    if (raw == null && !required) continue;
    // The builder has no representation of slopes, edge radii or schema-specific
    // gravity offsets: refusing is safer than authoring a different cross-section.
    if (!required && !optional.includes(field)) return null;
    const value = realOf(raw);
    if (value === null || (required ? value <= 0 : value < 0)) return null;
    values.set(field, fromNativeLength({ lengthUnitScale }, value));
  }
  const result = assembleSection(layout.type, values);
  if (!result) return null;
  try {
    validateProfileSection(result, 'profile');
  } catch (error) {
    // Malformed file dimensions are a normal refusal, not an editable section.
    if (error instanceof Error) return null;
    throw error;
  }
  return result;
}
