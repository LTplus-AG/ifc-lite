/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial structure lookup & unification (IfcSite, IfcBuilding, IfcBuildingStorey)
 * plus raw STEP attribute token parsing for `MergedExporter`.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { decodeIfcString, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { refList, singleRef } from './merged-empty-containers-refs.js';
import type { MergeSetup, MergeStoreAccess, RootContainerLookup, SpatialLookup } from './merged-exporter-types.js';
import { globalIdOfToken } from './merged-guid.js';
import { matchStoreys, type ModelStoreys } from './merged-storey-match.js';
import { stepArgumentListOpen } from './step-record-frame.js';
import { parseStepNumber } from './step-slot-grammar.js';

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

/** Extract the Elevation attribute (index 9) from an IfcBuildingStorey, in metres. */
function extractStoreyMetres(
  expressId: number,
  dataStore: IfcDataStore,
  extractStepAttribute: SpatialStoreAccess['extractStepAttribute'],
  metresPerUnit: number,
): number | null {
  // The shared STEP number reader, not `parseFloat`, which read `1.E400` as
  // Infinity and `3.5abc` as 3.5 (Rust: #7678).
  const metres = parseStepNumber(extractStepAttribute(expressId, dataStore, 9) ?? '') * metresPerUnit;
  return Number.isFinite(metres) ? metres : null;
}

/** Read a model's storeys as {@link matchStoreys} compares them. */
function readStoreys(dataStore: IfcDataStore, access: SpatialStoreAccess, metresPerUnit: number): ModelStoreys {
  const storeys = access.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY');
  const buildings = access.findEntitiesByType(dataStore, 'IFCBUILDING');
  if (storeys.length === 0) return { rows: [], buildings: buildings.length };

  const parentOf = new Map<number, number>();
  for (const rel of access.findEntitiesByType(dataStore, 'IFCRELAGGREGATES')) {
    const parent = singleRef(access.extractStepAttribute(rel, dataStore, 4) ?? '');
    if (parent === null) continue;
    for (const child of refList(access.extractStepAttribute(rel, dataStore, 5) ?? '')) {
      if (!parentOf.has(child)) parentOf.set(child, parent);
    }
  }
  const isBuilding = new Set(buildings);
  const buildingAbove = (storey: number): number | null => {
    const seen = new Set<number>([storey]);
    for (let id = parentOf.get(storey); id !== undefined && !seen.has(id); id = parentOf.get(id)) {
      if (isBuilding.has(id)) return id;
      seen.add(id);
    }
    return buildings.length === 1 ? buildings[0] : null;
  };

  return {
    buildings: buildings.length,
    rows: storeys.map(id => ({
      id,
      guid: globalIdOfToken(access.extractStepAttribute(id, dataStore, 0)),
      name: extractEntityName(id, dataStore, access.extractStepAttribute)?.toLowerCase() || null,
      metres: extractStoreyMetres(id, dataStore, access.extractStepAttribute, metresPerUnit),
      building: buildingAbove(id),
    })),
  };
}

function readRootContainers(dataStore: IfcDataStore, access: SpatialStoreAccess, typeUpper: string): RootContainerLookup {
  const lookup: RootContainerLookup = { ids: access.findEntitiesByType(dataStore, typeUpper), byName: new Map(), byGuid: new Map() };
  for (const id of lookup.ids) {
    const name = extractEntityName(id, dataStore, access.extractStepAttribute);
    if (name) lookup.byName.set(name.toLowerCase(), id);
    const guid = globalIdOfToken(access.extractStepAttribute(id, dataStore, 0));
    if (guid !== null && !lookup.byGuid.has(guid)) lookup.byGuid.set(guid, id);
  }
  return lookup;
}

/**
 * Build lookup tables from the first model's spatial entities for matching
 * subsequent models. `metresPerUnit` is the length unit its elevations are in.
 */
export function buildSpatialLookup(
  dataStore: IfcDataStore,
  access: SpatialStoreAccess,
  metresPerUnit: number,
): SpatialLookup {
  return {
    sites: readRootContainers(dataStore, access, 'IFCSITE'),
    buildings: readRootContainers(dataStore, access, 'IFCBUILDING'),
    storeys: readStoreys(dataStore, access, metresPerUnit),
  };
}

/**
 * Match a model's sites, or its buildings, to the first model's, each at most
 * once: a repeated GlobalId first, then `mergeMode`. The GlobalId pass of the
 * merge would unify such a repeat anyway, but only after its Name had claimed
 * another container.
 */
function matchRootContainers(
  ids: number[],
  dataStore: IfcDataStore,
  first: RootContainerLookup,
  mergeMode: 'single' | 'by-name' | undefined,
  extractStepAttribute: SpatialStoreAccess['extractStepAttribute'],
): Map<number, number> {
  const matches = new Map<number, number>();
  const taken = new Set<number>();
  const join = (id: number, candidate: number | undefined): boolean => {
    if (candidate === undefined || taken.has(candidate)) return false;
    matches.set(id, candidate);
    taken.add(candidate);
    return true;
  };

  for (const id of ids) {
    const guid = globalIdOfToken(extractStepAttribute(id, dataStore, 0));
    if (guid !== null) join(id, first.byGuid.get(guid));
  }
  for (const id of ids) {
    if (matches.has(id)) continue;
    const name = mergeMode === 'single' ? null : extractEntityName(id, dataStore, extractStepAttribute);
    if (name && join(id, first.byName.get(name.toLowerCase()))) continue;
    // The counts include GlobalId matches: `single` is about models with exactly one.
    if (mergeMode !== 'by-name' && ids.length === 1 && first.ids.length === 1) join(id, first.ids[0]);
  }
  return matches;
}

/**
 * Match a subsequent model's spatial entities (Site, Building, Storey) to the
 * first model's equivalents; matched entities are remapped and skipped.
 * `metresPerUnit` is the length unit `dataStore`'s elevations are written in.
 */
export function unifySpatialEntities(
  dataStore: IfcDataStore,
  lookup: SpatialLookup,
  firstModelOffset: number,
  metresPerUnit: number,
  sharedRemap: Map<number, number>,
  skipEntityIds: Set<number>,
  mergeModes: Pick<MergeSetup, 'mergeSites' | 'mergeBuildings' | 'mergeStoreys'>,
  access: SpatialStoreAccess,
): void {
  const rootMatches = (typeUpper: string, first: RootContainerLookup, mode: 'single' | 'by-name' | undefined) =>
    matchRootContainers(access.findEntitiesByType(dataStore, typeUpper), dataStore, first, mode, access.extractStepAttribute);
  const sites = rootMatches('IFCSITE', lookup.sites, mergeModes.mergeSites);
  const buildings = rootMatches('IFCBUILDING', lookup.buildings, mergeModes.mergeBuildings);
  const storeys = matchStoreys(
    lookup.storeys, readStoreys(dataStore, access, metresPerUnit),
    mergeModes.mergeStoreys ?? 'by-name-then-elevation', id => buildings.get(id),
  );
  for (const matches of [sites, buildings, storeys]) {
    for (const [id, match] of matches) {
      sharedRemap.set(id, match + firstModelOffset);
      skipEntityIds.add(id);
    }
  }
}
