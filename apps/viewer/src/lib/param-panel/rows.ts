/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tables a definition's inputs must match: each inline table with `input` columns, and the catalog package the
 * type pins. A row is chosen by its article number or its sizes, and an occurrence can only take a row whose other
 * values its type already has.
 */

import type { ParametricType } from '@ifc-lite/ifcx';
import { localised, record, resolved, sameValue, storedOf, type Localised, type PanelDefinition, type PanelInput, type Values } from './definition.js';

export interface TableRow {
  id: string;
  article?: string;
  name?: Localised;
  discontinued: boolean;
  /** What it states for each compared input; undefined is unset. */
  values: Values;
}

export interface InputTable {
  name: string;
  label?: Localised;
  /** The inputs it compares, in the panel's order. */
  inputs: readonly PanelInput[];
  rows: readonly TableRow[];
  /** A catalog table without the package that holds its rows. */
  missing: boolean;
  /** The package, for a catalog table that has it. */
  digest?: string;
}

/** Undefined for a table that compares no value, such as a lookup table. */
function tableOf(
  name: string, table: Readonly<Record<string, unknown>>, source: Readonly<Record<string, unknown>> | undefined,
  definition: PanelDefinition, digest?: string,
): InputTable | undefined {
  const label = record(table.label) as Localised | undefined;
  if (!source) return { name, label, inputs: [], rows: [], missing: true };
  const columns = Object.entries(record(source.columns) ?? {});
  const role = (wanted: string) => columns.find(([, column]) => record(column)?.role === wanted && record(column)?.accessory === undefined)?.[0];
  const compared = new Set(columns.filter(([, column]) => record(column)?.role === 'input').map(([id]) => id));
  const inputs = definition.inputs.filter((input) => compared.has(input.id) && input.kind !== 'reference');
  if (!inputs.length) return undefined;
  const [article, text, status] = [role('article'), role('text'), role('status')];
  const rows = Object.entries(record(source.rows) ?? {}).map(([id, value]): TableRow => {
    const cells = record(value) ?? {};
    const cell = (column: string | undefined) => (column === undefined ? undefined : cells[column]);
    const number = cell(article);
    return {
      id, ...(typeof number === 'string' ? { article: number } : {}),
      ...(record(cell(text)) ? { name: cell(text) as Localised } : {}),
      discontinued: cell(status) === 'discontinued',
      values: Object.fromEntries(inputs.map((input) => {
        const stated = cells[input.id];
        return [input.id, stated === null || stated === undefined ? undefined : storedOf(stated)];
      })),
    };
  });
  return { name, label, inputs, rows, missing: false, ...(digest ? { digest } : {}) };
}

/** `document` gives an embedded document by its digest. */
export function inputTables(
  definition: PanelDefinition, type: ParametricType | undefined, document: (digest: string) => string | undefined,
): InputTable[] {
  return Object.entries(definition.tables).flatMap(([name, value]) => {
    const table = record(value);
    if (!table) return [];
    if (typeof table.catalog !== 'string') return tableOf(name, table, table, definition) ?? [];
    const json = type?.catalog && document(type.catalog.digest);
    return tableOf(name, table, json ? record(JSON.parse(json)) : undefined, definition, type?.catalog?.digest) ?? [];
  });
}

/** The first row the values match, defaults included. */
export function matchingRow(table: InputTable, values: Values): TableRow | undefined {
  return table.rows.find((row) => table.inputs.every((input) => sameValue(row.values[input.id], resolved(input, values))));
}

export type RowFit =
  | { fits: true; values: Values }
  /** `type`: the type of the file that is made from this row. */
  | { fits: false; inputs: readonly PanelInput[]; type?: string };

/** What choosing `row` sets, or the inputs whose locked values or defaults prevent a match. */
export function rowFit(
  table: InputTable, row: TableRow, values: Values, isLocked: (input: PanelInput) => boolean, types: readonly ParametricType[], own?: ParametricType,
): RowFit {
  const changes = Object.fromEntries(table.inputs.filter((input) => !isLocked(input)).map((input) => [input.id, row.values[input.id]]));
  // Clearing an editable input restores its default, which can contradict an empty cell.
  const proposed = { ...values, ...changes };
  const other = table.inputs.filter((input) => !sameValue(row.values[input.id], resolved(input, proposed)));
  if (!other.length) return { fits: true, values: changes };
  const type = types.find((candidate) => candidate.path !== own?.path && candidate.row === row.id
    && (table.digest === undefined || candidate.catalog?.digest === table.digest)
    && candidate.definition.digest === own?.definition.digest);
  return { fits: false, inputs: other, ...(type ? { type: type.name ?? type.row } : {}) };
}

/** Rows whose article number, name, id or sizes hold every word of `query`. */
export function findRows(table: InputTable, query: string, locale: string, sizes: (row: TableRow) => string): readonly TableRow[] {
  const words = query.toLocaleLowerCase(locale).split(/\s+/).filter(Boolean);
  if (!words.length) return table.rows;
  return table.rows.filter((row) => {
    const text = [row.id, row.article, localised(row.name, locale), sizes(row)].join(' ').toLocaleLowerCase(locale);
    return words.every((word) => text.includes(word));
  });
}
