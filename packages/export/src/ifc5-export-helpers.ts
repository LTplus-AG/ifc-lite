/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Small standalone helpers for {@link Ifc5Exporter} — split out purely to
 * keep ifc5-exporter.ts under its module-size budget; no behavior change.
 */

import { IfcTypeEnumToString, IfcTypeEnumFromString } from '@ifc-lite/data';
import { V5A_ATTR_PREFIX } from '@ifc-lite/ifcx';
import { normalizeIfcTypeName } from '@ifc-lite/parser';

/**
 * The key `parseV5aKey` splits into `setName` and `name`. `Cost:::Rate` is the member ":Rate" of "Cost", so a set
 * name that ends in ":" is written without it, after a leading `::`: `::Cost::Rate` is "Rate" of "Cost:".
 */
export function setMemberKey(setName: string, name: string): string {
  return `${V5A_ATTR_PREFIX}${setName.endsWith(':') ? `::${setName.slice(0, -1)}` : setName}::${name}`;
}

/**
 * Property names that have official IFC5 schema definitions in prop@v5a.ifcx.
 * Source: https://github.com/buildingSMART/ifcx.dev/blob/main/@standards.buildingsmart.org/ifc/core/prop@v5a.ifcx
 *
 * IFC4 properties NOT in this set (e.g. Reference, LoadBearing, ExtendToStructure)
 * must be omitted from IFC5 export — the viewer reports "Missing schema" errors for them.
 *
 * Name and Description are handled separately (always exported), so they're excluded here.
 */
export const IFC5_KNOWN_PROP_NAMES = new Set([
  'UsageType',
  'TypeName',
  'IsExternal',
  'RefElevation',
  'ElevationOfRefHeight',
  'ElevationOfTerrain',
  'NumberOfStoreys',
  'Height',
  'Width',
  'Length',
  'Depth',
  'Volume',
  'NetVolume',
  'NetArea',
  'NetSideArea',
  'CrossSectionArea',
  'Station',
]);

/** IFCX node in output, matching the shape `collectRequiredImports` scans. */
interface IfcxNodeOutputLike {
  attributes?: Record<string, unknown>;
}

/** Standard IFC5 schema package URIs, keyed by the attribute prefix they provide. */
const IFCX_SCHEMA_IMPORTS = {
  /** Core IFC: bsi::ifc::class, bsi::ifc::presentation::*, bsi::ifc::material, bsi::ifc::spaceBoundary */
  IFC_CORE: 'https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx',
  /** IFC properties: bsi::ifc::prop::* */
  IFC_PROP: 'https://ifcx.dev/@standards.buildingsmart.org/ifc/core/prop@v5a.ifcx',
  /** OpenUSD geometry: usd::usdgeom::mesh, usd::xformop, usd::usdgeom::visibility */
  USD: 'https://ifcx.dev/@openusd.org/usd@v1.ifcx',
} as const;

/**
 * Scan data nodes and return the list of standard IFCX import URIs needed
 * for the attribute namespaces actually used.
 */
export function collectRequiredImports(nodes: IfcxNodeOutputLike[]): { uri: string }[] {
  let needsIfcCore = false;
  let needsIfcProp = false;
  let needsUsd = false;

  for (const node of nodes) {
    if (!node.attributes) continue;
    for (const key of Object.keys(node.attributes)) {
      // IFC core schemas: class, presentation, material, system, spaceBoundary
      if (!needsIfcCore && (
        key === 'bsi::ifc::class' ||
        key.startsWith('bsi::ifc::presentation::') ||
        key === 'bsi::ifc::material' ||
        key.startsWith('bsi::ifc::system::') ||
        key === 'bsi::ifc::spaceBoundary'
      )) {
        needsIfcCore = true;
      }
      // IFC property schemas: bsi::ifc::prop::*
      if (!needsIfcProp && key.startsWith('bsi::ifc::prop::')) {
        needsIfcProp = true;
      }
      // USD schemas: usd::*
      if (!needsUsd && key.startsWith('usd::')) {
        needsUsd = true;
      }
      if (needsIfcCore && needsIfcProp && needsUsd) break;
    }
    if (needsIfcCore && needsIfcProp && needsUsd) break;
  }

  const imports: { uri: string }[] = [];
  if (needsIfcCore) imports.push({ uri: IFCX_SCHEMA_IMPORTS.IFC_CORE });
  if (needsIfcProp) imports.push({ uri: IFCX_SCHEMA_IMPORTS.IFC_PROP });
  if (needsUsd) imports.push({ uri: IFCX_SCHEMA_IMPORTS.USD });
  return imports;
}

/**
 * Generate a deterministic UUID-like string from an expressId.
 * Format: 8-4-4-4-12 hex chars (UUID v4-like but deterministic).
 */
export function generateUuid(id: number): string {
  const hex = id.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

/**
 * Convert STEP uppercase type name (e.g. "IFCWALL") to PascalCase class name (e.g. "IfcWall").
 * Uses the IFC type enum lookup for canonical casing (e.g. "IfcRelAggregates", not "Ifcrelaggregates").
 */
export function stepTypeToClassName(stepType: string): string {
  const enumVal = IfcTypeEnumFromString(stepType);
  const name = IfcTypeEnumToString(enumVal);
  if (name !== 'Unknown') return name;
  // A class the enum lacks, such as IfcVirtualElement, has its spelling in the schemas
  const known = normalizeIfcTypeName(stepType);
  if (known !== stepType || stepType !== stepType.toUpperCase()) return known;
  // Fallback for types in no schema: simple prefix normalisation
  const lower = stepType.toLowerCase();
  if (lower.startsWith('ifc')) {
    return 'Ifc' + lower.charAt(3).toUpperCase() + lower.slice(4);
  }
  return stepType;
}

/**
 * The exported node path of an entity whose GlobalId is a namespaced path
 * (#4444): a store reconstructed from a shared room keys its entities by room
 * path, `/<slotId>/<GlobalId>`, and an exported file must not carry the
 * room-internal slot. Removes `prefix` when the GlobalId is under it: `/m1`
 * leaves the slash (`/m1/<GlobalId>` → `/<GlobalId>`), `/m1/` takes it as well
 * (`/m1/<GlobalId>` → `<GlobalId>`, `/m1//wall` → `/wall`, #14966). Any other
 * GlobalId is returned verbatim, so an owner's own STEP-parsed store (bare
 * GlobalIds) is unaffected.
 */
export function stripNodePathPrefix(globalId: string, prefix: string | undefined): string {
  if (!prefix || !globalId.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) return globalId;
  return globalId.slice(prefix.length) || globalId;
}

/** One property set the IFCX wire dialect could not represent (see {@link recordIfEmptyPset}). */
export interface UnrepresentedPropertySet {
  entityId: number;
  psetName: string;
}

/**
 * A pset with zero properties (`createPropertySet(id, name, [])`, legitimate
 * per #2263) has nothing for a property-writing loop to emit and would
 * otherwise leave no trace in the output — the IFCX dialect has no attribute
 * meaning "this set exists, empty" (the same constraint
 * `apps/viewer/src/lib/layers/publish.ts` hit and reported as
 * `skippedCount`/`unrepresentedOps` under #2277). Records it in `sink`
 * instead of letting it vanish silently (#5201). Returns true when the
 * caller should skip the pset (nothing left to write).
 */
export function recordIfEmptyPset(
  pset: { name: string; properties: readonly unknown[] },
  entityId: number,
  sink: UnrepresentedPropertySet[],
): boolean {
  if (pset.properties.length !== 0) return false;
  sink.push({ entityId, psetName: pset.name });
  return true;
}
