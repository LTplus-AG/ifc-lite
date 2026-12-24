/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite mutate <file.ifc> --id N --set PsetName.PropName=Value --out output.ifc
 *
 * Modify properties or attributes of IFC entities and save the result.
 * Uses MutablePropertyView + StepExporter for real mutation persistence.
 */

import { localModelPath } from '../model-input.js';
import { guardOutputs } from '../same-file.js';
import { writeFile } from 'node:fs/promises';
import { createHeadlessContext, scanCompletenessWarnings } from '../loader.js';
import { getFlag, getAllFlags, hasFlag, fatal, printJson, positionals, parseExpressId } from '../output.js';
import { createSourceMutationView } from './mutation-base.js';
import type { PropertyPath } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { PropertyValueType, findAttribute, type IfcSchemaVersion } from '@ifc-lite/data';
import { ATTRIBUTE_INDEX, applyAttributeMutations, type SkippedAttributeMutation } from './mutate-step-record.js';
import type { EntityData } from '@ifc-lite/sdk';

// Re-exported so `mutate.test.ts` keeps importing these straight from
// `./mutate.js`; the implementation lives in the sibling module above.
export { ATTRIBUTE_INDEX, applyAttributeMutations };
export type { SkippedAttributeMutation };

/**
 * Parse a --where filter string.
 */
export function parseWhereFilter(filter: string): { psetName: string; propName: string; operator: string; value?: string } {
  const dotIdx = filter.indexOf('.');
  if (dotIdx <= 0) {
    fatal(`Invalid --where syntax: "${filter}". Expected: PsetName.PropName[=Value]`);
  }
  const psetName = filter.slice(0, dotIdx);
  const rest = filter.slice(dotIdx + 1);
  for (const op of ['!=', '>=', '<=', '>', '<', '=', '~']) {
    const opIdx = rest.indexOf(op);
    if (opIdx > 0) {
      const propName = rest.slice(0, opIdx);
      const value = rest.slice(opIdx + op.length);
      const mappedOp = op === '~' ? 'contains' : op;
      return { psetName, propName, operator: mappedOp, value };
    }
  }
  return { psetName, propName: rest, operator: 'exists' };
}

/**
 * Parse a --set value. Supports two forms:
 *   "PsetName.PropName=Value"  → property set mutation
 *   "AttributeName=Value"      → entity attribute mutation (Name, Description, etc.)
 */
export function parseSetArg(setStr: string): { psetName: string | null; propName: string; value: string; isAttribute: boolean } {
  const dotIdx = setStr.indexOf('.');
  const eqIdx = setStr.indexOf('=');

  if (eqIdx <= 0) {
    fatal(`Invalid --set syntax: "${setStr}". Expected: PsetName.PropName=Value or AttributeName=Value`);
  }

  // No dot or dot comes after '=' → attribute mutation (e.g. "Name=TestWall")
  if (dotIdx <= 0 || dotIdx > eqIdx) {
    const propName = setStr.slice(0, eqIdx);
    const value = setStr.slice(eqIdx + 1);
    return { psetName: null, propName, value, isAttribute: true };
  }

  // Standard pset.prop=value form
  const psetName = setStr.slice(0, dotIdx);
  const rest = setStr.slice(dotIdx + 1);
  const restEqIdx = rest.indexOf('=');
  if (restEqIdx <= 0) {
    fatal(`Invalid --set syntax: "${setStr}". Expected: PsetName.PropName=Value`);
  }
  const propName = rest.slice(0, restEqIdx);
  const value = rest.slice(restEqIdx + 1);
  return { psetName, propName, value, isAttribute: false };
}

/**
 * Coerce string value to appropriate type and determine PropertyValueType.
 */
export function coerceValue(value: string): { coerced: string | number | boolean; valueType: PropertyValueType } {
  if (value === 'true') return { coerced: true, valueType: PropertyValueType.Boolean };
  if (value === 'false') return { coerced: false, valueType: PropertyValueType.Boolean };
  const num = Number(value);
  if (!isNaN(num) && value.trim() !== '') {
    return {
      coerced: num,
      valueType: Number.isInteger(num) ? PropertyValueType.Integer : PropertyValueType.Real,
    };
  }
  return { coerced: value, valueType: PropertyValueType.String };
}

/**
 * Check if a value matches a filter operator and comparison value.
 */
export function matchesFilter(actual: unknown, operator: string, expected?: string): boolean {
  if (operator === 'exists') return actual != null;
  if (actual == null || expected == null) return false;
  const numActual = Number(actual);
  const numExpected = Number(expected);
  const isNumeric = !isNaN(numActual) && !isNaN(numExpected);
  switch (operator) {
    case '=': return isNumeric ? numActual === numExpected : String(actual) === expected;
    case '!=': return isNumeric ? numActual !== numExpected : String(actual) !== expected;
    case '>': return isNumeric ? numActual > numExpected : false;
    case '<': return isNumeric ? numActual < numExpected : false;
    case '>=': return isNumeric ? numActual >= numExpected : false;
    case '<=': return isNumeric ? numActual <= numExpected : false;
    case 'contains': return String(actual).toLowerCase().includes(expected.toLowerCase());
    default: return false;
  }
}

/** How many attribute mutations were requested per entity. */
function countBy(mutations: { entity: { ref: { expressId: number } } }[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const m of mutations) {
    const id = m.entity.ref.expressId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * Why `--id` matched nothing. When the scan dropped records (#7610), say so:
 * a record the scan refused, such as one holding an unescaped apostrophe
 * (#7541), is absent from the model, and "not found" alone hides that.
 */
export function missingEntityMessage(expressId: number, scanWarnings: readonly string[]): string {
  const base = `Entity #${expressId} not found`;
  if (scanWarnings.length === 0) return base;
  return `${base}. The scan dropped or skipped records it could not read (see the warning above), ` +
    `so #${expressId} may be one of them; fix the record in the source file and retry.`;
}

function parseRenameArg(input: string): { from: PropertyPath; to: PropertyPath } {
  const paths = input.split('=');
  const parse = (path: string): PropertyPath => {
    const dot = path.indexOf('.');
    const psetName = (dot < 0 ? path : path.slice(0, dot)).trim();
    if (dot < 0) return { psetName };
    const propName = path.slice(dot + 1).trim();
    if (!psetName || !propName) fatal('Invalid --rename. Set and property names must not be blank.');
    return { psetName, propName };
  };
  if (paths.length !== 2 || paths.some(p => !p.trim()) || paths[0].includes('.') !== paths[1].includes('.')) {
    fatal('Invalid --rename. Expected OldSet=NewSet or Set.Old=Set.New or Source.Name=Target.Name');
  }
  return { from: parse(paths[0]), to: parse(paths[1]) };
}

/** Flags that take a value: the value is never the model path (`--out x.ifc m.ifc`). */
const MUTATE_VALUE_FLAGS = new Set(['--id', '--out', '--set', '--rename', '--type', '--where']);

export async function mutateCommand(args: string[]): Promise<void> {
  const [filePath] = positionals(args, MUTATE_VALUE_FLAGS);
  if (!filePath) fatal('Usage: ifc-lite mutate <file.ifc> --id <N> (--set P=V | --rename Old=New) --out output.ifc');

  const idStr = getFlag(args, '--id');
  const type = getFlag(args, '--type');
  const setStrs = getAllFlags(args, '--set');
  const renameStrs = getAllFlags(args, '--rename');
  const renames = renameStrs.map(parseRenameArg);
  const outPath = getFlag(args, '--out');
  const propFilter = getFlag(args, '--where');
  const jsonOutput = hasFlag(args, '--json');

  if (!setStrs.length && !renames.length) fatal('--set or --rename is required.');
  if (!outPath) fatal('--out is required. Specify output file path.');
  guardOutputs([localModelPath(filePath)], { '--out': outPath });

  const mutations = setStrs.map(s => {
    const parsed = parseSetArg(s);
    const { coerced, valueType } = coerceValue(parsed.value);
    return { ...parsed, coerced, valueType };
  });

  // Load the store and create a BimContext for querying
  const { bim, store } = await createHeadlessContext(filePath);

  // Find target entities
  let targets: EntityData[] = [];

  if (idStr) {
    const expressId = parseExpressId(idStr);
    if (expressId === undefined) fatal(`--id must be an express ID such as 42 or #42, got "${idStr}" (a GlobalId is not accepted)`);
    const entity = bim.entity({ modelId: 'default', expressId });
    if (!entity) fatal(missingEntityMessage(expressId, scanCompletenessWarnings(store)));
    targets = [entity];
  } else if (type) {
    // Auto-prefix Ifc if user omits it (e.g., "Wall" → "IfcWall")
    const normalizedTypes = type.split(',').map(t => {
      const trimmed = t.trim();
      if (trimmed.startsWith('Ifc') || trimmed.startsWith('IFC') || trimmed.startsWith('ifc')) return trimmed;
      const prefixed = 'Ifc' + trimmed;
      process.stderr.write(`Note: Auto-corrected type "${trimmed}" → "${prefixed}"\n`);
      return prefixed;
    });
    let q = bim.query().byType(...normalizedTypes);
    if (propFilter) {
      const parsed = parseWhereFilter(propFilter);
      // Try standard property where first
      const filtered = q.toArray().filter(e => {
        // Check property sets
        const psets = bim.properties(e.ref);
        for (const pset of psets) {
          if (pset.name === parsed.psetName) {
            const prop = pset.properties?.find(p => p.name === parsed.propName);
            if (prop && matchesFilter(prop.value, parsed.operator, parsed.value)) return true;
          }
        }
        // Fallback: check quantity sets (Qto_* aware)
        const qsets = bim.quantities(e.ref);
        for (const qset of qsets) {
          if (qset.name === parsed.psetName) {
            const qty = qset.quantities?.find(q => q.name === parsed.propName);
            if (qty && matchesFilter(qty.value, parsed.operator, parsed.value)) return true;
          }
        }
        return false;
      });
      targets = filtered;
    } else {
      targets = q.toArray();
    }
  } else {
    fatal('Either --id or --type is required to select target entities.');
  }

  if (targets.length === 0) {
    fatal('No entities matched the given criteria.');
  }

  const mutationView = createSourceMutationView(store);

  const renamed = new Set<number>();
  const skippedRenames: Array<{ expressId: number; property: string; reason: string; message: string }> = [];
  for (const [index, { from, to }] of renames.entries()) {
    const owners: number[] = [];
    for (const { ref: { expressId } } of targets) {
      const status = idStr ? 'present' : mutationView.propertyPathStatus(expressId, from);
      if (status !== 'present') {
        const property = from.propName === undefined ? from.psetName : `${from.psetName}.${from.propName}`;
        const message = `Skipped #${expressId}: rename source "${property}" not found`;
        skippedRenames.push({ expressId, property, reason: status, message });
        if (!jsonOutput) process.stderr.write(`${message}\n`);
        continue;
      }
      owners.push(expressId);
    }
    if (owners.length) mutationView.renameProperty(owners, from, to);
    for (const id of owners) renamed.add(id);
    if (!jsonOutput) process.stderr.write(`Renamed on ${owners.length} entities: ${renameStrs[index]}\n`);
  }

  // Count each owner once even when several operations apply to it.
  let mutatedCount = mutations.length ? targets.length : renamed.size;
  const attributeMutations: { entity: EntityData; propName: string; value: string }[] = [];

  for (const entity of targets) {
    for (const mut of mutations) {
      if (mut.isAttribute) {
        // Attribute mutations are handled via store manipulation
        attributeMutations.push({ entity, propName: mut.propName, value: mut.value });
      } else {
        mutationView.setProperty(
          entity.ref.expressId,
          mut.psetName!,
          mut.propName,
          mut.coerced,
          mut.valueType,
        );
      }
    }
  }

  // Refuse renaming a set record that has pending edits before exporting or writing output (#15089).
  const setRenames = attributeMutations
    .filter(m => m.propName === 'Name')
    .map(m => ({ entityId: m.entity.ref.expressId, attr: 'Name' as const, value: m.value }));
  if (setRenames.length > 0) {
    try {
      mutationView.validateSetRenames(setRenames);
    } catch (error) {
      fatal(error instanceof Error ? error.message : String(error));
    }
  }

  // Export with mutations applied via StepExporter
  const schema = store.schemaVersion ?? 'IFC4';
  const exporter = new StepExporter(store, mutationView);
  const result = exporter.export({
    schema: schema as 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5',
    applyMutations: true,
    preserveSource: attributeMutations.length === 0,
  });

  // Apply attribute mutations via STEP text post-processing
  let skippedAttributes: SkippedAttributeMutation[] = [];
  if (attributeMutations.length > 0) {
    const textContent = new TextDecoder().decode(result.content);
    const attributeResult = applyAttributeMutations(
      textContent,
      attributeMutations,
      await entitiesWithObjectType(schema),
    );
    skippedAttributes = attributeResult.skipped;
    // An entity whose every requested attribute was refused was not mutated,
    // whatever the loop above counted. Reporting it as mutated is what let
    // `--json` answer `mutated: 1, warnings: []` for an unchanged record.
    const fullySkipped = new Set<number>();
    for (const [expressId, requested] of countBy(attributeMutations)) {
      const refused = skippedAttributes.filter((s) => s.expressId === expressId).length;
      if (refused >= requested) fullySkipped.add(expressId);
    }
    const hasPropertyWrites = mutations.some(m => !m.isAttribute);
    for (const entity of targets) {
      if (!hasPropertyWrites && !renamed.has(entity.ref.expressId) && fullySkipped.has(entity.ref.expressId)) mutatedCount--;
    }
    await writeFile(outPath, attributeResult.content, 'utf-8');
  } else {
    await writeFile(outPath, result.content);
  }

  const mutationDescs = mutations.map(m =>
    m.isAttribute ? m.propName : `${m.psetName}.${m.propName}`
  );
  if (jsonOutput) {
    printJson({
      mutated: mutatedCount,
      skipped: [...skippedRenames, ...skippedAttributes],
      ...(renames.length && { renames }),
      properties: mutationDescs.map((desc, i) => ({
        property: desc,
        value: mutations[i].coerced,
      })),
      output: outPath,
      stats: result.stats,
    });
  } else {
    for (const mut of mutations) {
      const desc = mut.isAttribute ? mut.propName : `${mut.psetName}.${mut.propName}`;
      process.stderr.write(`Mutated ${mutatedCount} entities: ${desc} = ${mut.value}\n`);
    }
    process.stderr.write(`Written to ${outPath} (${result.stats.entityCount} entities, ${result.stats.newEntityCount} new)\n`);
    for (const warning of result.stats.warnings) process.stderr.write(`Warning: ${warning}\n`);
  }
}

/**
 * IFC types that define an ObjectType attribute, read from the bundled
 * buildingSMART schema for the file's own version.
 *
 * This used to be a hand-written list of 29 type names. Every entry in it was
 * correct, but IFC4 declares ObjectType on **218** entities, so 189 were
 * missing — `--set ObjectType=...` on an IfcFurniture, IfcStairFlight,
 * IfcPipeSegment or IfcSanitaryTerminal was refused with a "not applicable"
 * warning that was simply wrong. Deriving the set means it cannot fall behind
 * the schema again, and it is schema-aware: IFC2X3 and IFC4 do not declare
 * ObjectType on the same entities.
 */
export async function entitiesWithObjectType(schema: string): Promise<ReadonlySet<string>> {
  // `findAttribute` only knows the versions it has tables for; anything else
  // (notably IFC5, which StepExporter accepts) falls back to IFC4 rather than
  // throwing, which is what the hand-written list effectively did.
  const known = new Set(['IFC2X3', 'IFC4', 'IFC4X3', 'IFC4X3_ADD2']);
  const version = (known.has(schema) ? schema : 'IFC4') as IfcSchemaVersion;
  const attr = await findAttribute(version, 'ObjectType');
  // An attribute can be declared on an entity as a simple value or as part of
  // a complex type; both mean the slot exists on that entity.
  return new Set([...(attr?.simpleValueEntities ?? []), ...(attr?.complexEntities ?? [])]);
}

