/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `rust/core/src/generated/slots.rs`: one typed attribute slot per
 * (entity, attribute), flattened across the supertype chain (F3e-0b, #7780).
 *
 * The positions are not a second table. They are the positions the registries
 * already emit as `IfcType::attribute_names()` (supertype attributes first),
 * read per bundled schema, then classified:
 *
 *   stable    the same position in every schema that declares the entity;
 *   trailing  the same position where present, and past the end of the
 *             record in every schema where the attribute is absent (reading it
 *             there yields None either way);
 *   moving    everything else.
 *
 * Stable or trailing attributes use `Slot<Kind>` unless they already shipped
 * as `SchemaSlot<Kind>` under two spellings (#13806). A moving one
 * becomes a `SchemaSlot<Kind>`, which has no `index()` and can only be read
 * after it is resolved against a `SchemaVersion`.
 *
 * A slot is named by the canonical IFC4X3 attribute name (an entity that
 * IFC4X3 does not declare uses the newest schema that does). Same-position
 * renames between releases are listed in `schemas/attribute-renames.json`;
 * every row is validated here, and a row whose names sit at different
 * positions fails generation, so a rename can never cover a move. A spelling
 * that did move (UrlReference 4 -> URLReference 5 on IfcImageTexture) is a
 * `moves` row instead: both spellings become one moving slot (#13678), and a
 * `moves` row that never moves fails generation. A semantic replacement
 * (CompositionType -> PredefinedType, ...) is neither: it stays a moving slot
 * and reads as absent in the older schema.
 */

import type { EntityDefinition, ExpressSchema } from './generator-schema.js';
import { getAllAttributes } from './generator-schema.js';
import { AttributeKindResolver, KIND } from './rust-attribute-flags.js';
import { categorizeEntities } from './rust-entity-categories.js';
import { slotSpellings, type RenameTable } from './rust-slot-renames.js';

/** Mirrors `SchemaVersion` (declaration order) in rust/core/src/generated/schema_registry.rs. */
const SLOT_SCHEMAS = ['Ifc2x3', 'Ifc4', 'Ifc4x1', 'Ifc4x2', 'Ifc4x3'] as const;
export type SlotSchema = (typeof SLOT_SCHEMAS)[number];

/** Value of an absent `by_schema` entry (`ABSENT` in rust/core/src/slot.rs). */
export const ABSENT = 255;

const KIND_NAMES = ['Ref', 'RefList', 'List', 'Real', 'Int', 'Text', 'Enum', 'Logical', 'Binary', 'Select'] as const;

export interface SlotSchemaInput {
  readonly version: SlotSchema;
  readonly schema: ExpressSchema;
}

interface SlotAttribute {
  /** SCREAMING_SNAKE const name. */
  readonly constName: string;
  /** Published Rust names for the same logical slot. */
  readonly publishedAliases?: readonly string[];
  /** Canonical attribute name. */
  readonly name: string;
  readonly kind: string;
  /** Canonical position (the position in `owner`'s newest declaring schema). */
  readonly index: number;
  /** `null` for a Slot; per-schema positions (ABSENT = 255) for a SchemaSlot. */
  readonly bySchema: readonly number[] | null;
}

export interface SlotEntity {
  readonly name: string;
  /** Bitmask over SLOT_SCHEMAS (bit i = entity declared in SLOT_SCHEMAS[i]). Defaults to all schemas when omitted. */
  readonly declaredMask?: number;
  readonly attributes: readonly SlotAttribute[];
}

/** Resolve a schema label ("IFC4_ADD2_TC1", "IFC4X3_DEV_…") to its `SlotSchema`. */
export function slotSchemaOf(schemaName: string): SlotSchema {
  const upper = schemaName.toUpperCase();
  const family = (label: string) => upper === label || new RegExp(`^${label}(?![0-9A-Z])`).test(upper);
  if (family('IFC4X3')) return 'Ifc4x3';
  if (family('IFC4X2')) return 'Ifc4x2';
  if (family('IFC4X1')) return 'Ifc4x1';
  if (family('IFC4')) return 'Ifc4';
  if (family('IFC2X3')) return 'Ifc2x3';
  throw new Error(`slot schema "${schemaName}" is not a bundled IFC family`);
}

/** `URLReference` -> `URL_REFERENCE`, `UAxes` -> `U_AXES`, `DeltaT_Constant` -> `DELTA_T_CONSTANT`. */
export function screamingSnake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/__+/g, '_')
    .toUpperCase();
}

interface PerSchema {
  readonly version: SlotSchema;
  readonly names: Map<string, string[]>;
  readonly kinds: Map<string, number[]>;
  readonly parent: Map<string, string | undefined>;
}

function layoutOf(input: SlotSchemaInput): PerSchema {
  const resolver = new AttributeKindResolver(input.schema);
  const names = new Map<string, string[]>();
  const kinds = new Map<string, number[]>();
  const parent = new Map<string, string | undefined>();
  for (const entity of input.schema.entities) {
    const attributes = getAllAttributes(entity, input.schema);
    names.set(entity.name, attributes.map((a) => a.name));
    kinds.set(entity.name, attributes.map((a) => resolver.flagByte(a) & 0x0f));
    parent.set(entity.name, entity.supertype);
  }
  return { version: input.version, names, kinds, parent };
}

/**
 * Classify every (entity, attribute) of `entities` across the schemas.
 * `canonical` is the IFC4X3 input; `others` are the older releases.
 */
export function classifySlots(
  canonical: SlotSchemaInput,
  others: readonly SlotSchemaInput[],
  table: RenameTable,
  entityFilter: (name: string) => boolean,
): SlotEntity[] {
  const inputs = [canonical, ...others];
  const seenVersions = new Set<string>();
  for (const input of inputs) {
    if (seenVersions.has(input.version)) throw new Error(`slot schema ${input.version} given twice`);
    seenVersions.add(input.version);
  }
  const schemas = inputs.map(layoutOf);
  // Newest first, so an entity IFC4X3 does not declare takes the next newest.
  const byAge = [...schemas].sort(
    (a, b) => SLOT_SCHEMAS.indexOf(b.version) - SLOT_SCHEMAS.indexOf(a.version),
  );

  const spellings = slotSpellings(table, byAge);
  const allNames = new Set<string>();
  for (const schema of schemas) for (const name of schema.names.keys()) allNames.add(name);

  const out: SlotEntity[] = [];
  for (const entity of [...allNames].sort()) {
    if (!entityFilter(entity)) continue;
    const declaring = byAge.filter((s) => s.names.has(entity));
    const home = declaring[0];
    const homeKinds = home.kinds.get(entity)!;
    const published = new Map<string, Set<string>>();
    const normalised = new Map<SlotSchema, string[]>();
    for (const schema of declaring) {
      const aliases = spellings(schema, entity);
      const raw = schema.names.get(entity)!;
      const names = raw.map((n) => {
        const row = aliases?.get(n);
        if (row?.publishedSchemaSlots) {
          const prior = published.get(row.name) ?? new Set<string>();
          prior.add(screamingSnake(n));
          published.set(row.name, prior);
        }
        return row?.name ?? n;
      });
      assertUnique(entity, schema.version, names);
      normalised.set(schema.version, names);
    }
    const homeNames = normalised.get(home.version)!;

    // Every attribute any schema declares: the home schema's, then names only
    // an older release has (IfcAlignment.Axis exists in IFC4X1/4X2 alone), each
    // at the position of the newest schema that has it.
    const slotNames: { name: string; index: number; kind: number }[] = homeNames.map((name, index) => ({
      name,
      index,
      kind: homeKinds[index],
    }));
    for (const schema of declaring.slice(1)) {
      normalised.get(schema.version)!.forEach((name, index) => {
        if (!slotNames.some((s) => s.name === name)) {
          slotNames.push({ name, index, kind: schema.kinds.get(entity)![index] });
        }
      });
    }

    const attributes: SlotAttribute[] = [];
    const used = new Map<string, string>();
    for (const { name, index, kind: homeKind } of slotNames) {
      if (index >= ABSENT) throw new Error(`${entity}.${name} is at ${index}; a slot index must fit below ${ABSENT}`);
      const bySchema = new Array<number>(SLOT_SCHEMAS.length).fill(ABSENT);
      let moving = false;
      const kinds = new Set<number>([homeKind]);
      for (const schema of declaring) {
        const names = normalised.get(schema.version)!;
        const at = names.indexOf(name);
        const slotIx = SLOT_SCHEMAS.indexOf(schema.version);
        if (at === index) {
          bySchema[slotIx] = index;
          kinds.add(schema.kinds.get(entity)![at]);
        } else if (at < 0 && index >= names.length) {
          // Trailing: past the end of this schema's record, absent either way.
          bySchema[slotIx] = index;
        } else {
          moving = true;
          bySchema[slotIx] = at < 0 ? ABSENT : at;
          if (at >= 0) kinds.add(schema.kinds.get(entity)![at]);
        }
      }
      const constName = screamingSnake(name);
      const clash = used.get(constName);
      if (clash) throw new Error(`${entity}: ${name} and ${clash} both name the slot ${constName}`);
      used.set(constName, name);
      const publishedAliases = published.get(name);
      if (publishedAliases && kinds.size !== 1) {
        throw new Error(`${entity}.${name}: published aliases must share the same slot kind`);
      }
      for (const alias of publishedAliases ?? []) {
        if (used.has(alias)) throw new Error(`${entity}: published alias ${alias} conflicts with another slot`);
        used.set(alias, name);
      }
      // A kind that differs between schemas is only safely read as Select.
      const kind = kinds.size === 1 ? homeKind : KIND.Select;
      attributes.push({
        constName,
        ...(publishedAliases && { publishedAliases: [...publishedAliases] }),
        name,
        kind: KIND_NAMES[kind],
        index,
        bySchema: moving ? bySchema : null,
      });
    }
    let declaredMask = 0;
    for (const schema of declaring) {
      declaredMask |= 1 << SLOT_SCHEMAS.indexOf(schema.version);
    }
    out.push({ name: entity, declaredMask, attributes });
  }
  return out;
}

function assertUnique(entity: string, version: SlotSchema, names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) throw new Error(`${entity} in ${version}: attribute ${name} appears twice after renames`);
    seen.add(name);
  }
}

function slotsSource(
  entities: readonly SlotEntity[],
  knownSchemaMasks: readonly number[],
  canonicalName: string,
): string {
  const maskRows: string[] = [];
  for (let i = 0; i < knownSchemaMasks.length; i += 24) {
    maskRows.push(`    ${knownSchemaMasks.slice(i, i + 24).join(', ')},`);
  }
  const header = `// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Auto-generated typed attribute slots.
//!
//! Generated from the bundled EXPRESS schemas (canonical: ${canonicalName}).
//! One zero-sized struct per entity, inherited attributes flattened in:
//! \`slot::IfcWall::OBJECT_PLACEMENT\`. A \`Slot\` has the same position in every
//! bundled schema that declares the entity; a \`SchemaSlot\` must be
//! resolved against a \`SchemaVersion\` before it can be read. Published
//! schema slots keep that type even when joined spellings agree on position.
//!
//! DO NOT EDIT - This file is auto-generated by @ifc-lite/codegen

#![allow(clippy::unreadable_literal)]

use super::type_ids as ids;
use crate::generated::IfcType;
#[allow(unused_imports)]
use crate::slot::kind::{Binary, Enum, Int, List, Logical, Real, Ref, RefList, Select, Text};
use crate::slot::{SchemaSlot, Slot, ABSENT};

/// Per-\`IfcType\` 5-bit schema-declaration mask, indexed by \`IfcType::known_tag()\`.
/// Bit \`i\` is set iff the \`i\`-th bundled \`SchemaVersion\` declares the entity
/// (\`Ifc2x3=0, Ifc4=1, Ifc4x1=2, Ifc4x2=3, Ifc4x3=4\`).
pub(crate) const KNOWN_SCHEMA_MASKS: [u8; ${knownSchemaMasks.length}] = [
${maskRows.join('\n')}
];

`;
  const body = entities
    .map((entity) => {
      const owner = `ids::${entity.name.toUpperCase()}`;
      const consts = entity.attributes
        .flatMap((a) => {
          if (!a.bySchema && !a.publishedAliases) {
            return [`    pub const ${a.constName}: Slot<${a.kind}> = Slot::new(${a.index}, ${owner});`];
          }
          const mask = entity.declaredMask ?? 0b1_1111;
          const positions = a.bySchema ?? SLOT_SCHEMAS.map((_, i) => mask & (1 << i) ? a.index : ABSENT);
          const values = positions.map((v) => v === ABSENT ? 'ABSENT' : String(v)).join(', ');
          return [
            `    pub const ${a.constName}: SchemaSlot<${a.kind}> = SchemaSlot::with_declared_mask([${values}], ${mask}, ${owner});`,
            ...(a.publishedAliases ?? []).map((alias) =>
              `    pub const ${alias}: SchemaSlot<${a.kind}> = Self::${a.constName};`),
          ];
        })
        .join('\n');
      return `/// \`${entity.name}\` attribute slots.
pub struct ${entity.name};

impl ${entity.name} {
    /// The entity type these slots belong to.
    pub const IFC_TYPE: IfcType = IfcType::${entity.name};
${consts}
}
`;
    })
    .join('\n');
  return header + body;
}

/**
 * `generated/slots_table.rs`: every generated slot with its entity and attribute
 * name, bound to the consts themselves, for the independent re-derivation in
 * `rust/core/src/slot_tests.rs`. `#[cfg(test)]` and a file of its own, so a
 * normal build neither reads nor parses it.
 */
function tableSource(entities: readonly SlotEntity[], canonicalName: string): string {
  const rows = entities
    .flatMap((entity) =>
      entity.attributes.map(
        (a) =>
          `        ${a.bySchema ? 'moving' : a.publishedAliases ? 'published_fixed' : 'fixed'}("${entity.name}", "${a.name}", ${entity.name}::${a.constName}),`,
      ),
    )
    .join('\n');
  return `// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Auto-generated test-only index of the typed attribute slots.
//!
//! Generated from the bundled EXPRESS schemas (canonical: ${canonicalName}).
//!
//! DO NOT EDIT - This file is auto-generated by @ifc-lite/codegen

use super::slots::*;
use crate::slot::tests::{fixed, moving, published_fixed, Row};

/// Every generated slot, for the tests that re-derive the classification.
pub(crate) fn table() -> Vec<Row> {
    vec![
${rows}
    ]
}
`;
}

export interface GeneratedSlots {
  /** `generated/slots.rs`. */
  readonly slots: string;
  /** `generated/slots_table.rs` (test-only). */
  readonly table: string;
}

/** Emit `generated/slots.rs` and its test-only index. */
export function generateSlots(
  canonical: SlotSchemaInput,
  others: readonly SlotSchemaInput[],
  typeUniverse: readonly EntityDefinition[],
  table: RenameTable,
): GeneratedSlots {
  const seen = new Set<string>();
  const uniqueUniverse: EntityDefinition[] = [];
  for (const entity of typeUniverse) {
    if (!seen.has(entity.name)) {
      seen.add(entity.name);
      uniqueUniverse.push(entity);
    }
  }
  const entities = classifySlots(canonical, others, table, (name) => seen.has(name));
  const maskByName = new Map(entities.map((e) => [e.name, e.declaredMask ?? 0b1_1111]));
  const ordered = Object.values(
    categorizeEntities({
      name: canonical.schema.name,
      entities: uniqueUniverse,
      types: [],
      enums: [],
      selects: [],
    }),
  ).flat();
  const knownSchemaMasks = ordered.map((e) => maskByName.get(e.name) ?? 0);
  return {
    slots: slotsSource(entities, knownSchemaMasks, canonical.schema.name),
    table: tableSource(entities, canonical.schema.name),
  };
}
