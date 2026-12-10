/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Build-time evaluation only; the runtime catalogue imports no feature implementations. */
import '../apps/viewer/src/test/setup-dom.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { operationModules } from '../apps/viewer/src/lib/agent-tools/operations/modules';
import { compileOperationSchema } from '../apps/viewer/src/lib/agent-tools/operations/validators';
import { clashControlBindings } from '../apps/viewer/src/lib/agent-tools/operations/clash-native-inventory';
import { coreControlInventory } from '../apps/viewer/src/lib/agent-tools/operations/core-inventory';
import { analyticsControlInventory } from '../apps/viewer/src/lib/agent-tools/operations/analytics-inventory';
import { coordinationControlInventory } from '../apps/viewer/src/lib/agent-tools/operations/coordination-inventory';
import { appearanceNativeControlBindings } from '../apps/viewer/src/lib/agent-tools/operations/appearance-native-inventory';
import { EXPORT_COMMAND_IDS } from '../apps/viewer/src/components/viewer/toolbar/export-commands';
import { nativeExportRegistryInventory } from '../apps/viewer/src/lib/agent-tools/operations/export-native-inventory';
import { toolControlAudits } from '../apps/viewer/src/lib/agent-tools/operations/coverage-audit';
import { authoringControlBindings } from '../apps/viewer/src/lib/agent-tools/operations/authoring-inventory';
import type { Operation } from '../apps/viewer/src/lib/agent-tools/operations/contract';
import type { OperationContract } from '../apps/viewer/src/lib/agent-tools/operations/metadata';

const schemaFields = ['inputSchema', 'outputSchema'] as const;
const primitiveHelpers: Record<string, string> = {
  string: 'str()',
  number: 'num()',
  integer: 'int()',
  boolean: 'bool()',
};
type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue };

function isIdent(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);
}

function formatKey(key: string): string {
  return isIdent(key) ? key : JSON.stringify(key);
}

function isPrimitiveSchema(value: JsonObject): boolean {
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === 'type' && typeof value.type === 'string' && Object.hasOwn(primitiveHelpers, value.type);
}

function isObjSchema(value: JsonObject): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === 4 &&
    keys[0] === 'type' && keys[1] === 'properties' && keys[2] === 'required' && keys[3] === 'additionalProperties' &&
    value.type === 'object' && value.properties !== null && typeof value.properties === 'object' &&
    !Array.isArray(value.properties) && Array.isArray(value.required) && typeof value.additionalProperties === 'boolean'
  );
}

function arraysEqual(value: JsonValue, expected: readonly string[]): boolean {
  return Array.isArray(value) && value.length === expected.length && value.every((item, i) => item === expected[i]);
}

function countSchemaObjects(value: JsonValue, objects: Map<string, { value: JsonObject; count: number }>): void {
  if (Array.isArray(value)) {
    for (const item of value) countSchemaObjects(item, objects);
    return;
  }
  if (value === null || typeof value !== 'object' || isPrimitiveSchema(value)) return;
  const key = JSON.stringify(value);
  const existing = objects.get(key);
  if (existing) {
    existing.count++;
    // A repeated parent is emitted once, so only count its children once.
    return;
  }
  objects.set(key, { value, count: 1 });
  if (isObjSchema(value)) {
    // obj(...) inlines its properties map directly, so only count the property schemas.
    for (const child of Object.values(value.properties as JsonObject)) countSchemaObjects(child, objects);
    return;
  }
  for (const child of Object.values(value)) countSchemaObjects(child, objects);
}

function renderSchema(value: JsonValue, factories: ReadonlyMap<string, string>, indent: string, inline = false): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const nextIndent = indent + '  ';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map(item => renderSchema(item, factories, nextIndent));
    const single = `[${items.join(', ')}]`;
    if (single.length <= 80 && !single.includes('\n')) return single;
    return `[\n${nextIndent}${items.join(`,\n${nextIndent}`)}\n${indent}]`;
  }
  if (isPrimitiveSchema(value)) return primitiveHelpers[value.type as string];
  const factory = factories.get(JSON.stringify(value));
  if (factory && !inline) return `${factory}()`;
  const keys = Object.keys(value);
  if (keys.length === 0) return '{}';
  if (
    keys.length === 2 && keys[0] === 'type' && keys[1] === 'enum' &&
    value.type === 'string' && Array.isArray(value.enum) && value.enum.every(item => typeof item === 'string')
  ) {
    return `en(${value.enum.map(item => JSON.stringify(item)).join(', ')})`;
  }
  if (keys.length === 2 && keys[0] === 'type' && keys[1] === 'items' && value.type === 'array') {
    return `arr(${renderSchema(value.items, factories, indent)})`;
  }
  if (isObjSchema(value)) {
    const props = value.properties as JsonObject;
    const propKeys = Object.keys(props);
    if (propKeys.length === 0 && (value.required as string[]).length === 0 && value.additionalProperties === false) return 'obj({})';
    const entries = propKeys.map(key => `${formatKey(key)}: ${renderSchema(props[key], factories, nextIndent)}`);
    const singleProps = `{ ${entries.join(', ')} }`;
    const propsExpr = singleProps.length <= 90 && !singleProps.includes('\n')
      ? singleProps
      : `{\n${nextIndent}${entries.join(`,\n${nextIndent}`)}\n${indent}}`;
    const allRequired = arraysEqual(value.required, propKeys);
    if (allRequired && value.additionalProperties === false) return `obj(${propsExpr})`;
    if (value.additionalProperties === false) return `obj(${propsExpr}, ${JSON.stringify(value.required)})`;
    return `obj(${propsExpr}, ${allRequired ? 'undefined' : JSON.stringify(value.required)}, ${value.additionalProperties})`;
  }
  const properties = keys.map(key => `${formatKey(key)}: ${renderSchema(value[key], factories, nextIndent)}`);
  const single = `{ ${properties.join(', ')} }`;
  if (single.length <= 90 && !single.includes('\n')) return single;
  return `{\n${nextIndent}${properties.join(`,\n${nextIndent}`)}\n${indent}}`;
}

function renderContracts(contracts: readonly OperationContract[]): string {
  // Keep JSON serialization of optional properties and schema values identical.
  const records: JsonObject[] = JSON.parse(JSON.stringify(contracts));
  const objects = new Map<string, { value: JsonObject; count: number }>();
  for (const contract of records) {
    for (const field of schemaFields) countSchemaObjects(contract[field], objects);
  }
  const shared = [...objects].filter(([, object]) => object.count > 1);
  const factories = new Map(shared.map(([key], i) => [key, `s${i + 1}`]));
  // Factories reuse source definitions while giving every call fresh objects.
  const declarations = shared.map(([key, object]) => {
    const expr = renderSchema(object.value, factories, '', true);
    const body = expr.startsWith('{') ? `(${expr})` : expr;
    return `const ${factories.get(key)} = () => ${body};`;
  });

  const groups: Array<{ module: string; exportName: string; items: JsonObject[] }> = [];
  for (const record of records) {
    const last = groups.at(-1);
    if (last && last.module === record.module && last.exportName === record.exportName) last.items.push(record);
    else groups.push({ module: record.module as string, exportName: record.exportName as string, items: [record] });
  }

  const groupBlocks = groups.map(group => {
    const rows = group.items.map(record => {
      const extra: JsonObject = {};
      if (record.features !== undefined) extra.features = record.features;
      if (record.needs !== 'viewer') extra.needs = record.needs;
      const inferredCapability = Array.isArray(record.effects) && record.effects.length === 1 && record.effects[0] === 'read'
        ? 'read'
        : 'commands-and-edits';
      if (record.capability !== inferredCapability) extra.capability = record.capability;
      if (record.completion !== undefined) extra.completion = record.completion;
      if (record.implementation !== 'native-store') extra.implementation = record.implementation;
      if (record.policy !== undefined) extra.policy = record.policy;
      if (record.candidateOnly !== undefined) extra.candidateOnly = record.candidateOnly;
      const args = [
        JSON.stringify(record.id),
        JSON.stringify(record.owner),
        JSON.stringify(record.description),
        JSON.stringify(record.effects),
        renderSchema(record.inputSchema, factories, '    '),
        renderSchema(record.outputSchema, factories, '    '),
      ];
      if (Object.keys(extra).length > 0) args.push(JSON.stringify(extra));
      return `    [${args.join(', ')}]`;
    });
    return `  ...group(${JSON.stringify(group.module)}, ${JSON.stringify(group.exportName)}, [\n${rows.join(',\n')},\n  ])`;
  });

  return [
    "import type { OperationContract } from '../metadata';",
    'type JsonObj = Record<string, unknown>;',
    "const str = () => ({ type: 'string' });",
    "const num = () => ({ type: 'number' });",
    "const int = () => ({ type: 'integer' });",
    "const bool = () => ({ type: 'boolean' });",
    "const en = (...values: string[]) => ({ type: 'string', enum: values });",
    "const arr = (items: unknown) => ({ type: 'array', items });",
    'const obj = (properties: JsonObj, required = Object.keys(properties), additionalProperties = false) => ({',
    "  type: 'object', properties, required, additionalProperties,",
    '});',
    'type OpExtra = Partial<Pick<OperationContract, \'features\' | \'needs\' | \'capability\' | \'completion\' | \'implementation\' | \'policy\' | \'candidateOnly\'>>;',
    'type OpSpec = [string, string, string, OperationContract[\'effects\'], OperationContract[\'inputSchema\'], OperationContract[\'outputSchema\'], OpExtra?];',
    'const group = (module: string, exportName: string, specs: readonly OpSpec[]): OperationContract[] =>',
    '  specs.map(([id, owner, description, effects, inputSchema, outputSchema, extra]) => ({',
    '    id,',
    '    version: 1 as const,',
    '    owner,',
    '    ...(extra?.features !== undefined ? { features: [...extra.features] } : {}),',
    '    description,',
    "    needs: extra?.needs ?? 'viewer',",
    '    effects: [...effects],',
    "    capability: extra?.capability ?? (effects.length === 1 && effects[0] === 'read' ? 'read' : 'commands-and-edits'),",
    '    inputSchema,',
    '    outputSchema,',
    "    result: 'value' as const,",
    '    ...(extra?.completion !== undefined ? { completion: extra.completion } : {}),',
    "    implementation: extra?.implementation ?? 'native-store',",
    '    ...(extra?.policy !== undefined ? { policy: { ...extra.policy } } : {}),',
    '    ...(extra?.candidateOnly !== undefined ? { candidateOnly: extra.candidateOnly } : {}),',
    '    module,',
    '    exportName,',
    '  }));',
    ...declarations,
    'export const operationContracts: readonly OperationContract[] = [',
    groupBlocks.join(',\n'),
    '];',
    '',
  ].join('\n');
}

const directory = new URL('../apps/viewer/src/lib/agent-tools/operations/', import.meta.url);
const contracts: OperationContract[] = [];
const seen = new Set<string>();
for (const { module, exportName } of operationModules) {
  const loaded: Record<string, unknown> = await import(new URL(`${module}.ts`, directory).href);
  const entries = loaded[exportName];
  if (!Array.isArray(entries)) throw new Error(`Missing operation array: ${module}.${exportName}`);
  for (const entry of entries as Operation[]) {
    if (!entry.id || seen.has(entry.id)) throw new Error(`Missing or duplicate operation ID: ${entry.id}`);
    if (!entry.inputSchema || !entry.outputSchema || !entry.effects.length) throw new Error(`Incomplete contract: ${entry.id}`);
    try { compileOperationSchema(entry.inputSchema); compileOperationSchema(entry.outputSchema); }
    catch (error) { throw new Error(`Invalid schema for ${entry.id}`, { cause: error }); }
    seen.add(entry.id);
    const { id, version, owner, features, description, needs, effects, capability, inputSchema, outputSchema, result, completion, implementation, policy, candidateOnly } = entry;
    contracts.push({ id, version, owner, features, description, needs, effects, capability, inputSchema, outputSchema, result, completion, implementation, policy, candidateOnly, module, exportName });
  }
}
const bindings = [
  ...clashControlBindings.flatMap(row => row.operations),
  ...coreControlInventory.flatMap(row => row.controls.flatMap(control => control.operations)),
  ...analyticsControlInventory.flatMap(row => row.controls.flatMap(control => control.operations)),
  ...coordinationControlInventory.flatMap(row => row.operations),
  ...authoringControlBindings.flatMap(row => row.operations),
  ...appearanceNativeControlBindings.flatMap(row => row.operations),
  ...nativeExportRegistryInventory.flatMap(row => row.operations),
  ...Object.values(toolControlAudits).flatMap(row => row.operations),
];
for (const id of bindings) if (!seen.has(id)) throw new Error(`Control inventory refers to an unregistered operation: ${id}`);
const header = '/* This Source Code Form is subject to the terms of the Mozilla Public\n * License, v. 2.0. If a copy of the MPL was not distributed with this\n * file, You can obtain one at https://mozilla.org/MPL/2.0/. */\n\n// @generated by scripts/generate-viewer-operations.ts; do not edit.\n';
const data = header + renderContracts(contracts);
const loaders = header + 'export const operationLoaders: Record<string, () => Promise<Record<string, unknown>>> = {\n' + [...new Set(operationModules.map(entry => entry.module))].map(module => `  '${module}': () => import('../${module}'),`).join('\n') + '\n};\n';
// Keep coverage discovery independent of the toolbar's dialog implementations.
const exportIds = header + 'export const toolbarExportIds: readonly string[] = ' + JSON.stringify(EXPORT_COMMAND_IDS, null, 2) + ';\n';
const check = process.argv.includes('--check');
if (!check) mkdirSync(new URL('generated/', directory), { recursive: true });
for (const [name, content] of [['generated/contracts.ts', data], ['generated/loaders.ts', loaders], ['generated/export-command-ids.ts', exportIds]]) {
  const target = new URL(name, directory);
  if (check) {
    if (readFileSync(target, 'utf8') !== content) throw new Error(`Stale ${name}; run pnpm viewer:operations:update.`);
  } else writeFileSync(target, content);
}
console.log(`Viewer operations: ${contracts.length} contracts from ${operationModules.length} native arrays${check ? ' verified' : ' generated'}.`);
