/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The data packages of an import: one for the family of the definition, or one for each value of a
 * column that the maker names (spec-sketch.md of ifcx-param, "Splitting").
 */

import { canonicalStringify } from '@ifc-lite/ifcx';
import { exactDecimal } from './decimal.js';
import { DOC_ID, type readDefinition } from './definition.js';
import type { Evaluator } from '../param/evaluator.js';
import { checkPackage, loadDefinition } from '../param/evaluate.js';
import { shown, type Finding } from '../param/finding.js';
import { firstOf, type Findings } from './findings.js';
import { InputError, isObject, own } from '../param/json-input.js';
import { ROW_ID, successorCell, type Metadata } from './numbers.js';
import type { Profile } from './profile.js';
import type { Cell, RowValues } from './row.js';
import type { XProduct } from './xchange.js';

/** A product of the file on its way to a row. */
export interface Candidate {
  product: XProduct;
  article: string;
  row: string | null;
  /** The id of its package. */
  package: string;
  problems: Findings;
  notes: Findings;
  written: boolean;
  cells: Record<string, Cell>;
  metadata: Metadata;
}

export type Definition = ReturnType<typeof readDefinition> & { text: string; copied: boolean; notes: string[] };

export interface WrittenPackage { id: string; digest: string; text: string; rows: number }

export interface PackageOptions { version: string; licence: string; outputGrant: string }

const ROLES = { articleNumber: 'article', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', name: 'text' } as const;

/** `limitTable` and `limitEmbedded` of ifcx-param. */
const MAX_ROWS = 10_000;
const MAX_PACKAGE_BYTES = 4_194_304;

function fail(message: string): never {
  throw new InputError(message);
}

type Row = Candidate & { candidate: Candidate; row: string };

/** The rows without a problem, by the id of their package. */
function rowsByPackage(candidates: readonly Candidate[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const candidate of candidates) {
    if (candidate.problems.size > 0 || candidate.row === null) continue;
    const row = { ...candidate, candidate, row: candidate.row };
    const group = out.get(candidate.package);
    if (group) group.push(row);
    else out.set(candidate.package, [row]);
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Stops before the rows are evaluated, which takes long. */
export function checkRowCount(candidates: readonly Candidate[]): void {
  for (const [id, { length }] of rowsByPackage(candidates)) if (length > MAX_ROWS) fail(`${length} rows are more than the ${MAX_ROWS} of one package (${id}). ${SMALLER}`);
}

const SMALLER = 'Split the file, or name an input or a feature with --split-by that gives smaller parts';

/** Builds the packages from the rows without a problem, and again without those the evaluator refuses. */
export function writePackages(options: PackageOptions, rowIds: ReadonlyMap<string, string>, evaluator: Evaluator, definition: Definition, name: string, candidates: readonly Candidate[]): WrittenPackage[] {
  const { facts } = definition;
  const taken = Object.keys(facts.inputs);
  const columnOf = (column: string): string => (taken.includes(column) ? columnOf(`${column}_`) : column);
  const columns = Object.fromEntries([
    ...taken.map((id) => [id, { role: 'input' }]),
    ...Object.entries(ROLES).map(([column, role]) => [columnOf(column), { role }]),
  ]);
  for (;;) {
    const parts = rowsByPackage(candidates);
    const placeOf = new Map([...parts.values()].flat().map((c) => [c.article, { row: c.row, package: c.package }]));
    const notes: [Candidate, Finding][] = [];
    let refused = false;
    const packages = [...parts].map(([id, rows]): WrittenPackage => {
      const text = canonicalStringify({
        form: 'canonical', kind: 'package', id, version: options.version, for: facts.id, language: facts.language,
        licence: options.licence, outputGrant: options.outputGrant, columns,
        rows: Object.fromEntries(rows.map((c) => {
          const { cell, note } = successorCell(c.product, { row: c.row, package: id }, placeOf, rowIds);
          if (note) notes.push([c.candidate, note]);
          return [c.row, { ...c.cells, ...Object.fromEntries(Object.entries({ ...c.metadata, successor: cell }).map(([column, value]) => [columnOf(column), value])) }];
        })),
      });
      const bytes = Buffer.byteLength(text);
      if (bytes > MAX_PACKAGE_BYTES) fail(`the package ${id} of ${rows.length} rows would be larger than ${MAX_PACKAGE_BYTES} bytes, which hold about ${Math.floor((rows.length * MAX_PACKAGE_BYTES) / bytes)} of them. ${SMALLER}`);
      const digest = evaluator.digest(text);
      if (!digest.ok) return fail(`the package ${id} has no digest`);
      const document = loadDefinition(evaluator, definition.text, [text], name);
      try {
        const byRow = new Map(rows.map((c) => [c.row, c.candidate]));
        for (const [row, findings] of checkPackage(document, text, { package: `${id}@${options.version}`, digest: digest.digest }, byRow.keys())) {
          (byRow.get(row) ?? fail(`the evaluator refuses the row ${shown(row)}, which is not in the package`)).problems.add(...findings);
          refused = true;
        }
      } finally {
        document.free();
      }
      return { id, digest: digest.digest, text, rows: rows.length };
    });
    if (refused) continue;
    for (const { candidate } of [...parts.values()].flat()) candidate.written = true;
    for (const [candidate, note] of notes) candidate.notes.add(note);
    return packages;
  }
}

export const PART = /^[a-z0-9][a-z0-9-]*$/;
const FEATURE = /^(EF[0-9]{6})(?:@(0|[1-9][0-9]*))?$/;

export interface Split {
  /** The part of a row, or why it has none. */
  partOf(values: RowValues): { part: string } | { problem: string };
  /** The values that `--part` named and a product has, with the names. */
  used: Map<string, string>;
  /** Stops when a name is also a value of the file, whose products would get into the same part unasked. */
  checkNames(): void;
}

/** `--part`: `<value>=<name>`, for a value that cannot name its part, or that the maker calls something else. */
export function readPartNames(given: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of given) {
    const at = entry.indexOf('=');
    const [value, name] = [entry.slice(0, at).trim(), entry.slice(at + 1).trim()];
    if (at < 0 || value === '') fail(`--part ${shown(entry)} has another form than EV000460=stainless-steel`);
    if (!PART.test(name)) fail(`--part ${shown(entry)}: ${shown(name)} is no name of a part, which takes small letters, digits and -`);
    if (out.has(value)) fail(`--part names the value ${shown(value)} twice`);
    out.set(value, name);
  }
  return out;
}

/** `--split-by`: an input of the definition, a feature of the product class, or `<feature>@<port>` of the modelling class. */
export function splitBy(by: string, names: ReadonlyMap<string, string>, inputs: Readonly<Record<string, unknown>>, profile: Profile): Split {
  const feature = FEATURE.exec(by);
  const mapped = profile.features.find((f) => f.feature === feature?.[1] && f.portCode === feature[2] && f.classOf === (feature[2] === undefined ? 'product' : 'modelling'));
  const given = (values: RowValues): string | undefined => {
    if (!feature) return textOf(own(values.cells, by));
    const [, code, port] = feature;
    const features = port === undefined ? values.entry?.features : values.entry?.ports.find((p) => p.code === port)?.features;
    const { EtimValueCode, EtimValueNumeric, EtimValueLogical } = features?.find((f) => f.code === code)?.values ?? {};
    if (EtimValueNumeric === undefined) return textOf(EtimValueCode ?? EtimValueLogical);
    const number = exactDecimal(String(EtimValueNumeric));
    // What the profile reads as not stated is no value here either.
    return number === '0' && mapped?.type === 'number' && mapped.zeroIsUndefined ? undefined : number;
  };
  if (!feature && !Object.hasOwn(inputs, by)) fail(`--split-by ${shown(by)} is no input of the definition and no feature, such as EF000040 or, of the modelling class, EF000040@0`);
  const used = new Map<string, string>();
  const values = new Set<string>();
  const partOf: Split['partOf'] = (row) => {
    const value = given(row);
    if (value === undefined) return { problem: `${by} has no single value, so the row has no part` };
    values.add(value);
    const name = names.get(value);
    if (name !== undefined) used.set(value, name);
    else if (!PART.test(value)) return { problem: `${by} has the value ${shown(value)}, which cannot stand in the id of a package: that takes small letters, digits and -. Name its part with --part ${value}=<name>` };
    return { part: name ?? value };
  };
  const checkNames = () => {
    for (const [value, name] of names) {
      if (value !== name && values.has(name) && names.get(name) !== name) fail(`--part ${value}=${name}: ${name} is also a value of ${by} in the file. Take another name, or add --part ${name}=${name} if both belong in one package`);
    }
  };
  return { partOf, used, checkNames };
}

function textOf(value: Cell | string | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'object') return String(value);
  return 'member' in value ? value.member : value.q;
}

/** The packages of the last release. */
export interface Previous {
  rowsOf: Map<string, readonly string[]>;
  /** The part of each row. More than one when the release does not say which. */
  partsOf: Map<string, string[]>;
}

export function readPrevious(files: readonly { value: unknown; name: string }[], family: string): Previous {
  const rowsOf = new Map<string, readonly string[]>();
  const places = new Map<string, { id: string; movedTo?: string }[]>();
  const ofFamily = (id: string) => id === family || id.startsWith(`${family}/`);
  for (const { value, name } of files) {
    if (!isObject(value) || value.kind !== 'package' || typeof value.id !== 'string' || !isObject(value.rows)) return fail(`${name} is not a data package`);
    const { id, rows } = value;
    if (!ofFamily(id)) return fail(`${name} is the package ${shown(id)}, which is not of the family ${family}`);
    // Both go into messages, and no package has another form of them.
    const wrong = DOC_ID.test(id) ? Object.keys(rows).find((row) => !ROW_ID.test(row)) : id;
    if (wrong !== undefined) return fail(`${name} is not a data package: ${shown(wrong)} is no id`);
    if (rowsOf.has(id)) return fail(`${name} is the package ${id}, which --previous names twice`);
    rowsOf.set(id, Object.keys(rows));
    const column = Object.entries(isObject(value.columns) ? value.columns : {}).find(([, c]) => isObject(c) && c.role === 'successor')?.[0];
    for (const [row, cells] of Object.entries(rows)) {
      const successor = column !== undefined && isObject(cells) ? own(cells, column) : undefined;
      const [to, ...rest] = typeof successor === 'string' ? successor.split('#') : [];
      const moved = to !== undefined && rest.length === 1 && rest[0] === row && to !== id && DOC_ID.test(to) && ofFamily(to);
      places.set(row, [...(places.get(row) ?? []), { id, ...(moved && { movedTo: to }) }]);
    }
  }
  const partsOf = new Map([...places].map(([row, all]) => {
    // The part that counts is the one that does not send the row on, or the one it is sent to when no file has the row there.
    const has = all.map((p) => p.id);
    const stays = all.filter((p) => p.movedTo === undefined).map((p) => p.id);
    const sentTo = [...new Set(all.flatMap((p) => (p.movedTo === undefined || has.includes(p.movedTo) ? [] : [p.movedTo])))];
    return [row, [stays, sentTo, has].find((ids) => ids.length > 0)!];
  }));
  return { rowsOf, partsOf };
}

/** Refuses each row that was in another part: planning files pin it there. */
export function refuseMoved(candidates: readonly Candidate[], { partsOf }: Previous): void {
  for (const { product, row, package: id, problems } of candidates) {
    const before = row === null ? undefined : partsOf.get(row);
    if (!before) continue;
    if (before.length > 1) problems.add({ code: 'partTwice', path: product.path, message: `the last release has the row ${row} in ${before.join(' and ')}, and no successor says which part counts. Only one may be without the successor <package id>#${row}` });
    else if (before[0] !== id) problems.add({ code: 'partMoved', path: product.path, message: `the row ${row} was in ${before[0]} and would move to ${id}. A row keeps its part. If it has to move, keep it in the earlier package as discontinued, with the successor ${id}#${row}` });
  }
}

/** What this import does not write of a package of the last release. */
export interface LostRows {
  package: string;
  written: boolean;
  /** The rows that are not in the package any more, and the package each is in now. */
  lost: { row: string; nowIn: string | null }[];
}

/** For each package of the last release. Whether a product that is gone is discontinued is for the maker to say. */
export function lostRows({ rowsOf }: Previous, candidates: readonly Candidate[]): LostRows[] {
  const now = new Map(candidates.flatMap((c) => (c.written && c.row !== null ? [[c.row, c.package] as const] : [])));
  const written = new Set(now.values());
  return [...rowsOf].map(([id, rows]) => ({
    package: id, written: written.has(id),
    lost: rows.filter((row) => now.get(row) !== id).map((row) => ({ row, nowIn: now.get(row) ?? null })),
  }));
}

/** The same for a reader, with the first rows of each package. */
export function lostNotes(packages: readonly LostRows[]): string[] {
  return packages.filter((p) => !p.written || p.lost.length > 0).map(({ package: id, written, lost }) => {
    const rows = `${lost.length === 1 ? 'one row of the last release is' : `${lost.length} rows of the last release are`} not in it: ${firstOf(lost.map(({ row, nowIn }) => (nowIn === null ? row : `${row} (now in ${nowIn})`)))}`;
    return `${id} ${written ? 'is written' : 'of the last release is not written this time'}${lost.length > 0 ? `, and ${rows}` : ''}${lost.length > 50 ? '. The report lists all of them under "previous"' : ''}`;
  });
}
