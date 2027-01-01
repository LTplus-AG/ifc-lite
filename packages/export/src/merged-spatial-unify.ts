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
import { byUniqueGuid, matchStoreys, type ModelStoreys, type MovedStorey } from './merged-storey-match.js';
import { stepArgumentListOpen } from './step-record-frame.js';
import { parseStepNumber } from './step-slot-grammar.js';

/** `IfcFacility` and its subtypes. Only an `IfcBuilding` is unified by name; the others only place their storeys. */
const FACILITY_TYPES = ['IFCBUILDING', 'IFCFACILITY', 'IFCBRIDGE', 'IFCMARINEFACILITY', 'IFCRAILWAY', 'IFCROAD'];

/** Whether a container of the first model takes in no later model, as {@link inOtherUnits} says. */
type IsForeign = (id: number) => boolean;
const NONE_FOREIGN: IsForeign = () => false;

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

/** Read a model's storeys as {@link matchStoreys} compares them, without the `foreign` ones. */
function readStoreys(dataStore: IfcDataStore, access: SpatialStoreAccess, metresPerUnit: number, foreign: IsForeign = NONE_FOREIGN): ModelStoreys {
  const storeys = access.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY').filter(id => !foreign(id));
  const buildings = FACILITY_TYPES.flatMap(type => access.findEntitiesByType(dataStore, type)).filter(id => !foreign(id));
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
    rows: storeys.map(id => {
      const label = extractEntityName(id, dataStore, access.extractStepAttribute) || null;
      return {
        id,
        guid: globalIdOfToken(access.extractStepAttribute(id, dataStore, 0)),
        name: label && label.toLowerCase(),
        label,
        metres: extractStoreyMetres(id, dataStore, access.extractStepAttribute, metresPerUnit),
        building: buildingAbove(id),
      };
    }),
  };
}

function readRootContainers(dataStore: IfcDataStore, access: SpatialStoreAccess, typeUpper: string, foreign: IsForeign): RootContainerLookup {
  const all = access.findEntitiesByType(dataStore, typeUpper);
  const ids = all.filter(id => !foreign(id));
  const byName = new Map<string, number[]>();
  for (const id of ids) {
    const name = extractEntityName(id, dataStore, access.extractStepAttribute)?.toLowerCase();
    if (!name) continue;
    const named = byName.get(name);
    if (named) named.push(id);
    else byName.set(name, [id]);
  }
  const guidOf = (id: number) => globalIdOfToken(access.extractStepAttribute(id, dataStore, 0));
  const byGuid = new Map([...byUniqueGuid(all, guidOf)].filter(([, id]) => !foreign(id)));
  return { ids, byName, byGuid, guids: new Set(all.map(guidOf)) };
}

/**
 * Build lookup tables from the first model's spatial entities for matching
 * subsequent models. `metresPerUnit` is the length unit its elevations are in.
 * A container that is `foreign` is in other units and matches nothing (#14634).
 */
export function buildSpatialLookup(
  dataStore: IfcDataStore,
  access: SpatialStoreAccess,
  metresPerUnit: number,
  foreign: IsForeign = NONE_FOREIGN,
): SpatialLookup {
  const guidOf = (id: number) => globalIdOfToken(access.extractStepAttribute(id, dataStore, 0));
  return {
    sites: readRootContainers(dataStore, access, 'IFCSITE', foreign),
    facilities: new Map(FACILITY_TYPES.map(type => [type, readRootContainers(dataStore, access, type, foreign)])),
    storeys: readStoreys(dataStore, access, metresPerUnit, foreign),
    storeyGuids: new Set(access.findEntitiesByType(dataStore, 'IFCBUILDINGSTOREY').map(guidOf)),
  };
}

/**
 * Match a model's containers of one type to the first model's, each at most
 * once: a repeated GlobalId first, if each model has it once, then `mergeMode`.
 * Containers that repeat a Name pair up in record order. The GlobalId pass of
 * the merge would unify a repeated GlobalId anyway, but only after its Name had
 * claimed another container.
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
  const join = (id: number, candidates: readonly number[] | undefined): boolean => {
    const candidate = candidates?.find(c => !taken.has(c));
    if (candidate === undefined) return false;
    matches.set(id, candidate);
    taken.add(candidate);
    return true;
  };

  for (const [guid, id] of byUniqueGuid(ids, id => globalIdOfToken(extractStepAttribute(id, dataStore, 0)))) {
    const candidate = first.byGuid.get(guid);
    if (candidate !== undefined) join(id, [candidate]);
  }
  for (const id of ids) {
    if (matches.has(id)) continue;
    const name = mergeMode === 'single' ? null : extractEntityName(id, dataStore, extractStepAttribute);
    if (name && join(id, first.byName.get(name.toLowerCase()))) continue;
    // The counts include GlobalId matches: `single` is about models with exactly one.
    if (mergeMode !== 'by-name' && ids.length === 1 && first.ids.length === 1) join(id, first.ids);
  }
  return matches;
}

/**
 * Match a subsequent model's spatial entities (Site, Building, Storey) to the
 * first model's equivalents; matched entities are remapped and skipped.
 * `metresPerUnit` is the length unit `dataStore`'s elevations are written in.
 * Returns the storeys that joined one at another height, as `matchStoreys` does,
 * and the containers `apart`: the first model has their GlobalId, but it does not
 * say which container is meant, so the GlobalId pass must not join them by it.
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
): { moved: Map<number, MovedStorey>; apart: Set<number> } {
  const rootMatches = (typeUpper: string, first: RootContainerLookup, mode: 'single' | 'by-name' | undefined) =>
    matchRootContainers(access.findEntitiesByType(dataStore, typeUpper), dataStore, first, mode, access.extractStepAttribute);
  const sites = rootMatches('IFCSITE', lookup.sites, mergeModes.mergeSites);
  const facilities = new Map([...lookup.facilities].map(([type, first]) => [type, rootMatches(type, first, mergeModes.mergeBuildings)]));
  const buildings = facilities.get('IFCBUILDING')!;
  const facilityOf = new Map([...facilities.values()].flatMap(matches => [...matches]));
  const laterStoreys = readStoreys(dataStore, access, metresPerUnit);
  const { matches: storeys, moved } = matchStoreys(
    lookup.storeys, laterStoreys,
    mergeModes.mergeStoreys ?? 'by-name-then-elevation', id => facilityOf.get(id),
  );
  for (const matches of [sites, buildings, storeys]) {
    for (const [id, match] of matches) {
      sharedRemap.set(id, match + firstModelOffset);
      skipEntityIds.add(id);
    }
  }

  const guidOf = (id: number) => globalIdOfToken(access.extractStepAttribute(id, dataStore, 0));
  const apart = new Set<number>();
  const keepApart = (ids: readonly number[], guids: ReadonlySet<string | null>, joined: (id: number, guid: string) => boolean) => {
    for (const id of ids) {
      const guid = guidOf(id);
      if (guid !== null && guids.has(guid) && !joined(id, guid)) apart.add(id);
    }
  };
  keepApart(access.findEntitiesByType(dataStore, 'IFCSITE'), lookup.sites.guids, id => sites.has(id));
  keepApart(laterStoreys.rows.map(row => row.id), lookup.storeyGuids, id => storeys.has(id));
  for (const [type, first] of lookup.facilities) {
    const matches = facilities.get(type)!;
    // A facility other than a building is left to the GlobalId pass, so only a match by GlobalId counts.
    keepApart(access.findEntitiesByType(dataStore, type), first.guids, (id, guid) =>
      matches.has(id) && (type === 'IFCBUILDING' || first.byGuid.get(guid) === matches.get(id)));
  }
  return { moved, apart };
}
