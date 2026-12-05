#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generate the IFC4 REQUIRED-SLOT table both schema converters read when they
 * downgrade a file to IFC4 (#5202 TypeScript, #5307 Rust), from one pass so
 * the two languages cannot disagree:
 *
 *   packages/export/src/generated/ifc4-required-slots.ts
 *   rust/export/src/generated/ifc4_required_slots.rs
 *
 * WHY THIS EXISTS. `schema-converter.ts` only guarded cardinality tightening
 * for `toSchema === 'IFC2X3'` (`Ifc2x3SlotFill`, #4714). IFC4X3 made some
 * attributes optional that IFC4 declares mandatory — e.g.
 * `IfcProjectedCRS.Name` and `IfcCoordinateReferenceSystem.Name` — so a
 * downgrade from IFC4X3 (or IFC5) to IFC4 could legitimately carry `$` in a
 * slot the IFC4 target requires a value in, with nothing to fill or even
 * count it. This table is the IFC4-target twin of
 * `generate-ifc2x3-required-slots.mjs`'s table, generated the same way from
 * the same kind of source.
 *
 * `IfcRoot.OwnerHistory` needs no row here: it is optional in IFC4X3 AND in
 * IFC4 (`schema-converter-owner-history.ts`'s own comment), so unlike the
 * IFC2X3 downgrade there is no mandatory/optional mismatch on that slot to
 * reconcile — the generator naturally excludes it anyway, since `optional`
 * is true for it in the IFC4 registry.
 *
 * WHAT A ROW SAYS. One row per CONCRETE IFC4 entity that has at least one
 * required slot: the entity's total attribute count and, per required slot,
 * its index and EXPRESS attribute name. A downgrade that leaves `$` in one of
 * these slots is COUNTED, never filled.
 *
 * PADDED ENUM SLOTS. The one exception to "never filled": an
 * attribute the SOURCE schema did not declare, appended by a pad, holds no
 * source value at all, so a required enum slot there is written NOTDEFINED
 * (the value that claims nothing, as `Ifc2x3SlotFill` does) from the
 * NOTDEFINED_SLOTS tables below. A `$` the source carried is still only counted.
 *
 * WHY NO FILLS. Unlike the IFC2X3 table, no slot here has an honest default.
 * An earlier version filled BOOLEAN slots with `.F.`, but every BOOLEAN slot
 * IFC4 requires is required in IFC4X3 as well (`SameSense`, `Orientation`,
 * `AgreementFlag`, `RepeatS`, …), so a `$` there is already-invalid source,
 * not the optional-in-IFC4X3 mismatch this table exists for, and `.F.` on
 * `SameSense` or `Orientation` flips geometry. Enums are unfilled for the
 * same reason and because enum reconciliation is its own problem (#5202
 * finding 1). The slot keeps `$` and the caller learns the file is not valid
 * IFC4 instead of receiving an invented value.
 *
 * SOURCE OF TRUTH. `packages/parser/src/generated/schema-registry.ts`, the
 * EXPRESS-derived IFC4 registry. The converter's positional attribute table
 * (`attrNameTable('IFC4')` in `schema-converter.ts`) is built from the same
 * registry since #5204, so a row's slot indexes and the converter's agree by
 * construction; there is no second table left to cross-check them against.
 *
 * Run: `node scripts/generate-ifc4-required-slots.mjs` to write the file,
 * `--check` to verify it is up to date.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const SELF = fileURLToPath(import.meta.url);
const ROOT = join(dirname(SELF), '..');

// The registries are TypeScript. Re-exec under the `tsx` loader already a
// workspace devDependency rather than re-implementing a TS parser here, so the
// generator reads exactly the module the runtime does. Same pattern as
// `generate-ifc2x3-required-slots.mjs`.
if (!process.env.IFC4_REQUIRED_SLOTS_TSX) {
  const loader = createRequire(SELF).resolve('tsx');
  try {
    execFileSync(process.execPath, ['--import', loader, SELF, ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: { ...process.env, IFC4_REQUIRED_SLOTS_TSX: '1' },
    });
  } catch (err) {
    process.exit(typeof err.status === 'number' ? err.status : 1);
  }
  process.exit(0);
}

const TS_REL = 'packages/export/src/generated/ifc4-required-slots.ts';
const RS_REL = 'rust/export/src/generated/ifc4_required_slots.rs';

// `pathToFileURL`, not the bare path: Node's ESM loader parses a Windows
// `C:\...` specifier as protocol `c:` and refuses it with
// ERR_UNSUPPORTED_ESM_URL_SCHEME (same fix as PR #4750 for the IFC2X3
// generator).
const { SCHEMA_REGISTRY: IFC4 } = await import(
  pathToFileURL(join(ROOT, 'packages/parser/src/generated/schema-registry.ts')).href
);

function buildRows(registry) {
  const rows = [];
  for (const [name, entity] of Object.entries(registry.entities)) {
    if (entity.isAbstract) continue;
    const attributes = entity.allAttributes ?? [];
    const slots = [];
    const notDefined = [];
    attributes.forEach((attr, index) => {
      if (attr.optional) return;
      slots.push({ index, name: attr.name });
      // A required slot whose enum offers NOTDEFINED: what an attribute the
      // source schema lacked is written as, since it claims nothing.
      if (!attr.isArray && !attr.isList && !attr.isSet && Object.hasOwn(registry.enums, attr.type) && registry.enums[attr.type].includes('NOTDEFINED')) notDefined.push(index);
    });
    if (slots.length === 0) continue;
    rows.push({ type: name.toUpperCase(), arity: attributes.length, slots, notDefined });
  }
  rows.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  return rows;
}

const tsRows = (rows) => rows.map((row) => `  ['${row.type}', ${row.arity}, [${row.slots.map((s) => `[${s.index}, '${s.name}']`).join(', ')}]],`);
const rsRows = (rows) => rows.map((row) => `    ("${row.type}", ${row.arity}, &[${row.slots.map((s) => `(${s.index}, "${s.name}")`).join(', ')}]),`);

const tsNotDefined = (rows) => rows.filter((row) => row.notDefined.length > 0).map((row) => `  ['${row.type}', ${row.arity}, [${row.notDefined.join(', ')}]],`);
// Rust: one `u16` per slot, `(row index in the REQUIRED table << 5) | slot`,
// sorted ascending, so the lookup is one binary search and no row carries a
// string or a slice. Both halves must fit or the encoding would alias.
const rsNotDefined = (rows) => {
  const codes = [];
  rows.forEach((row, rowIndex) => {
    for (const slot of row.notDefined) {
      if (slot >= 32 || rowIndex >= 2048) throw new Error(`NOTDEFINED slot encoding overflow: ${row.type} row ${rowIndex} slot ${slot}`);
      codes.push((rowIndex << 5) | slot);
    }
  });
  return codes.map((code) => `    ${code},`);
};

function renderTs(rows, ifc4x3Rows) {
  const lines = [];
  lines.push('/* This Source Code Form is subject to the terms of the Mozilla Public');
  lines.push(' * License, v. 2.0. If a copy of the MPL was not distributed with this');
  lines.push(' * file, You can obtain one at https://mozilla.org/MPL/2.0/. */');
  lines.push('');
  lines.push('/**');
  lines.push(' * Slots IFC4 declares MANDATORY, per concrete entity, for the schema');
  lines.push(' * downgrade in `schema-converter.ts` (#5202). A `$` left in one is COUNTED,');
  lines.push(' * never filled (see the generator\'s module doc for why).');
  lines.push(' *');
  lines.push(' * Generated by `scripts/generate-ifc4-required-slots.mjs` from');
  lines.push(' * `packages/parser/src/generated/schema-registry.ts`, and IFC4X3\'s from');
  lines.push(' * `packages/parser/src/generated/ifc4x3/schema-registry.ts` (#11135).');
  lines.push(' *');
  lines.push(' * DO NOT EDIT - regenerate with');
  lines.push(' *   node scripts/generate-ifc4-required-slots.mjs');
  lines.push(' */');
  lines.push('');
  lines.push('/** `[index, attribute name]`. */');
  lines.push('export type Ifc4RequiredSlot = readonly [number, string];');
  lines.push('');
  lines.push('/** `[UPPERCASE entity name, total attribute count, required slots]`. */');
  lines.push('export type Ifc4RequiredSlotRow = readonly [string, number, readonly Ifc4RequiredSlot[]];');
  lines.push('');
  lines.push('export const IFC4_REQUIRED_SLOTS: readonly Ifc4RequiredSlotRow[] = [');
  lines.push(...tsRows(rows));
  lines.push('];');
  lines.push('');
  lines.push('/** The same for IFC4X3, for the IFC2X3 upgrades counted against their own target (#11135). */');
  lines.push('export const IFC4X3_REQUIRED_SLOTS: readonly Ifc4RequiredSlotRow[] = [');
  lines.push(...tsRows(ifc4x3Rows));
  lines.push('];');
  lines.push('');
  lines.push('/** `[UPPERCASE entity name, total attribute count, indices]`: required slots whose enum has NOTDEFINED. */');
  lines.push('export type NotDefinedSlotRow = readonly [string, number, readonly number[]];');
  lines.push('');
  lines.push('/** Required IFC4 slots whose enum has NOTDEFINED: what a padded slot is written as. */');
  lines.push('export const IFC4_NOTDEFINED_SLOTS: readonly NotDefinedSlotRow[] = [');
  lines.push(...tsNotDefined(rows));
  lines.push('];');
  lines.push('');
  lines.push('/** The same for IFC4X3. */');
  lines.push('export const IFC4X3_NOTDEFINED_SLOTS: readonly NotDefinedSlotRow[] = [');
  lines.push(...tsNotDefined(ifc4x3Rows));
  lines.push('];');
  lines.push('');
  return lines.join('\n');
}

function renderRs(rows, ifc4x3Rows) {
  const lines = [
    '// This Source Code Form is subject to the terms of the Mozilla Public',
    '// License, v. 2.0. If a copy of the MPL was not distributed with this',
    '// file, You can obtain one at https://mozilla.org/MPL/2.0/.',
    '',
    '//! Slots IFC4 declares MANDATORY, per concrete entity, for the schema',
    '//! downgrade in `schema_convert` (#5307, Rust twin of #5202). A `$` left in',
    '//! one is COUNTED, never filled (see the generator\'s module doc for why).',
    '//!',
    '//! Generated by `scripts/generate-ifc4-required-slots.mjs` from',
    '//! `packages/parser/src/generated/schema-registry.ts`, and IFC4X3\'s from',
    '//! `packages/parser/src/generated/ifc4x3/schema-registry.ts` (#11135), in the',
    '//! same pass as `packages/export/src/generated/ifc4-required-slots.ts`.',
    '//!',
    '//! DO NOT EDIT - regenerate with',
    '//!   node scripts/generate-ifc4-required-slots.mjs',
    '',
    '/// `(index, attribute name)`.',
    'pub type Ifc4RequiredSlot = (u8, &\'static str);',
    '',
    '/// `(UPPERCASE entity name, total attribute count, required slots)`.',
    'pub type Ifc4RequiredSlotRow = (&\'static str, u8, &\'static [Ifc4RequiredSlot]);',
    '',
    '/// Every concrete IFC4 entity with at least one mandatory slot, sorted by',
    '/// name for binary search.',
    'pub static IFC4_REQUIRED_SLOTS: &[Ifc4RequiredSlotRow] = &[',
  ];
  lines.push(...rsRows(rows));
  lines.push('];', '');
  lines.push('/// The same for IFC4X3, for the IFC2X3 upgrades counted against their own', '/// target (#11135).', 'pub static IFC4X3_REQUIRED_SLOTS: &[Ifc4RequiredSlotRow] = &[');
  lines.push(...rsRows(ifc4x3Rows));
  lines.push('];', '');
  lines.push('/// Required IFC4 slots whose enum has NOTDEFINED: what a padded slot is written as.', '/// Each entry is `(row index in IFC4_REQUIRED_SLOTS << 5) | slot`, sorted.', 'pub static IFC4_NOTDEFINED_SLOTS: &[u16] = &[');
  lines.push(...rsNotDefined(rows));
  lines.push('];', '');
  lines.push('/// The same for IFC4X3, indexing IFC4X3_REQUIRED_SLOTS.', 'pub static IFC4X3_NOTDEFINED_SLOTS: &[u16] = &[');
  lines.push(...rsNotDefined(ifc4x3Rows));
  lines.push('];', '');
  return lines.join('\n');
}

// Pruning uses core's AttrSlot to find OPTIONAL and aggregate slots. The
// only extra data the Rust writer needs is where a variable-length list's
// minimum differs from 1 or where an aggregate must be treated as one value.
const { parseExpressSchema } = await import('../packages/codegen/src/generator-schema.ts');
const { AttributeKindResolver, FLAG_AGGREGATE } = await import('../packages/codegen/src/rust-attribute-flags.ts');
const { SCHEMA_REGISTRY: IFC4X3 } = await import(
  pathToFileURL(join(ROOT, 'packages/parser/src/generated/ifc4x3/schema-registry.ts')).href
);

function renderAggregateExceptions(schema, registry, file) {
  const express = parseExpressSchema(readFileSync(join(ROOT, 'packages/codegen/schemas', file), 'utf8'));
  const kinds = new AttributeKindResolver(express);
  const entries = [];
  for (const [name, entity] of Object.entries(registry.entities)) {
    for (const [index, attr] of (entity.allAttributes ?? entity.attributes).entries()) {
      if (!(kinds.flagByte(attr) & FLAG_AGGREGATE)) continue;
      const min = attr.isList || attr.isSet ? attr.arrayBounds?.[0] ?? 1 : null;
      if (min !== 1) entries.push({ name: name.toUpperCase(), index, min });
    }
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.index - b.index);
  return [
    `/// (Entity, slot, minimum) for non-default aggregate pruning in ${schema}.`,
    '/// None preserves a fixed-size array or a select alternative as a whole value.',
    `pub static ${schema}_AGGREGATE_PRUNE_EXCEPTIONS: &[(&str, usize, Option<usize>)] = &[`,
    ...entries.map(({ name, index, min }) => `    ("${name}", ${index}, ${min === null ? 'None' : `Some(${min})`}),`),
    '];',
    '',
  ].join('\n');
}

const rows = buildRows(IFC4);
const ifc4x3Rows = buildRows(IFC4X3);
if (rows.length === 0 || ifc4x3Rows.length === 0) {
  console.error('generate-ifc4-required-slots: the registry yielded ZERO rows; refusing to write.');
  process.exit(1);
}

const outputs = [[TS_REL, renderTs(rows, ifc4x3Rows)], [RS_REL, renderRs(rows, ifc4x3Rows) + '\n' + renderAggregateExceptions('IFC4', IFC4, 'IFC4_ADD2_TC1.exp') + '\n' + renderAggregateExceptions('IFC4X3', IFC4X3, 'IFC4X3.exp')]];

if (process.argv.includes('--check')) {
  for (const [rel, text] of outputs) {
    let committed;
    try {
      committed = readFileSync(join(ROOT, rel), 'utf8');
    } catch {
      console.error(`generate-ifc4-required-slots --check: ${rel} is missing.`);
      process.exit(1);
    }
    if (committed !== text) {
      console.error(`generate-ifc4-required-slots --check: ${rel} is out of date.`);
      console.error('Run: node scripts/generate-ifc4-required-slots.mjs');
      process.exit(1);
    }
  }
  const count = (table) => `${table.length} entities, ${table.reduce((n, r) => n + r.slots.length, 0)} slots`;
  console.log(`generate-ifc4-required-slots --check: OK (IFC4 ${count(rows)}; IFC4X3 ${count(ifc4x3Rows)})`);
  process.exit(0);
}

for (const [rel, text] of outputs) {
  mkdirSync(dirname(join(ROOT, rel)), { recursive: true });
  writeFileSync(join(ROOT, rel), text);
  console.log(`generate-ifc4-required-slots: wrote ${rel}`);
}
