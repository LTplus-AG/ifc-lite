/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property Extractor for IFCX
 * Extracts properties from node attributes and builds PropertyTable
 */

import type { ComposedNode } from './types.js';
import { ATTR, IFCLITE_ATTR, isTypedPropertyValue, parseV5aKey } from './types.js';
import { isQuantityProperty, quantityTypeOf } from './quantity-records.js';
import { mirroredFlatPropertyKeys } from './flat-property-mirror.js';
import { embeddedDefinitionReader } from './param/embedded-definitions.js';
import { retainOrigins } from './property-origins.js';
import { parseUserKey } from './user-key.js';
import { PARAMETER_VALUES_SET } from '@ifc-lite/data';
import { EXPORTED_VALUES_PREFIX, PARAM_PREFIX, parameterValueReader, withoutStatedValues } from './param/parameter-values.js';

export { isQuantityProperty, mirroredFlatPropertyKeys };
import {
  holdsInteger,
  largeIntegerDigits,
  StringTable,
  PropertyTableBuilder,
  PropertyValueType,
} from '@ifc-lite/data';
import type { PropertyTable } from '@ifc-lite/data';

// Attributes to skip (not properties). `ATTR.MATERIAL` is deliberately NOT
// here: `bsi::ifc::material` ({code, uri}) is the only channel IFCX carries
// an element's material on (buildingSMART's PCERT sample scenes author it on
// most physical elements), and it gets unpacked into its own "Material" pset
// below rather than treated as graph structure like CLASS/MESH/TRANSFORM.
const SKIP_ATTRIBUTES: Set<string> = new Set([
  ATTR.CLASS,
  ATTR.MESH,
  ATTR.TRANSFORM,
  ATTR.VISIBILITY,
  ATTR.DIFFUSE_COLOR,
  ATTR.OPACITY,
]);

/**
 * Extract properties from composed IFCX nodes.
 *
 * IFCX properties are flat attributes with namespace prefixes:
 * - bsi::ifc::prop::IsExternal -> PropertySingleValue
 * - bsi::ifc::prop::Volume -> QuantitySingleValue
 *
 * We group properties by namespace prefix for PropertySet-like grouping.
 */
export function extractProperties(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  strings: StringTable,
  getDefinition = embeddedDefinitionReader(composed),
): PropertyTable {
  const builder = new PropertyTableBuilder(strings);
  const origins = new Map<number, Set<string>>();
  const parameterValues = parameterValueReader(composed, getDefinition);

  for (const node of composed.values()) {
    const expressId = pathToId.get(node.path);
    if (expressId === undefined) continue;

    // Group attributes by namespace
    const grouped = groupAttributesByNamespace(withoutStatedValues(node.attributes), (key) => {
      let keys = origins.get(expressId);
      if (!keys) {
        keys = new Set();
        origins.set(expressId, keys);
      }
      keys.add(key);
    });

    for (const [psetName, props] of grouped) {
      for (const [propName, value] of props) {
        const { propType, propValue } = convertPropertyValue(value);

        builder.add({
          entityId: expressId,
          psetName,
          psetGlobalId: '',
          propName,
          propType,
          value: propValue,
          ...(isTypedPropertyValue(value) ? { dataType: value.type.toUpperCase(), unitSymbol: value.unit } : {}),
        });
      }
    }

    // The logical set name is its synthetic identity; authored sets have no such identity.
    for (const parameter of parameterValues(node)) {
      builder.add({ entityId: expressId, psetName: PARAMETER_VALUES_SET, psetGlobalId: PARAMETER_VALUES_SET, ...parameter });
    }
  }

  const table = builder.build();
  retainOrigins(table, origins);
  return table;
}

/**
 * Group attributes by their namespace prefix.
 * Excludes quantity-like properties (they go to QuantityTable instead).
 */
function groupAttributesByNamespace(
  attributes: Map<string, unknown>,
  remember: (key: string) => void,
): Map<string, Map<string, unknown>> {
  const grouped = new Map<string, Map<string, unknown>>();
  const mirrored = mirroredFlatPropertyKeys(attributes);

  for (const [key, value] of attributes) {
    // Skip non-property attributes, and flat official-schema keys that only
    // mirror a pset-qualified value (#5376).
    if (SKIP_ATTRIBUTES.has(key) || mirrored.has(key)) {
      continue;
    }

    // `ifclite::classifications` is the one `ifclite::*` carrier with no
    // spec-defined IFCX home to unpack from instead — unlike material,
    // there is no `bsi::ifc::classification` in the v5a schema (#3608).
    // Reading it back as real, queryable properties (instead of silently
    // dropping it the way the blanket `ifclite::` skip below would) is
    // what makes STEP -> IFCX -> re-import actually round-trip a
    // classification, not just STEP -> IFCX -> the collab snapshot layer.
    // One "Classification" pset per system, mirroring the Material unpack
    // below; a ref with no `code` carries nothing to show and is skipped.
    //
    // Ordinary Uniclass practice puts two refs under one system on the
    // same element (a Systems code and a Products code) — `set()`-ing a
    // single 'Code'/'Uri' pair per system would collapse them, dropping
    // one code and pairing the survivor with the wrong URI. So refs are
    // grouped by system first; a system with exactly one ref keeps the
    // plain `Classification - <system>` name (the common case looks
    // unchanged), while a system with more than one ref disambiguates
    // each into its own `Classification - <system> - <code>` pset so
    // every ref keeps its own Code/Uri pairing.
    if (key === IFCLITE_ATTR.CLASSIFICATIONS && Array.isArray(value)) {
      const bySystem = new Map<
        string,
        Array<{ code: string; uri?: string; description?: string }>
      >();
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const ref = item as { system?: unknown; code?: unknown; uri?: unknown; description?: unknown };
        if (typeof ref.code !== 'string' || !ref.code) continue;
        const system = typeof ref.system === 'string' && ref.system ? ref.system : '';
        if (!bySystem.has(system)) bySystem.set(system, []);
        bySystem.get(system)!.push({
          code: ref.code,
          uri: typeof ref.uri === 'string' ? ref.uri : undefined,
          description: typeof ref.description === 'string' ? ref.description : undefined,
        });
      }

      for (const [system, refs] of bySystem) {
        const multiple = refs.length > 1;
        for (const ref of refs) {
          const baseName = system
            ? multiple
              ? `Classification - ${system} - ${ref.code}`
              : `Classification - ${system}`
            : multiple
              ? `Classification - ${ref.code}`
              : 'Classification';
          // The constructed name space can collide: a system literally named
          // "Acme - A" clashes with system "Acme" + code "A", and two refs
          // sharing both system and code map to the same name. Reusing the
          // existing map would overwrite its Code and pair it with the other
          // ref's Uri, so a colliding name takes a deterministic " (n)"
          // discriminator (insertion order fixes n) and keeps its own pairing.
          let psetName = baseName;
          for (let n = 2; grouped.has(psetName); n++) {
            psetName = `${baseName} (${n})`;
          }
          grouped.set(psetName, new Map());
          const classificationProps = grouped.get(psetName)!;
          classificationProps.set('Code', ref.code);
          if (ref.uri !== undefined) classificationProps.set('Uri', ref.uri);
          if (ref.description !== undefined) classificationProps.set('Description', ref.description);
        }
      }
      continue;
    }

    // Remaining `ifclite::*` keys are internal carriers (deletion/derived
    // markers, collab materials/geometryRef/provenance) — never user
    // properties (#1031). `ifcxparam::*` keys are carriers too, except the
    // stored input values, which `parameterValueReader` reads.
    if (key.startsWith('ifclite::') || key.startsWith(PARAM_PREFIX)) {
      continue;
    }

    // `bsi::ifc::material` is a leaf attribute in its own right (an
    // {code, uri} reference), not a `namespace::name` pair — the generic
    // split below would slice it into namespace `bsi::ifc` / name
    // `material` and bury it in the catch-all "IFC" pset as a JSON blob.
    // Unpack it into its own "Material" pset instead, mirroring how a
    // STEP-sourced model surfaces IfcMaterial.Name via IfcRelAssociatesMaterial.
    if (key === ATTR.MATERIAL && value && typeof value === 'object' && !Array.isArray(value)) {
      const material = value as { code?: unknown; uri?: unknown };
      const psetName = formatNamespace(key);
      if (!grouped.has(psetName)) {
        grouped.set(psetName, new Map());
      }
      const materialProps = grouped.get(psetName)!;
      if (typeof material.code === 'string') {
        materialProps.set('Material', material.code);
      }
      if (typeof material.uri === 'string') {
        materialProps.set('Uri', material.uri);
      }
      continue;
    }

    // Parse namespace::name pattern
    const lastColon = key.lastIndexOf('::');
    if (lastColon === -1) continue;

    const namespace = key.slice(0, lastColon);
    const propName = key.slice(lastColon + 2);

    // Skip quantity-routed attributes — they go to QuantityTable.
    if (routesToQuantityTable(key, value)) {
      continue;
    }

    // v5a keys carry the authored set name (`Pset_WallCommon`) — keep it
    // exact so consumers that match on real IFC pset names (e.g.
    // whereProperty) find these properties, mirroring the quantity
    // extractor. A `user::` set shows its exact name too, after "User", so that
    // no two of them become one (#15572). Other namespaces keep the display
    // formatting.
    const v5a = parseV5aKey(key);
    const user = parseUserKey(key);
    const psetName = v5a ? v5a.setName : user ? `User ${user.setName}` : formatNamespace(namespace);
    if (user) remember(psetName);
    if (key === 'bsi::ifc::prop::Name' || key === 'bsi::ifc::prop::Description') remember(key);
    const memberName = (v5a ?? user)?.name ?? propName;

    if (!grouped.has(psetName)) {
      grouped.set(psetName, new Map());
    }
    grouped.get(psetName)!.set(memberName, value);
  }

  return grouped;
}

const NAMESPACE_MAP: Record<string, string> = {
  'bsi::ifc::prop': 'IFC Properties',
  'bsi::ifc::presentation': 'Presentation',
  'bsi::ifc::material': 'Material',
  'bsi::ifc::spaceBoundary': 'Space Boundary',
  'bsi::ifc': 'IFC',
  'usd::usdgeom': 'Geometry',
  'usd': 'USD',
};

const NAMESPACE_PREFIXES: ReadonlyArray<readonly [prefixWithSep: string, name: string]> =
  Object.entries(NAMESPACE_MAP).map(([prefix, name]) => [`${prefix}::`, name] as const);

/**
 * Format namespace for display as PropertySet name.
 * Maps technical namespaces to user-friendly names.
 */
function formatNamespace(namespace: string): string {
  // Check for exact match first
  const exact = Object.hasOwn(NAMESPACE_MAP, namespace) ? NAMESPACE_MAP[namespace] : undefined;
  if (exact) {
    return exact;
  }

  // Check for prefix match (e.g., custom extensions)
  for (let i = 0; i < NAMESPACE_PREFIXES.length; i++) {
    const [prefixWithSep, name] = NAMESPACE_PREFIXES[i];
    if (namespace.startsWith(prefixWithSep)) {
      const suffix = namespace.slice(prefixWithSep.length);
      return `${name} - ${suffix}`;
    }
  }

  // Fallback: make it readable
  // e.g., "vendor::custom::prop" -> "Vendor Custom Prop"
  return namespace
    .split('::')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Convert IFCX attribute value to PropertyTable format.
 */
function convertPropertyValue(value: unknown): {
  propType: PropertyValueType;
  propValue: string | number | boolean;
} {
  // Typed records (#1031) expose their actual scalar, not a JSON blob.
  if (isTypedPropertyValue(value)) {
    const digits = holdsInteger(value.type) ? largeIntegerDigits(value.value) : null;
    if (digits !== null) return { propType: PropertyValueType.Integer, propValue: digits };
    return convertPropertyValue(value.value);
  }

  if (typeof value === 'string') {
    return {
      propType: PropertyValueType.String,
      propValue: value,
    };
  }

  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return {
        propType: PropertyValueType.Integer,
        propValue: value,
      };
    }
    return {
      propType: PropertyValueType.Real,
      propValue: value,
    };
  }

  if (typeof value === 'boolean') {
    return {
      propType: PropertyValueType.Boolean,
      propValue: value,
    };
  }

  // Arrays and objects - serialize to JSON string
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
    return {
      propType: PropertyValueType.String,
      propValue: JSON.stringify(value),
    };
  }

  // Null or undefined
  return {
    propType: PropertyValueType.String,
    propValue: '',
  };
}

/**
 * Extract quantity-like properties (Volume, Area, Length, etc.)
 * These are identified by their names matching quantity patterns.
 */
/**
 * Single routing rule shared by property extraction (skip) and quantity
 * building (accept). Inside the `bsi::ifc::v5a::` namespace this mirrors
 * the collab structured-branch inflation exactly, so a serialized
 * snapshot parses into the same property/quantity split it was authored
 * with (#1031): `Pset_*` members are properties no matter what they're
 * called (IFC psets legitimately hold `Length`/`Area`/… properties),
 * `Qto_*` members are quantities, and custom sets route typed records to
 * properties and raw numbers to quantities. A record that names a quantity
 * type (`IfcQuantityLength`) is a quantity in any set. Keys outside v5a keep the
 * legacy quantity-like-name heuristic.
 */
export function routesToQuantityTable(key: string, value: unknown): boolean {
  if (key.startsWith(PARAM_PREFIX) || key.startsWith(EXPORTED_VALUES_PREFIX)) return false;
  const effective = isTypedPropertyValue(value) ? value.value : value;
  if (typeof effective !== 'number') return false;
  const v5a = parseV5aKey(key);
  if (v5a) {
    if (quantityTypeOf(value) !== undefined) return true;
    if (v5a.setName.startsWith('Pset_')) return false;
    if (v5a.setName.startsWith('Qto_')) return true;
    return !isTypedPropertyValue(value);
  }
  return isQuantityProperty(key.split('::').pop() ?? '');
}
