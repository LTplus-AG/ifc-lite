/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * EXPRESS-to-TypeScript type, alias, enum, and select emitters.
 */

import type {
  ExpressSchema,
  EnumDefinition,
} from './generator-schema.js';

/**
 * Map EXPRESS types to TypeScript types
 */
export function mapExpressTypeToTypeScript(expressType: string): string {
  // Handle basic EXPRESS types
  const typeMap: Record<string, string> = {
    REAL: 'number',
    INTEGER: 'number',
    NUMBER: 'number',
    BOOLEAN: 'boolean',
    LOGICAL: 'boolean | null',
    STRING: 'string',
    BINARY: 'string',
  };

  // Handle STRING(N) and STRING(N) FIXED patterns
  if (/^STRING\s*\(/i.test(expressType)) {
    return 'string';
  }

  // Handle BINARY(N) patterns
  if (/^BINARY\s*\(/i.test(expressType)) {
    return 'string';
  }

  // Handle LIST [N:?] OF X, SET [N:?] OF X, ARRAY [N:M] OF X patterns
  const collectionMatch = expressType.match(/^(LIST|SET|ARRAY)\s*\[.*?\]\s*OF\s+(.+)$/i);
  if (collectionMatch) {
    const innerType = mapExpressTypeToTypeScript(collectionMatch[2].trim());
    // Parenthesize union element types to preserve `(union)[]` precedence.
    return /\|/.test(innerType) ? `(${innerType})[]` : `${innerType}[]`;
  }

  // Handle ENUMERATION OF (...) - these should be handled by enum generation
  if (/^ENUMERATION\s+OF/i.test(expressType)) {
    return 'string'; // Fallback to string for inline enumerations
  }

  // Check if it's a measure type (ends with Measure)
  if (expressType.endsWith('Measure')) {
    return 'number';
  }

  // Check if it's a simple type in our map
  const upperType = expressType.toUpperCase();
  if (typeMap[upperType]) {
    return typeMap[upperType];
  }

  // Check for IFC types
  if (expressType.startsWith('Ifc')) {
    return expressType;
  }

  // Default: use as-is (likely a custom type or entity reference)
  return expressType;
}

/**
 * Generate type aliases
 */
export function generateTypeAliases(schema: ExpressSchema): string {
  // Collect entity names and type names
  const entityNames = new Set(schema.entities.map(e => e.name));
  const enumNames = new Set(schema.enums.map(e => e.name));
  const selectNames = new Set(schema.selects.map(s => s.name));

  // Filter out types that are also defined as enums or selects (they have separate files)
  const typesToGenerate = schema.types.filter(
    t => !enumNames.has(t.name) && !selectNames.has(t.name)
  );

  // Track referenced entities
  const referencedEntities = new Set<string>();

  for (const type of typesToGenerate) {
    const mapped = mapExpressTypeToTypeScript(type.underlyingType);
    // Check if the underlying type or array element type is an entity
    const baseType = mapped.replace(/\[\]$/, '');
    if (entityNames.has(baseType)) {
      referencedEntities.add(baseType);
    }
  }

  let code = `/**
 * IFC Type Aliases
 * Generated from EXPRESS schema: ${schema.name}
 *
 * DO NOT EDIT - This file is auto-generated
 */

`;

  // Add imports for referenced entities (circular but allowed with import type)
  if (referencedEntities.size > 0) {
    const sortedEntities = Array.from(referencedEntities).sort();
    code += `import type {\n  ${sortedEntities.join(',\n  ')},\n} from './entities.js';\n\n`;
  }

  for (const type of typesToGenerate) {
    code += `/** ${type.name} */\n`;
    code += `export type ${type.name} = ${mapExpressTypeToTypeScript(type.underlyingType)};\n\n`;
  }

  return code;
}

/**
 * Generate enum definitions
 */
export function generateEnums(schema: ExpressSchema): string {
  let code = `/**
 * IFC Enumerations
 * Generated from EXPRESS schema: ${schema.name}
 *
 * DO NOT EDIT - This file is auto-generated
 */

`;

  for (const enumDef of schema.enums) {
    code += generateEnum(enumDef);
    code += '\n\n';
  }

  return code;
}

/**
 * Generate a single enum
 */
function generateEnum(enumDef: EnumDefinition): string {
  let code = `/** ${enumDef.name} */\n`;
  code += `export enum ${enumDef.name} {\n`;

  for (const value of enumDef.values) {
    // Convert to PascalCase for enum member
    const memberName = value.toUpperCase();
    code += `  ${memberName} = '${value}',\n`;
  }

  code += `}`;

  return code;
}

/**
 * Generate SELECT type unions
 */
export function generateSelectTypes(schema: ExpressSchema): string {
  // Collect referenced types from selects
  const entityNames = new Set(schema.entities.map(e => e.name));
  const enumNames = new Set(schema.enums.map(e => e.name));
  const selectNames = new Set(schema.selects.map(s => s.name));
  // Types in types.ts (filtered: not enums, not selects)
  const typeNames = new Set(
    schema.types
      .filter(t => !enumNames.has(t.name) && !selectNames.has(t.name))
      .map(t => t.name)
  );

  // Track which names are referenced in selects
  const referencedEntities = new Set<string>();
  const referencedTypes = new Set<string>();
  const referencedEnums = new Set<string>();

  for (const select of schema.selects) {
    for (const typeName of select.types) {
      const mapped = mapExpressTypeToTypeScript(typeName);
      if (entityNames.has(mapped)) {
        referencedEntities.add(mapped);
      } else if (typeNames.has(mapped)) {
        referencedTypes.add(mapped);
      } else if (enumNames.has(mapped)) {
        referencedEnums.add(mapped);
      }
      // Selects referencing other selects are fine - they're in the same file
    }
  }

  let code = `/**
 * IFC SELECT Types (Unions)
 * Generated from EXPRESS schema: ${schema.name}
 *
 * DO NOT EDIT - This file is auto-generated
 */

`;

  // Add imports for entities (circular but allowed with import type)
  if (referencedEntities.size > 0) {
    const sortedEntities = Array.from(referencedEntities).sort();
    code += `import type {\n  ${sortedEntities.join(',\n  ')},\n} from './entities.js';\n\n`;
  }

  // Add imports for types
  if (referencedTypes.size > 0) {
    const sortedTypes = Array.from(referencedTypes).sort();
    code += `import type {\n  ${sortedTypes.join(',\n  ')},\n} from './types.js';\n\n`;
  }

  // Add imports for enums
  if (referencedEnums.size > 0) {
    const sortedEnums = Array.from(referencedEnums).sort();
    code += `import type {\n  ${sortedEnums.join(',\n  ')},\n} from './enums.js';\n\n`;
  }

  for (const select of schema.selects) {
    code += `/** ${select.name} */\n`;
    code += `export type ${select.name} = `;

    // Join types with |
    const tsTypes = select.types.map(t => mapExpressTypeToTypeScript(t));
    code += tsTypes.join(' | ');

    code += ';\n\n';
  }

  return code;
}
