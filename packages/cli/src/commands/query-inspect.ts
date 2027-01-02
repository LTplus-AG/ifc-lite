/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema and spatial inspection modes for `ifc-lite query`
 * (`--quantity-names`, `--property-names`, `--unique`, `--spatial`).
 */

import type { EntityData } from '@ifc-lite/sdk';
import type { createReadOnlyInheritedContext } from '../type-inherited-values.js';
import { printJson, fatal } from '../output.js';
import { STANDARD_QTO_MAP } from './query-aggregation.js';
import { resolveStoreys, storeyTreeKeys } from './query-storey.js';
import { computeUniqueValues } from './query-output.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

type QueryReadBim = Awaited<ReturnType<typeof createReadOnlyInheritedContext>>['bim'];

/** List available quantity sets and quantity names sampled for the requested IFC type(s). */
export function outputQuantityNames(
  bim: QueryReadBim,
  targetType: string | undefined,
  jsonOutput: boolean,
  filteredEntities?: readonly EntityData[],
): void {
  if (!targetType) fatal('--quantity-names requires --type (e.g., --type IfcWall --quantity-names)');

  const entities = filteredEntities
    ? filteredEntities.slice(0, 50)
    : bim.query().byType(...targetType.split(',')).limit(50).toArray();
  // Collect all quantity names seen, grouped by qset
  const qsetMap: Record<string, Map<string, { count: number; sampleValues: number[] }>> = {};

  for (const e of entities) {
    const qsets = bim.quantities(e.ref);
    for (const qset of qsets) {
      for (const q of qset.quantities) {
        if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true) continue;
        if (!qsetMap[qset.name]) qsetMap[qset.name] = new Map();
        const qmap = qsetMap[qset.name];
        const existing = qmap.get(q.name);
        const numVal = Number(q.value) || 0;
        if (existing) {
          existing.count++;
          if (existing.sampleValues.length < 3) existing.sampleValues.push(numVal);
        } else {
          qmap.set(q.name, { count: 1, sampleValues: [numVal] });
        }
      }
    }
  }

  if (jsonOutput) {
    const result: Record<string, Record<string, unknown>> = {};
    for (const [qsetName, qmap] of Object.entries(qsetMap)) {
      result[qsetName] = {};
      for (const [qName, info] of qmap) {
        result[qsetName][qName] = {
          foundIn: `${info.count}/${entities.length} entities`,
          sampleValues: info.sampleValues,
          fullReference: `${qsetName}.${qName}`,
        };
      }
    }
    // Add standard reference if available
    const stdRef = STANDARD_QTO_MAP[targetType];
    if (stdRef) {
      printJson({ availableQuantities: result, standardReference: stdRef, note: 'Use --sum <QuantityName> to aggregate. Use full QsetName.QuantityName for unambiguous reference.' });
    } else {
      printJson({ availableQuantities: result, note: 'Use --sum <QuantityName> to aggregate.' });
    }
  } else {
    process.stdout.write(`\nQuantities available for ${targetType} (sampled ${entities.length} entities):\n\n`);
    for (const [qsetName, qmap] of Object.entries(qsetMap)) {
      process.stdout.write(`  ${qsetName}:\n`);
      for (const [qName, info] of qmap) {
        const samples = info.sampleValues.map(v => v.toFixed(2)).join(', ');
        process.stdout.write(`    ${qName}  (${info.count}/${entities.length} entities)  samples: [${samples}]\n`);
      }
      process.stdout.write('\n');
    }
    // Warn about ambiguity
    const allNames = new Map<string, string[]>();
    for (const [qsetName, qmap] of Object.entries(qsetMap)) {
      for (const qName of qmap.keys()) {
        const sets = allNames.get(qName) ?? [];
        sets.push(qsetName);
        allNames.set(qName, sets);
      }
    }
    const areaNames = [...allNames.entries()].filter(([name]) =>
      name.toLowerCase().includes('area') || name.toLowerCase().includes('surface'));
    if (areaNames.length > 1) {
      process.stderr.write(`WARNING: Multiple area quantities found. Choose carefully:\n`);
      for (const [name, sets] of areaNames) {
        process.stderr.write(`  - ${name} (in ${sets.join(', ')})\n`);
      }
      process.stderr.write(`  Use --sum <exact-name> with the correct quantity for your analysis.\n\n`);
    }
  }
}

/** List available property sets and property names sampled for the requested IFC type(s). */
export function outputPropertyNames(
  bim: QueryReadBim,
  targetType: string | undefined,
  jsonOutput: boolean,
  filteredEntities?: readonly EntityData[],
): void {
  if (!targetType) fatal('--property-names requires --type (e.g., --type IfcWall --property-names)');

  const entities = filteredEntities
    ? filteredEntities.slice(0, 50)
    : bim.query().byType(...targetType.split(',')).limit(50).toArray();
  const psetMap: Record<string, Map<string, { count: number; sampleValues: string[] }>> = {};

  for (const e of entities) {
    const psets = bim.properties(e.ref);
    for (const pset of psets) {
      if (!psetMap[pset.name]) psetMap[pset.name] = new Map();
      const pmap = psetMap[pset.name];
      for (const p of pset.properties) {
        const existing = pmap.get(p.name);
        const strVal = p.value != null ? String(p.value) : '';
        if (existing) {
          existing.count++;
          if (existing.sampleValues.length < 3 && strVal && !existing.sampleValues.includes(strVal)) {
            existing.sampleValues.push(strVal);
          }
        } else {
          pmap.set(p.name, { count: 1, sampleValues: strVal ? [strVal] : [] });
        }
      }
    }
  }

  if (jsonOutput) {
    const result: Record<string, Record<string, unknown>> = {};
    for (const [psetName, pmap] of Object.entries(psetMap)) {
      result[psetName] = {};
      for (const [propName, info] of pmap) {
        result[psetName][propName] = {
          foundIn: `${info.count}/${entities.length} entities`,
          sampleValues: info.sampleValues,
          filterPath: `${psetName}.${propName}`,
        };
      }
    }
    printJson({ availableProperties: result, note: 'Use --where PsetName.PropName=Value to filter.' });
  } else {
    process.stdout.write(`\nProperties available for ${targetType} (sampled ${entities.length} entities):\n\n`);
    for (const [psetName, pmap] of Object.entries(psetMap)) {
      process.stdout.write(`  ${psetName}:\n`);
      for (const [propName, info] of pmap) {
        const samples = info.sampleValues.length > 0 ? `  samples: [${info.sampleValues.map(v => `"${v}"`).join(', ')}]` : '';
        process.stdout.write(`    ${propName}  (${info.count}/${entities.length} entities)${samples}\n`);
      }
      process.stdout.write('\n');
    }
  }
}

/** Count distinct values for a property path, material, or storey across matching entities. */
export function outputUniqueValues(
  bim: QueryReadBim,
  targetType: string | undefined,
  uniqueProp: string,
  jsonOutput: boolean,
  filteredEntities?: readonly EntityData[],
): void {
  if (!targetType) fatal('--unique requires --type (e.g., --type IfcWall --unique material)');

  const entities = filteredEntities
    ? [...filteredEntities]
    : bim.query().byType(...targetType.split(',')).toArray();
  const valueCounts = computeUniqueValues(entities, uniqueProp, bim);

  if (jsonOutput) {
    const result: Record<string, number> = {};
    for (const [val, count] of valueCounts) result[val] = count;
    printJson({ property: uniqueProp, distinctValues: result, totalEntities: entities.length });
  } else {
    const sorted = [...valueCounts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [val, count] of sorted) {
      process.stdout.write(`${val} (${count})\n`);
    }
    process.stderr.write(`\n${sorted.length} distinct values across ${entities.length} entities\n`);
  }
}

/** Print the spatial containment tree or per-storey type summary, optionally narrowed to a storey. */
export function outputSpatialTree(bim: QueryReadBim, storeyFilter: string | undefined, spatialSummary: boolean, jsonOutput: boolean): void {
  const storeys = storeyFilter ? resolveStoreys(bim, storeyFilter) : bim.storeys();
  const tree: Record<string, unknown[]> = {};

  const containedInContainer = (container: EntityData): EntityData[] =>
    bim.contains(container.ref).filter((e) => {
      const canonical = bim.containedIn(e.ref);
      return !canonical
        || (canonical.ref.modelId === container.ref.modelId && canonical.ref.expressId === container.ref.expressId);
    });

  if (storeys.length > 0) {
    const keys = storeyTreeKeys(storeys);
    for (const [i, storey] of storeys.entries()) {
      tree[keys[i]] = containedInContainer(storey).map(e => ({
        type: e.type,
        name: e.name,
        globalId: e.globalId,
      }));
    }
  } else {
    // Fall back to buildings when no storeys exist
    const buildings = bim.query().byType('IfcBuilding').toArray();
    const keys = storeyTreeKeys(buildings, 'Building');
    for (const [i, building] of buildings.entries()) {
      const contained = containedInContainer(building);
      tree[keys[i]] = contained.map(e => ({
        type: e.type,
        name: e.name,
        globalId: e.globalId,
      }));
    }
    if (buildings.length === 0) {
      process.stderr.write('No storeys or buildings found in spatial structure\n');
    }
  }

  if (spatialSummary) {
    // Summary mode: type counts per storey instead of listing every element
    const summary: Record<string, Record<string, number>> = {};
    for (const [storeyName, elements] of Object.entries(tree)) {
      const counts: Record<string, number> = {};
      for (const elem of elements as Array<{ type: string; name: string; globalId: string }>) {
        counts[elem.type] = (counts[elem.type] || 0) + 1;
      }
      summary[storeyName] = counts;
    }
    if (jsonOutput) {
      printJson(summary);
    } else {
      for (const [storeyName, counts] of Object.entries(summary)) {
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        process.stdout.write(`\n  ${storeyName} (${total} elements):\n`);
        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        for (const [typeName, count] of sorted) {
          process.stdout.write(`    ${typeName}: ${count}\n`);
        }
      }
      process.stdout.write('\n');
    }
    return;
  }

  printJson(tree);
}
