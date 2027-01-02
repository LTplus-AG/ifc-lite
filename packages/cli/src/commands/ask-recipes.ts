/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pattern-matched question recipes for `ifc-lite ask`.
 */

import { filterBuildingElements } from '@ifc-lite/sdk/headless/read';
import { firstNonBlank } from '../output.js';
import { extractFirstMaterialName, type CliAskEntity } from './cli-bim-types.js';
import { findExtremeElement, getExteriorWalls, getQuantity, round, type Recipe } from './ask-helpers.js';

function countTypeRecipe(name: string, type: string, plural: string, patterns: RegExp[]): Recipe {
  return {
    name,
    patterns,
    description: `Count all ${type} entities`,
    execute: (bim) => {
      const count = bim.query().byType(type).count();
      return { answer: `${count} ${plural}`, count, type };
    },
  };
}

export const RECIPES: Recipe[] = [
  // --- Counting recipes ---
  countTypeRecipe('count-walls', 'IfcWall', 'walls', [/how many walls/i, /wall count/i, /number of walls/i, /count.*walls/i]),
  countTypeRecipe('count-doors', 'IfcDoor', 'doors', [/how many doors/i, /door count/i, /number of doors/i, /count.*doors/i]),
  countTypeRecipe('count-windows', 'IfcWindow', 'windows', [/how many windows/i, /window count/i, /number of windows/i, /count.*windows/i]),
  countTypeRecipe('count-columns', 'IfcColumn', 'columns', [/how many columns/i, /column count/i, /number of columns/i, /count.*columns/i]),
  countTypeRecipe('count-slabs', 'IfcSlab', 'slabs', [/how many slabs/i, /slab count/i, /number of slabs/i, /count.*slabs/i, /how many floors/i]),
  {
    name: 'count-all',
    patterns: [/how many elements/i, /total elements/i, /element count/i, /how many entities/i, /total entities/i],
    description: 'Count all building elements',
    execute: (bim) => {
      const count = bim.query().count();
      return { answer: `${count} total entities`, count };
    },
  },
  {
    name: 'count-type',
    patterns: [/how many (ifc\w+)/i, /count (ifc\w+)/i, /how many (\w+)/i, /count (\w+)/i, /number of (\w+)/i],
    description: 'Count entities of a specific IFC type',
    execute: (bim, _store, match) => {
      let typeName = match?.[1] ?? 'IfcProduct';
      // Auto-prefix Ifc if not already present
      if (!typeName.startsWith('Ifc') && !typeName.startsWith('IFC')) {
        // Singularize common plural forms and capitalize
        let singular = typeName;
        if (singular.endsWith('ies')) singular = singular.slice(0, -3) + 'y';
        else if (singular.endsWith('s') && !singular.endsWith('ss')) singular = singular.slice(0, -1);
        typeName = 'Ifc' + singular.charAt(0).toUpperCase() + singular.slice(1).toLowerCase();
      }
      const count = bim.query().byType(typeName).count();
      return { answer: `${count} ${typeName} entities`, count, type: typeName };
    },
  },

  // --- Area & quantity recipes ---
  {
    name: 'total-wall-area',
    patterns: [/total wall area/i, /wall area/i, /area of walls/i, /gross wall area/i],
    description: 'Sum GrossSideArea for all walls',
    execute: (bim) => {
      const walls = bim.query().byType('IfcWall').toArray();
      let total = 0;
      let matched = 0;
      for (const w of walls) {
        const val = getQuantity(bim, w.ref, ['GrossSideArea', 'NetSideArea']);
        if (val !== undefined) {
          total += val;
          matched++;
        }
      }
      if (matched === 0 && walls.length > 0) {
        return { answer: `No measured wall area found across ${walls.length} walls`, value: null, matchedEntities: 0, totalEntities: walls.length, unit: 'm2' };
      }
      return { answer: `${round(total)} m2 total wall area`, value: round(total), matchedEntities: matched, totalEntities: walls.length, unit: 'm2' };
    },
  },
  {
    name: 'total-floor-area',
    patterns: [/total floor area/i, /floor area/i, /slab area/i, /gross floor area/i, /gfa/i],
    description: 'Sum GrossArea for all slabs',
    execute: (bim) => {
      const slabs = bim.query().byType('IfcSlab').toArray();
      let total = 0;
      let matched = 0;
      for (const s of slabs) {
        const val = getQuantity(bim, s.ref, ['GrossArea', 'NetArea']);
        if (val !== undefined) {
          total += val;
          matched++;
        }
      }
      if (matched === 0 && slabs.length > 0) {
        return { answer: `No measured floor area found across ${slabs.length} slabs`, value: null, matchedEntities: 0, totalEntities: slabs.length, unit: 'm2' };
      }
      return { answer: `${round(total)} m2 total floor area`, value: round(total), matchedEntities: matched, totalEntities: slabs.length, unit: 'm2' };
    },
  },
  {
    name: 'window-wall-ratio',
    patterns: [/window.?wall.?ratio/i, /wwr/i, /glazing ratio/i],
    description: 'Calculate window-to-wall ratio (ISO 13790: exterior walls only)',
    execute: (bim) => {
      const windows = bim.query().byType('IfcWindow').toArray();
      let windowArea = 0;
      let measuredWindows = 0;
      for (const w of windows) {
        const val = getQuantity(bim, w.ref, ['Area']);
        if (val !== undefined) {
          windowArea += val;
          measuredWindows++;
        }
      }

      // Per ISO 13790, WWR should use exterior wall area only
      const { exteriorWalls, area: extWallArea, measuredWalls: extMeasuredWalls, hasIsExternalData } = getExteriorWalls(bim);
      let wallArea: number;
      let wallCount: number;
      let measuredWalls: number;
      let wallSource: string;
      if (hasIsExternalData) {
        // Use exterior wall area (may be 0 if no walls are marked external)
        wallArea = extWallArea;
        wallCount = exteriorWalls.length;
        measuredWalls = extMeasuredWalls;
        wallSource = `${exteriorWalls.length} exterior walls`;
      } else {
        // Fallback to all walls only when IsExternal data is truly missing
        const allWalls = bim.query().byType('IfcWall').toArray();
        wallArea = 0;
        measuredWalls = 0;
        for (const w of allWalls) {
          const val = getQuantity(bim, w.ref, ['GrossSideArea', 'NetSideArea']);
          if (val !== undefined) {
            wallArea += val;
            measuredWalls++;
          }
        }
        wallCount = allWalls.length;
        wallSource = `${allWalls.length} walls (all, IsExternal not available)`;
      }

      const missingWindows = windows.length > 0 && measuredWindows === 0;
      const missingWalls = wallCount > 0 && measuredWalls === 0;
      if (missingWindows || missingWalls) {
        const missingParts = [
          missingWindows ? `window area across ${windows.length} windows` : null,
          missingWalls ? `wall area across ${wallSource}` : null,
        ].filter((part): part is string => part !== null);
        return {
          answer: `Window-Wall Ratio unavailable: no measured ${missingParts.join(' or ')}`,
          ratio: null,
          windowArea: missingWindows ? null : round(windowArea),
          wallArea: missingWalls ? null : round(wallArea),
          measuredWindows,
          measuredWalls,
          wallSource,
        };
      }

      const ratio = wallArea > 0 ? (windowArea / wallArea) * 100 : 0;
      return {
        answer: `Window-Wall Ratio: ${round(ratio)}% (${round(windowArea)} m2 windows / ${round(wallArea)} m2 ${wallSource})`,
        ratio: round(ratio),
        windowArea: round(windowArea),
        wallArea: round(wallArea),
        measuredWindows,
        measuredWalls,
        wallSource,
      };
    },
  },
  {
    name: 'total-volume',
    patterns: [/total volume/i, /building volume/i, /volume of/i],
    description: 'Sum volumes across all elements',
    execute: (bim) => {
      let total = 0;
      let matched = 0;
      const typed = bim.query().toArray().filter((e): e is CliAskEntity & { type: string } => typeof e.type === 'string');
      const elements = filterBuildingElements(typed);
      for (const e of elements) {
        const val = getQuantity(bim, e.ref, ['GrossVolume', 'NetVolume']);
        if (val !== undefined) {
          total += val;
          matched++;
        }
      }
      if (matched === 0 && elements.length > 0) {
        return { answer: `No measured volume found across ${elements.length} elements`, value: null, matchedEntities: 0, totalEntities: elements.length, unit: 'm3' };
      }
      return { answer: `${round(total)} m3 total volume`, value: round(total), matchedEntities: matched, totalEntities: elements.length, unit: 'm3' };
    },
  },

  // --- Listing recipes ---
  {
    name: 'list-storeys',
    patterns: [/list.*storey/i, /what.*storey/i, /which.*storey/i, /show.*storey/i, /list.*floor/i, /what.*floor/i, /how many storey/i, /how many floor/i],
    description: 'List all building storeys',
    execute: (bim) => {
      const storeys = bim.storeys();
      const names = storeys.map(s => s.name).filter(Boolean);
      return {
        answer: `${storeys.length} storeys: ${names.join(', ') || '(unnamed)'}`,
        count: storeys.length,
        storeys: names,
      };
    },
  },
  {
    name: 'list-materials',
    patterns: [/list.*material/i, /what.*material/i, /which.*material/i, /show.*material/i, /material.*list/i, /material.*takeoff/i, /material.*summary/i],
    description: 'List all unique materials with element counts',
    execute: (bim) => {
      const counts = new Map<string, number>();
      for (const e of bim.query().toArray()) {
        if (e.ref === undefined) continue;
        const mat = bim.materials(e.ref);
        const name = firstNonBlank(extractFirstMaterialName(mat), mat?.name);
        if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      const materials = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => ({ name, count }));
      const lines = materials.map(m => `  ${m.name}: ${m.count} elements`).join('\n');
      return {
        answer: `${materials.length} materials:\n${lines}`,
        count: materials.length,
        materials,
      };
    },
  },
  {
    name: 'list-types',
    patterns: [/list.*type/i, /what.*type/i, /which.*type/i, /element.*type/i, /type.*breakdown/i, /element.*breakdown/i],
    description: 'List element types with counts',
    execute: (bim) => {
      const counts = new Map<string, number>();
      for (const e of bim.query().toArray()) {
        if (e.type) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
      }
      const types = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([type, count]) => ({ type, count }));
      const lines = types.map(t => `  ${t.type}: ${t.count}`).join('\n');
      return {
        answer: `${types.length} element types:\n${lines}`,
        count: types.length,
        types,
      };
    },
  },
  {
    name: 'building-name',
    patterns: [/building name/i, /what.*building/i, /project name/i, /model name/i],
    description: 'Get the building name',
    execute: (bim) => {
      const buildings = bim.query().byType('IfcBuilding').toArray();
      const name = firstNonBlank(buildings[0]?.name) ?? '(unnamed)';
      return { answer: `Building: ${name}`, name };
    },
  },
  {
    name: 'schema-version',
    patterns: [/schema/i, /ifc version/i, /which version/i, /what version/i, /file format/i],
    description: 'Get the IFC schema version',
    execute: (_bim, store) => {
      const schema = store.schemaVersion;
      return { answer: `Schema: ${schema}`, schema };
    },
  },

  // --- Spatial recipes ---
  {
    name: 'tallest-storey',
    patterns: [/tallest.*storey/i, /highest.*storey/i, /tallest.*floor/i, /highest.*floor/i, /top.*storey/i, /top.*floor/i],
    description: 'Find the storey with the most elements',
    execute: (bim) => {
      const storeys = bim.storeys();
      let maxName = '(none)';
      let maxCount = 0;
      for (const s of storeys) {
        const contained = s.ref !== undefined ? bim.contains(s.ref) : [];
        if (contained.length > maxCount) {
          maxCount = contained.length;
          maxName = firstNonBlank(s.name) ?? '(unnamed)';
        }
      }
      return { answer: `Largest storey: ${maxName} with ${maxCount} elements`, storey: maxName, elementCount: maxCount };
    },
  },

  // --- Validation recipes ---
  {
    name: 'duplicate-ids',
    patterns: [/duplicate.*id/i, /duplicate.*global/i, /check.*id/i, /id.*duplicate/i, /validation/i, /health.*check/i],
    description: 'Check for duplicate GlobalIds',
    execute: (bim) => {
      const entities = bim.query().toArray();
      const ids = entities.map(e => e.globalId).filter((id): id is string => Boolean(id));
      const counts = new Map<string, number>();
      for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
      const duplicates = [...counts.entries()].filter(([, c]) => c > 1);
      if (duplicates.length === 0) {
        return { answer: 'No duplicate GlobalIds found', duplicateCount: 0 };
      }
      return {
        answer: `${duplicates.length} duplicate GlobalIds found`,
        duplicateCount: duplicates.length,
        duplicates: duplicates.map(([id, count]) => ({ id, count })),
      };
    },
  },

  // --- Exterior wall recipe ---
  {
    name: 'exterior-walls',
    patterns: [/exterior.*wall/i, /external.*wall/i, /outside.*wall/i, /facade.*area/i],
    description: 'Count and measure exterior walls (IsExternal=true)',
    execute: (bim) => {
      const { exteriorWalls, area: extArea, measuredWalls, hasIsExternalData } = getExteriorWalls(bim);
      if (!hasIsExternalData) {
        // Fallback: no IsExternal property data available
        const allWalls = bim.query().byType('IfcWall').toArray();
        let totalArea = 0;
        let measuredAll = 0;
        for (const w of allWalls) {
          const val = getQuantity(bim, w.ref, ['GrossSideArea', 'NetSideArea']);
          if (val !== undefined) {
            totalArea += val;
            measuredAll++;
          }
        }
        if (measuredAll === 0 && allWalls.length > 0) {
          return {
            answer: `${allWalls.length} walls (IsExternal property not available — showing all walls), no measured area found`,
            count: allWalls.length,
            area: null,
            measuredEntities: 0,
            caveat: 'IsExternal property not found; results include all walls',
          };
        }
        return {
          answer: `${allWalls.length} walls (IsExternal property not available — showing all walls), ${round(totalArea)} m2 total area`,
          count: allWalls.length,
          area: round(totalArea),
          measuredEntities: measuredAll,
          caveat: 'IsExternal property not found; results include all walls',
        };
      }
      if (measuredWalls === 0 && exteriorWalls.length > 0) {
        return {
          answer: `${exteriorWalls.length} exterior walls, no measured area found`,
          count: exteriorWalls.length,
          area: null,
          measuredEntities: 0,
        };
      }
      return {
        answer: `${exteriorWalls.length} exterior walls, ${round(extArea)} m2 total area`,
        count: exteriorWalls.length,
        area: round(extArea),
        measuredEntities: measuredWalls,
      };
    },
  },

  // --- Ranking recipes ---
  {
    name: 'largest-element',
    patterns: [/largest wall/i, /biggest wall/i, /largest slab/i, /biggest slab/i, /largest (\w+)/i, /biggest (\w+)/i],
    description: 'Find the largest element by area or volume',
    execute: (bim, _store, match) => findExtremeElement(bim, match?.[1]?.toLowerCase() ?? 'wall', 'largest'),
  },
  {
    name: 'smallest-element',
    patterns: [/smallest wall/i, /smallest slab/i, /smallest (\w+)/i],
    description: 'Find the smallest element by area or volume',
    execute: (bim, _store, match) => findExtremeElement(bim, match?.[1]?.toLowerCase() ?? 'wall', 'smallest'),
  },
];

/** Match a natural-language question against the ordered recipe patterns. */
export function findMatchingRecipe(question: string): { recipe: Recipe; match?: RegExpMatchArray } | null {
  for (const recipe of RECIPES) {
    for (const pattern of recipe.patterns) {
      const match = question.match(pattern);
      if (match) return { recipe, match };
    }
  }
  return null;
}
