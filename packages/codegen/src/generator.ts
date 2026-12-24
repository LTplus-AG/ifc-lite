/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * High-level Code Generator
 *
 * Orchestrates code generation from EXPRESS schemas to:
 * - TypeScript interfaces and types
 * - TypeScript type IDs (CRC32)
 * - TypeScript serialization helpers
 * - Rust types and type IDs
 */

import { ENTITIES_IFC4, IFC_DATA_TYPES } from '@ifc-lite/data';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { parseExpressSchema } from './generator-schema.js';
import { generateTypeScript, type GeneratedCode } from './typescript-generator.js';
import { generateSchemaRegistryFiles, SCHEMA_REGISTRY_DECODER_FILE } from './typescript-schema-registry.js';
import { generateTypeIds } from './type-ids-generator.js';
import { generateSerializers } from './serialization-generator.js';
import { generateRust } from './rust-generator.js';
import { findCollisions } from './crc32.js';
import { entityCatalogSchema, mergeTypeUniverse } from './rust-schema-queries.js';
import { generateSlots, slotSchemaOf } from './rust-slot-emitter.js';
import { parseRenames } from './rust-slot-renames.js';

export interface FullGeneratedCode extends GeneratedCode {
  typeIds: string;
  serializers: string;
}

export interface GeneratorOptions {
  /** Generate Rust output */
  rust?: boolean;
  /** Rust output directory (relative to outputDir or absolute) */
  rustDir?: string;
  /** Keep generated Rust types visible only inside their consuming crate. */
  rustCratePrivate?: boolean;
  /** Additional EXPRESS files whose entity names extend the Rust IfcType universe. */
  rustSupplementalSchemaPaths?: string[];
  /**
   * Additional EXPRESS files (every bundled release other than the canonical
   * one) whose attribute positions feed the generated Rust slots
   * (`slots.rs`). Slots are emitted only when this and
   * `rustSlotRenamesPath` are both given, and never for a crate-private run.
   */
  rustSlotSchemaPaths?: string[];
  /** The rename table (`renames` and `moves`) for the slot generator. */
  rustSlotRenamesPath?: string;
  /** Skip type ID collision check */
  skipCollisionCheck?: boolean;
}

/**
 * Generate all code from an EXPRESS schema file
 */
export function generateFromFile(
  schemaPath: string,
  outputDir: string,
  options: GeneratorOptions = {}
): FullGeneratedCode {
  // Read schema file
  const content = readFileSync(schemaPath, 'utf-8');

  // Generate code
  return generateFromSchema(content, outputDir, options);
}

/**
 * Generate all code from EXPRESS schema content
 */
export function generateFromSchema(
  schemaContent: string,
  outputDir: string,
  options: GeneratorOptions = {}
): FullGeneratedCode {
  // Normalize line endings so a CRLF (or lone-CR) source file can never leak
  // a stray \r into a generated string literal downstream (#4220). This is
  // the single boundary both generateFromFile and direct callers funnel
  // through before the content reaches the parser.
  schemaContent = schemaContent.replace(/\r\n?/g, '\n');

  console.log('📖 Parsing EXPRESS schema...');
  const schema = parseExpressSchema(schemaContent);
  const rustSupplementalSchemas = options.rust
    ? [
        ...(options.rustSupplementalSchemaPaths ?? []).map((path) =>
          parseExpressSchema(readFileSync(path, 'utf-8').replace(/\r\n?/g, '\n'))
        ),
        // The IFC4-family catalog widens the CANONICAL exact-name universe
        // (#4203); a crate-private per-schema registry is exactly its own
        // schema and must not be widened, or `attribute_names_for_schema`
        // could answer for a class the declared FILE_SCHEMA never knew.
        ...(options.rustCratePrivate ? [] : [entityCatalogSchema('IFC4_FAMILY', ENTITIES_IFC4, IFC_DATA_TYPES)]),
      ]
    : [];

  console.log(`✓ Parsed ${schema.name}`);
  console.log(`  - ${schema.entities.length} entities`);
  console.log(`  - ${schema.types.length} types`);
  console.log(`  - ${schema.enums.length} enums`);
  console.log(`  - ${schema.selects.length} selects`);

  // Check for CRC32 collisions
  if (!options.skipCollisionCheck) {
    console.log('\n🔍 Checking for CRC32 collisions...');
    const entityNames = [...schema.entities];
    const knownNames = new Set(entityNames.map((entity) => entity.name.toUpperCase()));
    for (const supplemental of rustSupplementalSchemas) {
      for (const entity of supplemental.entities) {
        if (!knownNames.has(entity.name.toUpperCase())) {
          entityNames.push(entity);
          knownNames.add(entity.name.toUpperCase());
        }
      }
    }
    const collisions = findCollisions(entityNames.map((entity) => entity.name));
    if (collisions.size > 0) {
      console.warn('⚠️  CRC32 collisions detected:');
      for (const [hash, names] of collisions) {
        console.warn(`   ${hash}: ${names.join(', ')}`);
      }
    } else {
      console.log('  ✓ No collisions');
    }
  }

  console.log('\n🔨 Generating TypeScript code...');
  const tsCode = generateTypeScript(schema);
  const typeIds = generateTypeIds(schema);
  const serializers = generateSerializers(schema);

  console.log('💾 Writing TypeScript files...');

  // Create output directory
  mkdirSync(outputDir, { recursive: true });

  // Write TypeScript files
  writeFileSync(`${outputDir}/entities.ts`, tsCode.entities);
  console.log(`  ✓ ${outputDir}/entities.ts`);

  writeFileSync(`${outputDir}/types.ts`, tsCode.types);
  console.log(`  ✓ ${outputDir}/types.ts`);

  writeFileSync(`${outputDir}/enums.ts`, tsCode.enums);
  console.log(`  ✓ ${outputDir}/enums.ts`);

  writeFileSync(`${outputDir}/selects.ts`, tsCode.selects);
  console.log(`  ✓ ${outputDir}/selects.ts`);

  // `tsCode.schemaRegistry`, the string callers get, carries its decoder itself.
  const registryFiles = generateSchemaRegistryFiles(schema);
  writeFileSync(`${outputDir}/schema-registry.ts`, registryFiles.registry);
  console.log(`  ✓ ${outputDir}/schema-registry.ts`);

  writeFileSync(`${outputDir}/${SCHEMA_REGISTRY_DECODER_FILE}`, registryFiles.decoder);
  console.log(`  ✓ ${outputDir}/${SCHEMA_REGISTRY_DECODER_FILE}`);

  writeFileSync(`${outputDir}/type-ids.ts`, typeIds);
  console.log(`  ✓ ${outputDir}/type-ids.ts`);

  writeFileSync(`${outputDir}/serializers.ts`, serializers);
  console.log(`  ✓ ${outputDir}/serializers.ts`);

  // Write index file
  const indexContent = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generated IFC Schema: ${schema.name}
 *
 * DO NOT EDIT - This file is auto-generated by @ifc-lite/codegen
 */

export * from './entities.js';
export * from './types.js';
export * from './enums.js';
export * from './selects.js';
export * from './schema-registry.js';
export * from './type-ids.js';
export * from './serializers.js';
`;
  writeFileSync(`${outputDir}/index.ts`, indexContent);
  console.log(`  ✓ ${outputDir}/index.ts`);

  // Generate Rust code if requested
  if (options.rust) {
    console.log('\n🦀 Generating Rust code...');
    const rustCode = generateRust(schema, rustSupplementalSchemas, options.rustCratePrivate);
    // Use absolute path directly, or join relative path with outputDir
    const rustDir = options.rustDir
      ? isAbsolute(options.rustDir)
        ? options.rustDir
        : join(outputDir, options.rustDir)
      : join(outputDir, 'rust');

    mkdirSync(rustDir, { recursive: true });

    writeFileSync(`${rustDir}/type_ids.rs`, rustCode.typeIds);
    console.log(`  ✓ ${rustDir}/type_ids.rs`);

    writeFileSync(`${rustDir}/schema.rs`, rustCode.schema);
    console.log(`  ✓ ${rustDir}/schema.rs`);

    const emitSlots =
      !options.rustCratePrivate && !!options.rustSlotSchemaPaths?.length && !!options.rustSlotRenamesPath;
    if (options.rustSlotSchemaPaths?.length && !options.rustSlotRenamesPath) {
      throw new Error('--rust-slot-schema needs --rust-slot-renames');
    }
    if (emitSlots) {
      const others = options.rustSlotSchemaPaths!.map((path) => {
        const parsed = parseExpressSchema(readFileSync(path, 'utf-8').replace(/\r\n?/g, '\n'));
        return { version: slotSchemaOf(parsed.name), schema: parsed };
      });
      const renames = parseRenames(JSON.parse(readFileSync(options.rustSlotRenamesPath!, 'utf-8')));
      const universe = mergeTypeUniverse(schema, rustSupplementalSchemas);
      const slots = generateSlots({ version: slotSchemaOf(schema.name), schema }, others, universe.entities, renames);
      writeFileSync(`${rustDir}/slots.rs`, slots.slots);
      console.log(`  ✓ ${rustDir}/slots.rs`);
      writeFileSync(`${rustDir}/slots_table.rs`, slots.table);
      console.log(`  ✓ ${rustDir}/slots_table.rs`);
    }

    // Write mod.rs
    const modContent = options.rustCratePrivate
      ? `// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Auto-generated IFC Schema Types
//!
//! Generated from EXPRESS schema: ${schema.name}
//!
//! DO NOT EDIT - This file is auto-generated by @ifc-lite/codegen

mod type_ids;
mod schema;

// The full generated ID universe is intentionally available to sibling modules.
#[allow(unused_imports)]
pub(crate) use type_ids::*;
pub(crate) use schema::*;
`
      : `// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Auto-generated IFC Schema Types
//!
//! Generated from EXPRESS schema: ${schema.name}
//!
//! DO NOT EDIT - This file is auto-generated by @ifc-lite/codegen

pub(crate) mod ifc2x3;
pub(crate) mod ifc4;
pub(crate) mod ifc4x1;
pub(crate) mod ifc4x2;
mod schema;
pub(crate) mod schema_registry;
${options.rustSlotSchemaPaths?.length ? 'pub(crate) mod slots;\n#[cfg(test)]\npub(crate) mod slots_table;\n' : ''}mod type_ids;

pub use type_ids::*;
pub use schema::{IfcType, UnknownIfcType, ALL as IFC_TYPES};
#[cfg(test)]
pub(crate) use schema::SUPPLEMENTAL as SUPPLEMENTAL_IFC_TYPES;
pub use schema_registry::{
    attribute_names_for_schema, entity_info_for_schema, is_subtype_of_for_schema, SchemaEntityInfo,
    SchemaVersion,
};
`;
    writeFileSync(`${rustDir}/mod.rs`, modContent);
    console.log(`  ✓ ${rustDir}/mod.rs`);
  }

  // Write test-compile file
  const testCompileContent = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type-check test file
 * This file is used to verify the generated types compile correctly.
 *
 * DO NOT EDIT - This file is auto-generated
 */

import type { IfcWall, IfcProject, IfcExtrudedAreaSolid } from './entities.js';
import { TYPE_IDS, getTypeId, getTypeName } from './type-ids.js';
import { SCHEMA_REGISTRY, getEntityMetadata } from './schema-registry.js';
import { toStepLine, serializeValue, ref, enumVal, type StepEntity } from './serializers.js';

// Compile-time interface smoke check
const typeCheckProbe: [IfcWall | null, IfcProject | null, IfcExtrudedAreaSolid | null] = [null, null, null];

// Test type IDs
const wallId: number = TYPE_IDS.IfcWall;
const projectId: number = TYPE_IDS.IfcProject;

// Test ID lookup
const wallIdFromName = getTypeId('IfcWall');
const nameFromId = getTypeName(wallId);

// Test schema registry
const wallMeta = getEntityMetadata('IfcWall');
const wallAttrs = wallMeta?.allAttributes;

// Test serialization
const testEntity: StepEntity = {
  expressId: 1,
  type: 'IfcProject',
  GlobalId: '0YvctVUKr0kugbFTf53O9L',
  OwnerHistory: ref(2),
  Name: 'Test Project',
  Description: null,
  ObjectType: null,
  LongName: null,
  Phase: null,
  RepresentationContexts: [ref(3)],
  UnitsInContext: ref(4),
};

const stepLine = toStepLine(testEntity);

console.log('✓ All types compile correctly', {
  typeCheckProbe,
  wallId,
  projectId,
  wallIdFromName,
  nameFromId,
  registrySize: Object.keys(SCHEMA_REGISTRY.entities).length,
  wallAttrCount: wallAttrs?.length ?? 0,
  sampleEnum: serializeValue(enumVal('ELEMENT')),
  stepLine,
});
`;
  writeFileSync(`${outputDir}/test-compile.ts`, testCompileContent);
  console.log(`  ✓ ${outputDir}/test-compile.ts`);

  console.log('\n✨ Code generation complete!');

  return {
    ...tsCode,
    typeIds,
    serializers,
  };
}

/**
 * Generate code for IFC4, IFC4X3 and IFC2X3 schemas
 */
export function generateAll(
  schemasDir: string,
  outputBaseDir: string,
  options: GeneratorOptions = {}
): void {
  const schemas = [
    { name: 'IFC4', file: 'IFC4_ADD2_TC1.exp', dir: 'ifc4' },
    { name: 'IFC4X3', file: 'IFC4X3.exp', dir: 'ifc4x3' },
    { name: 'IFC2X3', file: 'IFC2X3_TC1.exp', dir: 'ifc2x3' },
  ];

  for (const schema of schemas) {
    const schemaPath = join(schemasDir, schema.file);
    if (existsSync(schemaPath)) {
      console.log(`\n${'='.repeat(60)}`);
      console.log(`Processing ${schema.name}...`);
      console.log(`${'='.repeat(60)}\n`);

      const outputDir = join(outputBaseDir, schema.dir);
      generateFromFile(schemaPath, outputDir, options);
    } else {
      console.warn(`⚠️  Schema file not found: ${schemaPath}`);
    }
  }
}
