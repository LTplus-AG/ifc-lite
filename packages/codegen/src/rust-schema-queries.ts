/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The queryable surface of the generated IfcType: per-entity attribute names
 * and the whole-schema catalog.
 *
 * Split from rust-generator.ts so the enum emission and the metadata that
 * answers questions ABOUT the enum stay separable.
 */

import type { IfcEntityInfo } from '@ifc-lite/data';
import type { EntityDefinition, ExpressSchema } from './generator-schema.js';
import { getAllAttributes } from './generator-schema.js';
import { AttributeKindResolver } from './rust-attribute-flags.js';

/** Adapt class-shaped IFC catalog rows into a name-only EXPRESS supplement. */
export function entityCatalogSchema(
  name: string,
  catalog: readonly IfcEntityInfo[],
  excludedTypes: readonly { readonly name: string }[],
): ExpressSchema {
  const excludedNames = new Set(excludedTypes.map((type) => type.name.toUpperCase()));
  const entities: EntityDefinition[] = catalog
    .filter(
      (entity) =>
        !excludedNames.has(entity.name.toUpperCase()) &&
        (entity.parent !== undefined || entity.abstract || entity.attributes.length > 0),
    )
    .map((entity) => ({
      name: entity.name,
      isAbstract: entity.abstract,
      supertype: entity.parent,
      attributes: [],
    }));
  return { name, entities, types: [], enums: [], selects: [] };
}

/** Merge exact names while preserving canonical positional metadata. */
export function mergeTypeUniverse(
  canonical: ExpressSchema,
  supplemental: readonly ExpressSchema[],
): ExpressSchema {
  const entities = [...canonical.entities];
  const names = new Set(entities.map((entity) => entity.name.toUpperCase()));
  for (const schema of supplemental) {
    for (const entity of schema.entities) {
      if (!names.has(entity.name.toUpperCase())) {
        entities.push(entity);
        names.add(entity.name.toUpperCase());
      }
    }
  }
  return {
    ...canonical,
    name: [canonical, ...supplemental].map((item) => item.name).join(' + '),
    entities,
  };
}

/**
 * The distinct (names, flags) rows of `taggedEntities` as Rust tuples, the empty
 * one first, and the row of each entity.
 */
function attributeLayouts(schema: ExpressSchema, taggedEntities: readonly EntityDefinition[]) {
  const canonicalNames = new Set(schema.entities.map((entity) => entity.name));
  const resolver = new AttributeKindResolver(schema);
  const rows = new Map([['(&[], &[])', 0]]);
  const layoutOf = taggedEntities.map((entity) => {
    const attributes = canonicalNames.has(entity.name) ? getAllAttributes(entity, schema) : [];
    const names = attributes.map((a) => `"${a.name}"`).join(', ');
    const layout = `(&[${names}], &[${attributes.map((a) => resolver.flagByte(a)).join(', ')}])`;
    const row = rows.get(layout) ?? rows.size;
    rows.set(layout, row);
    return row;
  });
  return { layouts: [...rows.keys()], layoutOf };
}

/**
 * Emitted inside `impl IfcType { … }`, closing the impl block. `taggedEntities`
 * is the type universe in enum tag order.
 */
export function generateSchemaQueries(
  schema: ExpressSchema,
  typeUniverse: readonly EntityDefinition[],
  taggedEntities: readonly EntityDefinition[],
  visibility = 'pub',
): string {
  const canonicalNames = new Set(schema.entities.map((entity) => entity.name));
  const { layouts, layoutOf } = attributeLayouts(schema, taggedEntities);
  return `    /// This entity's attributes, in STEP declaration order.
    ///
    /// Supertype attributes come FIRST, which is what makes the position here
    /// the same position DecodedEntity::get indexes. An entity's own
    /// attribute list alone would be wrong about every index on every subtype.
    ///
    /// These names are this schema's (${schema.name}). An entity whose
    /// attribute list grew between IFC releases has a different length, and
    /// therefore possibly different indices, in a file that declares an older
    /// schema. Check the file's FILE_SCHEMA before treating an index from here
    /// as authoritative for it.
    pub fn attribute_names(&self) -> &'static [&'static str] {
        self.layout().0
    }

    /// One flag byte per attribute, parallel to \`attribute_names()\`.
    ///
    /// Bits 0-3 are the value kind (\`AttrKind\`), bit 4 is AGGREGATE (the
    /// value may be a STEP list) and bit 5 is OPTIONAL. Decode with
    /// \`SchemaVersion::attribute\`, never by hand.
    pub fn attribute_flags(&self) -> &'static [u8] {
        self.layout().1
    }

    /// Attribute names and flags. Tables, because a \`match\` with an arm per
    /// entity compiles to about 15 bytes of code for each.
    #[allow(clippy::type_complexity)]
    fn layout(&self) -> &'static (&'static [&'static str], &'static [u8]) {
        /// Each distinct layout once. The first, empty one is also that of an
        /// unknown type and of a class this schema does not declare.
        static LAYOUTS: [(&[&str], &[u8]); ${layouts.length}] = [
${layouts.map((layout) => `            ${layout},`).join('\n')}
        ];
        /// By enum tag, the row in \`LAYOUTS\`.
        static LAYOUT_OF: [u16; ${layoutOf.length}] = [${layoutOf.join(', ')}];
        &LAYOUTS[self.known_tag().map_or(0, |tag| LAYOUT_OF[tag as usize] as usize)]
    }

    /// Whether ${schema.name} itself declares this class.
    ///
    /// The enum is one exact-name universe across every supported release;
    /// a variant that only a supplemental (older) schema declares keeps its
    /// name but carries no positional metadata here (its
    /// \`attribute_names()\` is empty). A per-schema registry that must fail
    /// closed for a class the declared FILE_SCHEMA does not know consults
    /// this rather than the emptiness of the attribute list, which a genuine
    /// zero-attribute class shares (#4203).
    pub fn declared_by_canonical_schema(&self) -> bool {
        ${typeUniverse.some((e) => !canonicalNames.has(e.name))
          ? `!matches!(
            self,
            ${typeUniverse.filter((e) => !canonicalNames.has(e.name)).map((e) => `Self::${e.name}`).join(' | ')} | Self::Unknown(_)
        )`
          : '!matches!(self, Self::Unknown(_))'}
    }
}

/// Every entity type this schema defines, in declaration order.
///
/// A slice and not an array: the length is a property of the schema, and
/// baking it into the type would make the next IFC release a breaking
/// change for anyone who names it.
///
/// The enum is exhaustive but not enumerable: the Unknown(u32) variant
/// makes it open, and the CRC32 ids are sparse, so neither from_id nor a
/// range gives a caller the catalog. A consumer that has to reason about the
/// WHOLE schema — mapping every class to some other vocabulary, auditing
/// which ones it covers, generating a table — otherwise has to re-parse
/// the EXPRESS file or scrape this one.
${visibility} static ALL: &[IfcType] = &[
${schema.entities.map((e) => `    IfcType::${e.name},`).join('\n')}\n];

/// The types only a supplemental schema declares. With \`ALL\` they are every
/// name \`IfcType::from_canonical_name\` resolves, which the registry tests
/// sweep exhaustively (#7914).
#[cfg(test)]
pub(crate) static SUPPLEMENTAL: &[IfcType] = &[
${typeUniverse.filter((e) => !canonicalNames.has(e.name)).map((e) => `    IfcType::${e.name},\n`).join('')}];

`;
}
