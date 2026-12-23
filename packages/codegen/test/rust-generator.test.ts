/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the Rust generator (packages/codegen/src/rust-generator.ts).
 *
 * This emitter produces `rust/core/src/generated/type_ids.rs` and
 * `rust/core/src/generated/schema.rs` — the Rust core's entire notion of what
 * an IFC type IS. Before these tests the whole 700-line module had no test at
 * all: a mutation that emitted `pub const IfcWall` instead of `pub const
 * IFCWALL`, or that lower-cased the `from_str` match arms, produced a green
 * `pnpm test` in this package and only exploded (or, worse, silently
 * mis-classified every entity) the next time someone regenerated the Rust.
 *
 * The identifier CASING rules are the load-bearing part and are pinned in both
 * directions here:
 *   - `type_ids.rs` constants are SCREAMING_CASE (`IFCWALL`), Rust's const
 *     convention.
 *   - `IfcType` enum variants keep the schema's PascalCase (`IfcWall`).
 *   - `from_str` matches on the UPPERCASED name, because it is called with
 *     `s.to_uppercase()`.
 *   - `as_str()` returns the UPPERCASE STEP spelling; `name()` returns the
 *     PascalCase display spelling. These two must not collapse into each other.
 */

import { describe, it, expect } from 'vitest';
import { parseExpressSchema } from '../src/index.js';
import { generateRust } from '../src/rust-generator.js';
import { crc32 } from '../src/crc32.js';
import {
  buildNameTable,
  canonicalNameHash,
  generateTypeNameParser,
  nameBucket,
  nameSlot,
} from '../src/rust-type-name-parser.js';
import { mergeTypeUniverse } from '../src/rust-schema-queries.js';
import { readLayouts } from './rust-layout-tables.js';

const SCHEMA_SRC = `
  SCHEMA TEST_RUST;

  TYPE IfcGloballyUniqueId = STRING(22);
  END_TYPE;

  TYPE IfcWallTypeEnum = ENUMERATION OF (STANDARD, NOTDEFINED);
  END_TYPE;

  TYPE IfcObjectDefinition = SELECT (IfcWall);
  END_TYPE;

  ENTITY IfcRoot
    ABSTRACT;
    GlobalId : IfcGloballyUniqueId;
  END_ENTITY;

  ENTITY IfcWall
    SUBTYPE OF (IfcRoot);
    PredefinedType : OPTIONAL IfcWallTypeEnum;
  END_ENTITY;

  ENTITY IfcRelAggregates
    SUBTYPE OF (IfcRoot);
    RelatingObject : IfcObjectDefinition;
  END_ENTITY;

  END_SCHEMA;
`;

const schema = parseExpressSchema(SCHEMA_SRC);
const rust = generateRust(schema);
const cratePrivateRust = generateRust(schema, [], true);

const LEGACY_SCHEMA_SRC = `
  SCHEMA TEST_LEGACY;

  ENTITY IfcLegacyDoorStyle
    SUBTYPE OF (IfcRoot);
    LegacyOperation : OPTIONAL STRING;
  END_ENTITY;

  END_SCHEMA;
`;

describe('generateRust — type_ids.rs', () => {
  it('emits SCREAMING_CASE constants, not the PascalCase entity name', () => {
    expect(rust.typeIds).toContain(`pub const IFCWALL: u32 = ${crc32('IfcWall')};`);
    // Both directions: the PascalCase spelling must NOT be emitted as a const.
    expect(rust.typeIds).not.toContain('pub const IfcWall:');
  });

  it('emits the CRC32 of the entity name, not of some other spelling', () => {
    // crc32() upcases internally, so IfcWall and IFCWALL hash identically; the
    // value pinned here is the real one shipped in the generated Rust.
    expect(crc32('IfcWall')).toBe(2391406946);
    expect(rust.typeIds).toContain('pub const IFCWALL: u32 = 2391406946;');
  });

  it('covers every entity in the schema exactly once', () => {
    for (const entity of schema.entities) {
      const line = `pub const ${entity.name.toUpperCase()}: u32 = ${crc32(entity.name)};\n`;
      expect(rust.typeIds.split(line).length - 1, entity.name).toBe(1);
    }
  });

  it('stamps the schema name into the module banner', () => {
    expect(rust.typeIds).toContain('Generated from EXPRESS schema: TEST_RUST');
  });
});

describe('generateRust — schema.rs IfcType enum', () => {
  it('declares variants in PascalCase, not SCREAMING_CASE', () => {
    expect(rust.schema).toContain('    IfcWall,\n');
    expect(rust.schema).not.toContain('    IFCWALL,\n');
  });

  it('emits one perfect-hash slot per uppercase schema name', () => {
    const { slots } = buildNameTable(['IFCRELAGGREGATES', 'IFCROOT', 'IFCWALL']);
    const enumBody = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const variants = [...enumBody.matchAll(/^\s+(Ifc[A-Za-z0-9]+),$/gm)].map((m) => m[1]);
    const slotTagsRaw = rust.schema.match(/const SLOT_TAGS: \[u16; 3\] = \[([^\]]+)\];/)?.[1];
    expect(slotTagsRaw).toBeDefined();
    const slotTags = slotTagsRaw!.split(',').map((s) => Number(s.trim()));
    expect(slotTags).toHaveLength(3);
    for (const [tag, variant] of variants.entries()) {
      expect(slotTags[slots.indexOf(variant.toUpperCase())]).toBe(tag);
    }
    // The slot's own UPPERCASE spelling, not the hash, decides a hit.
    expect(rust.schema).toContain('(Self::known_upper_by_tag(tag) == s).then(|| unsafe { Self::from_known_tag(tag) })');
    expect(rust.schema).toContain('if !(7..=16).contains(&s.len()) {');
  });

  it('hashes names with the same word hash the Rust twin uses (#7914)', () => {
    // Pinned values, checked against the Rust twin: the short (<8 bytes),
    // one-word, multi-word and longest-keyword paths.
    expect(canonicalNameHash('IFCWALL')).toBe(0x11910e62d26b7d80n);
    expect(canonicalNameHash('IFCSLAB1')).toBe(0x64e05037afdcfc42n);
    expect(canonicalNameHash('IFCCARTESIANPOINT')).toBe(0x890facf81f35a55n);
    expect(canonicalNameHash('IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM')).toBe(0x5212d2e531bf5494n);
    expect(rust.schema).toContain('fn canonical_name_hash(bytes: &[u8]) -> u64 {');
    expect(rust.schema).toContain('const K: u64 = 0x9e37_79b9_7f4a_7c15;');
    expect(() => canonicalNameHash('IFC')).toThrow(/at least 4 bytes/);
    expect(() => canonicalNameHash('IFCWÄLL')).toThrow(/ASCII/);
  });

  it('places every name on the slot the generated lookup computes', () => {
    // Many similar names stress the displacement search like a real schema.
    const names = Array.from({ length: 1200 }, (_, i) => `IFC${'ABCDEFGH'[i % 8]}NAME${i}${'XYZ'.repeat(i % 7)}`);
    const { displacements, slots } = buildNameTable(names);
    expect(new Set(slots).size).toBe(names.length);
    expect(slots).toHaveLength(names.length);
    for (const name of names) {
      const hash = canonicalNameHash(name);
      const displacement = displacements[nameBucket(hash, displacements.length)];
      expect(displacement).toBeLessThanOrEqual(0xffff);
      expect(slots[nameSlot(hash, displacement, names.length)]).toBe(name);
    }
  });

  it('refuses to generate two names that share a hash', () => {
    expect(() => generateTypeNameParser({
      ...schema,
      entities: [schema.entities[0], schema.entities[0]],
    })).toThrow(/canonical_name_hash collision/);
  });

  it('maps from_id on the CRC32 id', () => {
    const enumBody = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const variants = [...enumBody.matchAll(/^    (Ifc[A-Za-z0-9_]+),$/gm)].map((m) => m[1]);
    const wallTag = variants.indexOf('IfcWall');
    expect(wallTag).toBeGreaterThanOrEqual(0);
    const keysRaw = rust.schema.match(/const KNOWN_ID_KEYS: \[u32; 3\] = \[([^\]]+)\];/)?.[1];
    const tagsRaw = rust.schema.match(/const KNOWN_ID_TAGS: \[u16; 3\] = \[([^\]]+)\];/)?.[1];
    expect(keysRaw).toBeDefined();
    expect(tagsRaw).toBeDefined();
    const keys = keysRaw!.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    const tags = tagsRaw!.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    const wallKeyIdx = keys.indexOf(crc32('IfcWall'));
    expect(wallKeyIdx).toBeGreaterThanOrEqual(0);
    expect(tags[wallKeyIdx]).toBe(wallTag);
    expect(rust.schema).toContain('Self::KNOWN_ID_KEYS\n            .binary_search(&id)');
  });

  it('id() round-trips the same constant that type_ids.rs exports', () => {
    const enumBody = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const variants = [...enumBody.matchAll(/^    (Ifc[A-Za-z0-9_]+),$/gm)].map((m) => m[1]);
    const wallTag = variants.indexOf('IfcWall');
    expect(wallTag).toBeGreaterThanOrEqual(0);
    const idsRaw = rust.schema.match(/const KNOWN_IDS: \[u32; 3\] = \[([^\]]+)\];/)?.[1];
    expect(idsRaw).toBeDefined();
    const ids = idsRaw!.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    expect(ids[wallTag]).toBe(crc32('IfcWall'));
    expect(rust.typeIds).toContain(`pub const IFCWALL: u32 = ${crc32('IfcWall')};`);
  });

  it('keeps as_str() UPPERCASE and name() PascalCase (they must not collapse)', () => {
    const enumBody = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const variants = [...enumBody.matchAll(/^    (Ifc[A-Za-z0-9_]+),$/gm)].map((m) => m[1]);
    const wallTag = variants.indexOf('IfcWall');
    expect(wallTag).toBeGreaterThanOrEqual(0);
    const upperBlob = rust.schema.match(/const KNOWN_UPPER_BLOB: &'static str = "([^"]+)";/)?.[1];
    const nameBlob = rust.schema.match(/const KNOWN_NAME_BLOB: &'static str = "([^"]+)";/)?.[1];
    const offsetsRaw = rust.schema.match(/const KNOWN_NAME_OFFSETS: \[u(?:16|32); \d+\] = \[([^\]]+)\];/)?.[1];
    expect(upperBlob).toBeDefined();
    expect(nameBlob).toBeDefined();
    expect(offsetsRaw).toBeDefined();
    const offsets = offsetsRaw!.split(',').map((s) => Number(s.trim()));
    expect(upperBlob!.slice(offsets[wallTag], offsets[wallTag + 1])).toBe('IFCWALL');
    expect(nameBlob!.slice(offsets[wallTag], offsets[wallTag + 1])).toBe('IfcWall');
  });

  it('emits a parent() table entry only for entities that declare SUBTYPE OF', () => {
    const enumBody = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1] ?? '';
    const variants = [...enumBody.matchAll(/^    (Ifc[A-Za-z0-9_]+),$/gm)].map((m) => m[1]);
    const wallTag = variants.indexOf('IfcWall');
    const rootTag = variants.indexOf('IfcRoot');
    expect(wallTag).toBeGreaterThanOrEqual(0);
    expect(rootTag).toBeGreaterThanOrEqual(0);
    const parentsMatch = rust.schema.match(/const KNOWN_PARENTS: \[u16; \d+\] = \[([^\]]+)\];/);
    expect(parentsMatch).not.toBeNull();
    const parents = parentsMatch![1].split(',').map((s) => Number(s.trim()));
    expect(parents[wallTag]).toBe(rootTag);
    // IfcRoot is the root: its parent entry is the 0xffff sentinel.
    expect(parents[rootTag]).toBe(65535);
  });

  it('throws on an unresolved supertype instead of silently dropping parent()', () => {
    const broken = parseExpressSchema(`
      SCHEMA TEST_BROKEN_PARENT;

      ENTITY IfcOrphan
        SUBTYPE OF (IfcMissingParent);
      END_ENTITY;

      END_SCHEMA;
    `);
    expect(() => generateRust(broken)).toThrow(/unresolved supertype IfcMissingParent on IfcOrphan/);
  });

  it('emits is_abstract() arms only for ABSTRACT entities', () => {
    expect(rust.schema).toContain('Self::IfcRoot => true,');
    expect(rust.schema).not.toContain('Self::IfcWall => true,');
  });

  it('records the entity count in the doc comment', () => {
    expect(rust.schema).toContain(`All ${schema.entities.length} entity types`);
  });
});

describe('generateRust — crate-private registries', () => {
  it('keeps the generated enum and universe inside the consuming crate', () => {
    expect(cratePrivateRust.schema).toContain('pub(crate) enum IfcType');
    expect(cratePrivateRust.schema).toContain('pub(crate) static ALL: &[IfcType]');
  });

  it('documents why unused full-universe helpers are allowed', () => {
    expect(cratePrivateRust.schema).toContain(
      '#![allow(dead_code, clippy::enum_variant_names)] // Full EXPRESS names are required; registry consumers currently use only name lookup and attribute slots.',
    );
  });
});

describe('generateRust — supported schema type universe (#4203)', () => {
  const legacySchema = parseExpressSchema(LEGACY_SCHEMA_SRC);
  const universeRust = generateRust(schema, [legacySchema]);

  it('resolves an entity that exists only in a supplemental schema by exact name', () => {
    expect(universeRust.schema).toContain('    IfcLegacyDoorStyle,\n');
    expect(universeRust.schema).toContain('IFCLEGACYDOORSTYLE');
    expect(universeRust.schema).toContain('IfcLegacyDoorStyle');
  });

  it('does not borrow version-specific attribute positions from another schema', () => {
    const layouts = readLayouts(universeRust.schema);
    expect(layouts.get('IfcLegacyDoorStyle')).toEqual({ names: [], flags: [] });
    expect(layouts.get('IfcWall')?.names[0]).toBe('GlobalId');
  });

  it('keeps the canonical per-schema catalog scoped to the canonical schema', () => {
    const all = universeRust.schema.slice(universeRust.schema.indexOf('pub static ALL:')).split('];')[0];
    expect(all).toContain('IfcType::IfcWall,');
    expect(all).not.toContain('IfcType::IfcLegacyDoorStyle,');
  });

  it('lists the supplemental-only names so tests can reach every dispatch arm (#7914)', () => {
    const supplemental = universeRust.schema
      .split('pub(crate) static SUPPLEMENTAL: &[IfcType] = &[')[1]
      .split('];')[0];
    expect(supplemental).toContain('IfcType::IfcLegacyDoorStyle,');
    expect(supplemental).not.toContain('IfcType::IfcWall,');
    const universe = mergeTypeUniverse(schema, [legacySchema]).entities.length;
    expect(universeRust.schema).toContain(`pub(crate) const CANONICAL_NAME_ARMS: usize = ${universe};`);
    expect(universeRust.schema).toContain(`const SLOT_TAGS: [u16; ${universe}] = [`);
  });
});

describe('generateRust — entity categorisation', () => {
  it('routes IfcRel* entities to the Relationships section', () => {
    const relIdx = rust.typeIds.indexOf('// Relationships');
    expect(relIdx).toBeGreaterThanOrEqual(0);
    const section = rust.typeIds.slice(relIdx);
    expect(section).toContain('pub const IFCRELAGGREGATES:');
  });

  it('drops categories that ended up empty', () => {
    // Nothing in this schema is MEP, so that header must not be emitted.
    expect(rust.typeIds).not.toContain('// MEP');
    expect(rust.schema).not.toContain('// MEP');
  });

  it('assigns every entity to exactly one category', () => {
    const declaration = rust.schema.match(/pub enum IfcType \{([\s\S]*?)\n\}/)?.[1];
    expect(declaration).toBeDefined();
    for (const entity of schema.entities) {
      const variant = `    ${entity.name},\n`;
      expect(declaration?.split(variant).length, entity.name).toBe(2);
    }
  });

  it('standalone generateTypeNameParser(schema) emits the same category-ordered SLOT_TAGS as generateRust', () => {
    const standalone = generateTypeNameParser(schema);
    const standaloneTags = standalone.match(/const SLOT_TAGS: \[u16; 3\] = \[([^\]]+)\];/)?.[1];
    const generatedTags = rust.schema.match(/const SLOT_TAGS: \[u16; 3\] = \[([^\]]+)\];/)?.[1];
    expect(standaloneTags).toBeDefined();
    expect(standaloneTags).toBe(generatedTags);
  });

  it('preserves first-declaration reverse ID mapping across categories without throwing on colliding CRC32s', () => {
    const colliding = parseExpressSchema(`
      SCHEMA TEST_COLLISION;

      ENTITY IfcCollisionNkyohnteca;
      END_ENTITY;

      ENTITY IfcWall369gg3e;
      END_ENTITY;

      END_SCHEMA;
    `);
    expect(crc32('IfcCollisionNkyohnteca')).toBe(crc32('IfcWall369gg3e'));
    const generated = generateRust(colliding);
    // IfcWall369gg3e sorts into Building Elements (tag 0) before IfcCollisionNkyohnteca in Other (tag 1),
    // but declaration order puts IfcCollisionNkyohnteca first so KNOWN_ID_TAGS must preserve tag 1.
    expect(generated.schema).toContain('    IfcWall369gg3e,\n');
    expect(generated.schema).toContain('    IfcCollisionNkyohnteca,\n');
    const shared = crc32('IfcCollisionNkyohnteca');
    expect(generated.schema).toContain(`const KNOWN_IDS: [u32; 2] = [${shared}, ${shared}];`);
    expect(generated.schema).toContain(`const KNOWN_ID_KEYS: [u32; 1] = [${shared}];`);
    expect(generated.schema).toContain('const KNOWN_ID_TAGS: [u16; 1] = [1];');
  });
});
