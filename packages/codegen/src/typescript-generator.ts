/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript Code Generator
 *
 * Generates TypeScript interfaces, types, and schema registry from parsed EXPRESS schemas.
 */

import type {
  ExpressSchema,
  EntityDefinition,
  AttributeDefinition,
} from './generator-schema.js';
import {
  mapExpressTypeToTypeScript,
  generateTypeAliases,
  generateEnums,
  generateSelectTypes,
} from './typescript-type-emitters.js';
import { generateSchemaRegistryModules, type SchemaRegistryModules } from './typescript-schema-registry.js';

export interface GeneratedCode {
  entities: string;       // Entity interfaces
  types: string;          // Type aliases
  enums: string;          // Enum definitions
  selects: string;        // Union types
  schemaRegistry: string; // Runtime schema metadata
}

/**
 * Generate all TypeScript code from EXPRESS schema
 */
export function generateTypeScript(schema: ExpressSchema): GeneratedCode {
  return generateTypeScriptWithRegistry(schema).code;
}

/**
 * {@link generateTypeScript} plus the registry's modules, so a caller that also
 * writes the split files does not build the registry a second time.
 */
export function generateTypeScriptWithRegistry(
  schema: ExpressSchema
): { code: GeneratedCode; registryModules: SchemaRegistryModules } {
  const registryModules = generateSchemaRegistryModules(schema);
  const code: GeneratedCode = {
    entities: generateEntityInterfaces(schema),
    types: generateTypeAliases(schema),
    enums: generateEnums(schema),
    selects: generateSelectTypes(schema),
    schemaRegistry: registryModules.selfContained,
  };
  return { code, registryModules };
}

/**
 * Generate entity interfaces
 */
function generateEntityInterfaces(schema: ExpressSchema): string {
  // Collect type, enum, and select names - filtering types that are also enums/selects
  const enumNamesSet = new Set(schema.enums.map(e => e.name));
  const selectNamesSet = new Set(schema.selects.map(s => s.name));

  // Sort entities by dependency order (parents before children) and build the
  // body first so only types/enums/selects referenced by entity interfaces are
  // imported (keeps generated entities.ts clean under --noUnusedLocals).
  const sortedEntities = topologicalSort(schema.entities);
  const referenced = new Set<string>();
  const body = sortedEntities.map(e => generateEntityInterface(e, referenced)).join('\n\n') + (sortedEntities.length > 0 ? '\n\n' : '');

  // Types to import from types.ts (exclude those that are enums or selects)
  const typeNames = schema.types
    .filter(t => !enumNamesSet.has(t.name) && !selectNamesSet.has(t.name) && referenced.has(t.name))
    .map(t => t.name);
  const enumNames = schema.enums.map(e => e.name).filter(name => referenced.has(name));
  const selectNames = schema.selects.map(s => s.name).filter(name => referenced.has(name));

  let code = `/**
 * IFC Entity Interfaces
 * Generated from EXPRESS schema: ${schema.name}
 *
 * DO NOT EDIT - This file is auto-generated
 */

`;

  // Add imports for types, enums, and selects
  if (typeNames.length > 0) {
    code += `import type {\n  ${typeNames.join(',\n  ')},\n} from './types.js';\n\n`;
  }

  if (enumNames.length > 0) {
    code += `import type {\n  ${enumNames.join(',\n  ')},\n} from './enums.js';\n\n`;
  }

  if (selectNames.length > 0) {
    code += `import type {\n  ${selectNames.join(',\n  ')},\n} from './selects.js';\n\n`;
  }

  code += body;

  return `${code.trimEnd()}\n`;
}

/**
 * Generate a single entity interface
 */
function generateEntityInterface(entity: EntityDefinition, referenced: Set<string>): string {
  let code = '';

  // Add JSDoc comment
  code += `/**\n * ${entity.name}\n`;
  if (entity.isAbstract) {
    code += ` * @abstract\n`;
  }
  if (entity.supertype) {
    code += ` * @extends ${entity.supertype}\n`;
  }
  code += ` */\n`;

  // Generate interface
  code += `export interface ${entity.name}`;

  // Add extends clause
  if (entity.supertype) {
    code += ` extends ${entity.supertype}`;
  }

  code += ` {\n`;

  // Add attributes (only this level, not inherited)
  for (const attr of entity.attributes) {
    code += generateAttribute(attr, referenced);
  }

  code += `}`;

  return code;
}

/**
 * Generate an attribute declaration
 */
function generateAttribute(attr: AttributeDefinition, referenced: Set<string>): string {
  let code = `  ${attr.name}`;

  // Add optional marker
  if (attr.optional) {
    code += '?';
  }

  code += ': ';

  // Map EXPRESS type to TypeScript type
  let tsType = mapExpressTypeToTypeScript(attr.type);
  for (const ident of tsType.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? []) referenced.add(ident);

  // Wrap in array if needed
  // Note: attr.type may already contain [] for nested collections from the parser
  if (attr.isArray || attr.isList || attr.isSet) {
    // Parenthesize union element types so `boolean | null` becomes
    // `(boolean | null)[]` rather than the precedence-misparsed `boolean | null[]`.
    tsType = /\|/.test(tsType) ? `(${tsType})[]` : `${tsType}[]`;
  }

  code += tsType;
  code += ';\n';

  return code;
}

/**
 * Topological sort of entities by dependency order
 * Ensures parent entities are generated before children
 */
function topologicalSort(entities: EntityDefinition[]): EntityDefinition[] {
  const sorted: EntityDefinition[] = [];
  const visited = new Set<string>();

  function visit(entity: EntityDefinition) {
    if (visited.has(entity.name)) {
      return;
    }

    visited.add(entity.name);

    // Visit parent first
    if (entity.supertype) {
      const parent = entities.find(e => e.name === entity.supertype);
      if (parent) {
        visit(parent);
      }
    }

    sorted.push(entity);
  }

  for (const entity of entities) {
    visit(entity);
  }

  return sorted;
}

/**
 * Write generated code to files
 */
export function writeGeneratedFiles(
  code: GeneratedCode,
  outputDir: string
): { entities: string; types: string; enums: string; selects: string; schema: string } {
  return {
    entities: `${outputDir}/entities.ts`,
    types: `${outputDir}/types.ts`,
    enums: `${outputDir}/enums.ts`,
    selects: `${outputDir}/selects.ts`,
    schema: `${outputDir}/schema-registry.ts`,
  };
}
