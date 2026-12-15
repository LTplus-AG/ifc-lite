/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rename table behind the slot generator (`schemas/attribute-renames.json`,
 * F3e-0b, #7780): same-position renames and spellings that moved (#13678), with
 * their shape and validation.
 * The semantic checks against the EXPRESS schemas live in the emitter.
 */

/** One `renames` or `moves` row of `attribute-renames.json`. */
export interface AttributeRenameRow {
  /** The canonical name every other spelling resolves to. */
  readonly name: string;
  /** Older spellings of the same attribute. */
  readonly aliases: readonly string[];
  /** The entities (and all their subtypes) the row applies to. */
  readonly entities: readonly string[];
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
    const { name, aliases, entities } = row as Partial<AttributeRenameRow>;
    if (
      typeof name !== 'string' ||
      !Array.isArray(aliases) ||
      aliases.length === 0 ||
      !Array.isArray(entities) ||
      entities.length === 0 ||
      ![...aliases, ...entities].every((v) => typeof v === 'string')
    ) {
      throw new Error(`attribute-renames.json: ${section} row ${i} needs name, aliases[] and entities[]`);
    }
    return { name, aliases, entities };
  });
}

