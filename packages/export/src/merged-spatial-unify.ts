/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial structure lookup & unification (IfcSite, IfcBuilding, IfcBuildingStorey)
 * plus raw STEP attribute token parsing for `MergedExporter`.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import type { MergeSetup, MergeStoreAccess, SpatialLookup } from './merged-exporter-types.js';
import { stepArgumentListOpen } from './step-record-frame.js';

type SpatialStoreAccess = Pick<MergeStoreAccess, 'findEntitiesByType' | 'extractStepAttribute'>;

/** Extract raw STEP attribute token at a 0-based index from a decoded STEP entity record. */
export function parseStepAttributeToken(entityText: string, attrIndex: number): string | null {
  const openParen = stepArgumentListOpen(entityText);
  if (openParen === -1) return null;

  let depth = 0;
  let attrCount = 0;
  let attrStart = openParen + 1;

  for (let i = openParen + 1; i < entityText.length; i++) {
    const ch = entityText[i];

    if (ch === "'") {
      // The shared rule for where a literal ends: `''` and a `\S\'` operand
      // stay inside it (#7589). Unterminated: no attribute to read.
      const end = stepStringLiteralEnd(entityText, i);
      if (end === -1) return null;
      i = end - 1;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth === 0) {
        return attrCount === attrIndex
          ? entityText.substring(attrStart, i).trim()
          : null;
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      if (attrCount === attrIndex) {
        return entityText.substring(attrStart, i).trim();
      }
      attrCount++;
      attrStart = i + 1;
    }
  }

  return null;
}

/** Extract the Name attribute (index 2) from a STEP entity. */
function extractEntityName(
  expressId: number,
  dataStore: IfcDataStore,
  extractStepAttribute: SpatialStoreAccess['extractStepAttribute'],
): string | null {
  const attr = extractStepAttribute(expressId, dataStore, 2);
  if (!attr || attr === '$') return null;
  if (attr.startsWith("'") && attr.endsWith("'")) {
    const raw = attr.slice(1, -1).replace(/''/g, "'");
    return decodeIfcString(raw);
  }
  return null;
}

/** Extract the Elevation attribute (index 9) from an IfcBuildingStorey. */
function extractStoreyElevation(
  expressId: number,
  dataStore: IfcDataStore,
  extractStepAttribute: SpatialStoreAccess['extractStepAttribute'],
): number | undefined {
  const attr = extractStepAttribute(expressId, dataStore, 9);
  if (!attr || attr === '$') return undefined;
  const typedMatch = attr.match(/^[A-Z_]+\(([^)]+)\)$/i);
  const numStr = typedMatch ? typedMatch[1] : attr;
  const parsed = parseFloat(numStr);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Build lookup tables from the first model's spatial entities for matching subsequent models. */
export function buildSpatialLookup(
  dataStore: IfcDataStore,
  access: SpatialStoreAccess,
): SpatialLookup {
  const lookup: SpatialLookup = {
    sitesByName: new Map(),
    buildingsByName: new Map(),
    storeysByName: new Map(),
    storeysByElevation: [],
    siteIds: [],
    buildingIds: [],
  };

  for (const id of access.findEntitiesByType(dataStore, 'IFCSITE')) {
    lookup.siteIds.push(id);
    const name = extractEntityName(id, dataStore, access.extractStepAttribute);
    if (name) lookup.sitesByName.set(name.toLowerCase(), id);
  }

  for (const id of access.findEntitiesByType(dataStore, 'IFCBUILDING')) {
    lookup.buildingIds.push(id);
    const name = extractEntityName(id, dataStore, access.extractStepAttribute);
    if (name) lookup.buildingsByName.set(name.toLowerCase(), id);
  }

  for (const id of access.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY')) {
    const name = extractEntityName(id, dataStore, access.extractStepAttribute);
    if (name) lookup.storeysByName.set(name.toLowerCase(), id);
    const elevation = extractStoreyElevation(id, dataStore, access.extractStepAttribute);
    if (elevation !== undefined) {
      lookup.storeysByElevation.push({ expressId: id, elevation });
    }
  }

  return lookup;
}

/**
 * Match one IfcSite/IfcBuilding instance against the first model's equivalents.
 * `matchedFirst` excludes targets already claimed by an earlier entity in this model.
 */
function matchRootContainer(
  id: number,
  dataStore: IfcDataStore,
  mergeMode: 'single' | 'by-name' | undefined,
  countInThisModel: number,
  firstModelByName: Map<string, number>,
  firstModelIds: number[],
  matchedFirst: Set<number>,
  extractStepAttribute: SpatialStoreAccess['extractStepAttribute'],
): number | undefined {
  const bySingle = () => {
    if (countInThisModel !== 1 || firstModelIds.length !== 1) return undefined;
    const candidate = firstModelIds[0];
    return matchedFirst.has(candidate) ? undefined : candidate;
  };
  const byName = () => {
    const name = extractEntityName(id, dataStore, extractStepAttribute);
    if (!name) return undefined;
    const candidate = firstModelByName.get(name.toLowerCase());
    return candidate !== undefined && !matchedFirst.has(candidate) ? candidate : undefined;
  };

  if (mergeMode === 'single') return bySingle();
  if (mergeMode === 'by-name') return byName();
  return byName() ?? bySingle();
}

/**
 * Match a subsequent model's spatial entities (Site, Building, Storey) to the
 * first model's equivalents; matched entities are remapped and skipped.
 */
export function unifySpatialEntities(
  dataStore: IfcDataStore,
  lookup: SpatialLookup,
  firstModelOffset: number,
  elevationFactor: number,
  sharedRemap: Map<number, number>,
  skipEntityIds: Set<number>,
  mergeModes: Pick<MergeSetup, 'mergeSites' | 'mergeBuildings' | 'mergeStoreys'>,
  access: SpatialStoreAccess,
): void {
  const sites = access.findEntitiesByType(dataStore, 'IFCSITE');
  const matchedFirstSites = new Set<number>();
  for (const id of sites) {
    const match = matchRootContainer(
      id, dataStore, mergeModes.mergeSites, sites.length,
      lookup.sitesByName, lookup.siteIds, matchedFirstSites, access.extractStepAttribute,
    );
    if (match !== undefined) {
      matchedFirstSites.add(match);
      sharedRemap.set(id, match + firstModelOffset);
      skipEntityIds.add(id);
    }
  }

  const buildings = access.findEntitiesByType(dataStore, 'IFCBUILDING');
  const matchedFirstBuildings = new Set<number>();
  for (const id of buildings) {
    const match = matchRootContainer(
      id, dataStore, mergeModes.mergeBuildings, buildings.length,
      lookup.buildingsByName, lookup.buildingIds, matchedFirstBuildings, access.extractStepAttribute,
    );
    if (match !== undefined) {
      matchedFirstBuildings.add(match);
      sharedRemap.set(id, match + firstModelOffset);
      skipEntityIds.add(id);
    }
  }

  const storeyMode = mergeModes.mergeStoreys ?? 'by-name-then-elevation';
  const matchedFirstStoreys = new Set<number>();
  for (const id of access.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY')) {
    const name = extractEntityName(id, dataStore, access.extractStepAttribute);
    let match: number | undefined;

    if (storeyMode !== 'by-elevation' && name) {
      const candidate = lookup.storeysByName.get(name.toLowerCase());
      if (candidate !== undefined && !matchedFirstStoreys.has(candidate)) {
        match = candidate;
      }
    }

    if (match === undefined && storeyMode !== 'by-name') {
      const rawElevation = extractStoreyElevation(id, dataStore, access.extractStepAttribute);
      if (rawElevation !== undefined) {
        const elevation = rawElevation * elevationFactor;
        for (const entry of lookup.storeysByElevation) {
          if (matchedFirstStoreys.has(entry.expressId)) continue;
          const tolerance = Math.max(0.5, Math.abs(entry.elevation) * 0.01);
          if (Math.abs(elevation - entry.elevation) <= tolerance) {
            match = entry.expressId;
            break;
          }
        }
      }
    }

    if (match !== undefined) {
      matchedFirstStoreys.add(match);
      sharedRemap.set(id, match + firstModelOffset);
      skipEntityIds.add(id);
    }
  }
}
