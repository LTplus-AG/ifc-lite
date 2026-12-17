/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rename table behind the slot generator (`schemas/attribute-renames.json`,
 * F3e-0b, #7780): same-position renames and spellings that moved (#13678), with
 * their shape and validation.
 */

/** One `renames` or `moves` row of `attribute-renames.json`. */
export interface AttributeRenameRow {
  /** The canonical name every other spelling resolves to. */
  readonly name: string;
  /** Older spellings of the same attribute. */
  readonly aliases: readonly string[];
  /** The entities (and all their subtypes) the row applies to. */
  readonly entities: readonly string[];
  /** Both spellings already shipped as SchemaSlot constants. */
  readonly publishedSchemaSlots?: boolean;
}

export interface RenameTable {
  /** Older spellings at the same position: one slot, its kind decided as usual. */
  readonly renames: readonly AttributeRenameRow[];
  /** Older spellings at a different position: one schema slot (#13678). */
  readonly moves: readonly AttributeRenameRow[];
}

/** Validate a parsed `attribute-renames.json`. */
export function parseRenames(json: unknown): RenameTable {
  const doc = json as { renames?: unknown; moves?: unknown };
  const renames = parseRows('renames', doc?.renames);
  const unknown = Object.keys(doc).filter((key) => !['comment', 'renames', 'moves'].includes(key));
  if (unknown.length) {
    const hint = unknown.includes('omit') ? ' ("omit" became "moves")' : '';
    throw new Error(`attribute-renames.json: unknown section(s) ${unknown.join(', ')}${hint}`);
  }
  return { renames, moves: parseRows('moves', 'moves' in doc ? doc.moves : []) };
}

function parseRows(section: string, rows: unknown): AttributeRenameRow[] {
  if (!Array.isArray(rows)) throw new Error(`attribute-renames.json: "${section}" must be an array`);
  return rows.map((row, i) => {
    const { name, aliases, entities, publishedSchemaSlots } = row as Partial<AttributeRenameRow>;
    if (
      typeof name !== 'string' ||
      (publishedSchemaSlots !== undefined && typeof publishedSchemaSlots !== 'boolean') ||
      !Array.isArray(aliases) ||
      aliases.length === 0 ||
      !Array.isArray(entities) ||
      entities.length === 0 ||
      ![...aliases, ...entities].every((v) => typeof v === 'string')
    ) {
      throw new Error(`attribute-renames.json: ${section} row ${i} needs name, aliases[] and entities[]`);
    }
    return { name, aliases, entities, publishedSchemaSlots };
  });
}

/** A subtype can join or leave the hierarchy between releases. */
function renameScope(row: AttributeRenameRow, schemas: readonly Layout[]): Map<string, Layout[]> {
  const scope = new Map<string, Layout[]>();
  const roots = new Set(row.entities);
  for (const schema of schemas) {
    for (const entity of schema.names.keys()) {
      for (let current: string | undefined = entity, depth = 0; current && depth < 64; depth++) {
        if (roots.has(current)) {
          const releases = scope.get(entity) ?? [];
          releases.push(schema);
          scope.set(entity, releases);
          break;
        }
        current = schema.parent.get(current);
      }
    }
  }
  return scope;
}

interface Layout {
  readonly version: string;
  readonly names: ReadonlyMap<string, readonly string[]>;
  readonly parent: ReadonlyMap<string, string | undefined>;
}

/** Bind spellings against raw EXPRESS declarations, newest release first.
 * A subtype can leave its hierarchy or disappear before a rename. Keep
 * its own names when it never declared the canonical spelling. */
export function slotSpellings(table: RenameTable, schemas: readonly Layout[]) {
  const key = (schema: Layout, entity: string) => `${schema.version}:${entity}`;
  const result = new Map<string, Map<string, AttributeRenameRow>>();
  const scopes = [
    ...table.renames.map((row) => ({ row, moves: false, scope: renameScope(row, schemas) })),
    ...table.moves.map((row) => ({ row, moves: true, scope: renameScope(row, schemas) })),
  ];
  // Check intersections before validating individual rows, so an intermediate
  // spelling in a chain cannot itself be used as a canonical name.
  const claimed = new Map<string, Map<string, 'canonical' | 'alias'>>();
  for (const { row, scope } of scopes) {
    for (const [entity, releases] of scope) {
      for (const schema of releases) {
        const id = key(schema, entity);
        // Separate rows may contribute aliases to the same canonical name.
        // A spelling used as an alias, however, has exactly one owner.
        const seen = claimed.get(id) ?? new Map<string, 'canonical' | 'alias'>();
        if (seen.get(row.name) === 'alias') {
          throw new Error(`attribute-renames.json: ${row.name} on ${entity} is listed by two rows`);
        }
        seen.set(row.name, 'canonical');
        for (const alias of row.aliases) {
          if (seen.has(alias)) throw new Error(`attribute-renames.json: ${alias} on ${entity} is listed by two rows`);
          seen.set(alias, 'alias');
        }
        claimed.set(id, seen);
      }
    }
  }
  for (const { row, moves, scope } of scopes) {
    for (const root of row.entities) {
      if (!scope.has(root)) throw new Error(`attribute-renames.json: unknown entity ${root}`);
    }
    for (const [entity, releases] of scope) {
      let moved = false;
      const canonical = releases.find((s) => s.names.get(entity)?.includes(row.name));
      const canonicalAt = canonical?.names.get(entity)?.indexOf(row.name);
      // A subtype can appear after the rename and never declare an alias.
      // Its canonical name still participates in the entity-wide slot union.
      if (canonical) {
        const outside = schemas.find((s) => !releases.includes(s) && s.names.get(entity)?.includes(row.name));
        if (outside) {
          throw new Error(`attribute-renames.json: ${entity} also declares ${row.name} outside the rename scope in ${outside.version}`);
        }
      }
      for (const alias of row.aliases) {
        const what = `attribute-renames.json: ${moves ? 'moves' : 'renames'} row ${alias} -> ${row.name}`;
        const positions = releases.map((schema) => ({ schema, at: schema.names.get(entity)!.indexOf(alias) }))
          .filter(({ at }) => at >= 0);
        if (!canonical || canonicalAt === undefined || !positions.length) {
          if (row.entities.includes(entity)) {
            throw new Error(`${what} matches no entity that declares both names at root ${entity}`);
          }
          continue;
        }
        const different = positions.find(({ at }) => at !== canonicalAt);
        if (!moves && different) {
          throw new Error(
            `rename ${alias} -> ${row.name} on ${entity}: ${alias} is at ${different.at} in ${different.schema.version} ` +
              `but ${row.name} is at ${canonicalAt} in ${canonical.version}; a rename must keep the position`,
          );
        }
        moved ||= different !== undefined;
        for (const { schema } of positions) {
          const id = key(schema, entity);
          const names = result.get(id) ?? new Map<string, AttributeRenameRow>();
          names.set(alias, row);
          result.set(id, names);
        }
      }
      if (moves && !moved && row.entities.includes(entity)) {
        throw new Error(`attribute-renames.json: moves row for ${row.name} on ${entity} never moves; a same-position spelling belongs under "renames"`);
      }
    }
  }
  return (schema: Layout, entity: string) => result.get(key(schema, entity));
}
