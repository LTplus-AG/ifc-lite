/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An ETIM xChange V2.0 file, an importer profile and a definition to a data package and a report.
 *
 * A row is written whole or not at all: any finding in `problems` keeps it out of the package.
 * Nothing here reads or writes a file.
 */

import { canonicalStringify } from '@ifc-lite/ifcx';
import type { Evaluator } from '../param/evaluator.js';
import { checkPackage, loadDefinition, readChecks, runCases } from '../param/evaluate.js';
import { evaluateRow } from './evaluate-row.js';
import { shown, type Finding } from '../param/finding.js';
import { Findings, firstOf, MAX_ALL_FINDINGS, MAX_ALL_NOTES, MAX_FINDINGS, type Budget } from './findings.js';
import { checkFit, copyDefinition, readDefinition, type CopyOptions } from './definition.js';
import { InputError, own } from '../param/json-input.js';
import { articleOf, OTHER_ROW, readMetadata, ROW_ID, rowIdOf, shared, successorCell, type Metadata } from './numbers.js';
import { axesReading, parseProfile, type Profile, type Reading } from './profile.js';
import { readRow, type Cell } from './row.js';
import { readCatalogue, XCHANGE_SCHEMA, type XProduct } from './xchange.js';

export const NOT_TESTED = 'This importer was not tested on real manufacturer data. Check every row against the data sheet.';

export interface ImportRequest {
  catalogue: unknown;
  profile: unknown;
  definition: unknown;
  /** How messages name the three inputs. */
  names: { catalogue: string; profile: string; definition: string };
  /** The maker as the file writes it, needed when the file has several. */
  maker?: string;
  /** With it, the definition is a reference definition and gets a copy. Without it, it is the maker's own. */
  copy?: Omit<CopyOptions, 'manufacturer' | 'outputGrant'>;
  package: { version: string; licence: string; outputGrant: string };
  /** Ids of the readings accepted in this run. */
  accept: string[];
  /** Answers of earlier runs. */
  answers: Answer[];
  /** Product number to row id, or for a product of another package to `<package id>#<row>`. */
  rowIds: ReadonlyMap<string, string>;
}

/** An accepted reading. It counts for one maker, one version of the class and exactly this text. */
export interface Answer { manufacturer: string; class: string; version: string; id: string; reading: string }

export interface RowReport {
  article: string; path: string; row: string | null;
  /** The id of its package, null for a refused row. */
  package: string | null;
  written: boolean; problems: Finding[]; notes: Finding[];
}

export interface ImportReport {
  format: 'ifc-lite-etim-import-report/0';
  notice: string;
  schema: typeof XCHANGE_SCHEMA;
  evaluator: string;
  manufacturer: string;
  classes: { product: string; modelling: string };
  definition: { id: string; version: string; digest: string; copiedFrom?: string; notes: string[] };
  /** One entry, or none when nothing is written. */
  packages: { id: string; version: string; digest: string; rows: number; bytes: number }[];
  /** What the import takes from ETIM without a public source, and whether the user accepted it. */
  readings: (Pick<Reading, 'id' | 'reading' | 'note'> & { state: 'accepted' | 'open' | 'reported' })[];
  /** What to answer before the refused rows can be written. */
  questions: { id: string; reading: string; note: string; rows: number; answer: string }[];
  counts: { written: number; refused: number; otherMakers: number; otherClasses: number; notes: number };
  /** What concerns no single product. */
  notes: string[];
  rows: RowReport[];
}

export interface ImportResult {
  report: ImportReport;
  /** Null when no row was accepted, so that nothing is written. */
  files: { definition: string | null; package: string } | null;
  /** The id of the package, also when none is written. */
  packageId: string;
  /** The answers of this maker and class that now hold, for the next run. */
  answers: Answer[];
}

interface Candidate { product: XProduct; article: string; row: string | null; problems: Findings; notes: Findings; written: boolean; cells: Record<string, Cell>; metadata: Metadata }

/** How many problems and notes all products together may add to the report. */
const REPORT_LIMITS = { problems: MAX_ALL_FINDINGS, notes: MAX_ALL_NOTES };

export function importEtim(request: ImportRequest, evaluator: Evaluator, limits = REPORT_LIMITS): ImportResult {
  const { names } = request;
  const profile = parseProfile(request.profile, names.profile);
  const given = readDefinition(request.definition, names.definition);
  checkFit(given.json, given.facts, profile);
  const budget: Budget = { left: limits.problems };
  const forNotes: Budget = { left: limits.notes };
  const catalogue = readCatalogue(request.catalogue, names.catalogue, { product: profile.product.code, modelling: profile.modelling.code }, budget);
  const maker = theMaker(catalogue.products, request.maker?.normalize('NFC'), profile, names.catalogue);
  const products = catalogue.products.filter((p) => p.maker === maker || p.maker === '');

  const definition = makerDefinition(request, given, maker);
  const document = loadDefinition(evaluator, definition.text, [], names.definition);
  try {
    if (definition.copied) {
      const { failed, undecided } = runCases(document);
      if (failed.length > 0) throw new InputError(`the copy of ${given.facts.id} fails its flex case ${failed.join(', ')}`);
      if (undecided.length > 0) definition.notes.push(`Flex case ${undecided.join(', ')} needs a geometry kernel or reached a limit, and was not decided.`);
    }
    const { accepted, answers } = acceptedReadings(request, profile, maker);
    const asks = new Map<string, number>();
    const candidates = products.map((product): Candidate => {
      const values = readRow(product, { profile, inputs: definition.facts.inputs as Record<string, { type: unknown }>, accepted, budget: forNotes });
      const meta = readMetadata(product, catalogue.language);
      for (const id of new Set(values.asks)) asks.set(id, (asks.get(id) ?? 0) + 1);
      const article = articleOf(product);
      const row = request.rowIds.get(article) ?? rowIdOf(article);
      const { problems, notes } = values;
      problems.add(...meta.problems);
      notes.add(...meta.notes);
      if (article !== '' && !ROW_ID.test(row)) problems.add({ code: 'rowId', path: product.path, message: `${shown(row)} is no row id. Name one for this product with --row-ids` });
      const cells: Record<string, Cell> = Object.fromEntries(profile.notInClass.map((id) => [id, null]));
      return { product, article, row: ROW_ID.test(row) ? row : null, problems, notes, written: false, cells: { ...values.cells, ...cells }, metadata: meta.metadata };
    });
    refuseShared(candidates);
    const usable = candidates.filter((c) => c.problems.size === 0).length;
    if (usable > MAX_ROWS) fail(`${usable} rows are more than the ${MAX_ROWS} of one package. Split the file`);
    const representations = [...new Set(document.describe().representations)];
    const checks = readChecks(document);
    for (const c of candidates) {
      if (c.problems.size > 0) continue;
      const { problems, notes } = evaluateRow(document, c.cells, representations, checks);
      c.problems.add(...problems);
      c.notes.add(...notes);
    }
    const written = writePackage(request, evaluator, definition, candidates);
    const unseen = candidates.find((c) => c.written && c.notes.left > 0);
    if (unseen) {
      const { size, left } = unseen.notes;
      const [limit, way] = size > MAX_FINDINGS ? [`${MAX_FINDINGS} notes for one product`, 'Take this product out of the file'] : [`${limits.notes} notes for all products`, 'Split the file'];
      fail(`the report has no room for ${left} notes about the product ${shown(unseen.article)}. It lists up to ${limit}, and no row is written with a change nobody can see. ${way}`);
    }
    const digest = evaluator.digest(document.canonical);
    if (!digest.ok) throw new InputError(`${names.definition} has no digest`);
    const refused = candidates.length - (written?.rows ?? 0);
    const report: ImportReport = {
      format: 'ifc-lite-etim-import-report/0',
      notice: NOT_TESTED,
      schema: XCHANGE_SCHEMA,
      evaluator: `ifcx-param ${evaluator.version}`,
      manufacturer: maker,
      classes: { product: profile.product.code, modelling: `${profile.modelling.code} version ${profile.modelling.version}` },
      definition: {
        id: definition.facts.id, version: definition.facts.version, digest: digest.digest,
        ...(definition.copied ? { copiedFrom: `${given.facts.id}@${given.facts.version}` } : {}), notes: definition.notes,
      },
      packages: written ? [{ id: written.id, version: request.package.version, digest: written.digest, rows: written.rows, bytes: Buffer.byteLength(written.text) }] : [],
      readings: readings(profile).filter((r) => !r.confirmed).map(({ id, reading, note, refuseUnlessAccepted }) => ({
        id, reading, note, state: !refuseUnlessAccepted ? 'reported' : accepted.has(id) ? 'accepted' : 'open',
      })),
      questions: readings(profile).filter((r) => asks.has(r.id)).map(({ id, reading, note }) => ({ id, reading, note, rows: asks.get(id)!, answer: `--accept ${id}` })),
      counts: { written: written?.rows ?? 0, refused, otherMakers: catalogue.products.length - products.length, otherClasses: catalogue.otherProducts, notes: candidates.reduce((n, c) => n + c.notes.size, 0) },
      notes: unusedRowIds(request.rowIds, candidates),
      rows: candidates.map((c): RowReport => ({ article: c.article, path: c.product.path, row: c.row, package: c.written ? definition.facts.catalog : null, written: c.written, problems: c.problems.listed(), notes: c.notes.listed() })),
    };
    return { report, files: written && { definition: definition.copied ? definition.text : null, package: written.text }, packageId: definition.facts.catalog, answers };
  } finally {
    document.free();
  }
}

/** The readings of a profile, the axes among them when a feature of the class is a point. */
function readings(profile: Profile): Reading[] {
  return profile.features.some((f) => f.type === 'coordinate') ? [...profile.readings, axesReading(profile)] : profile.readings;
}

function theMaker(products: readonly XProduct[], wanted: string | undefined, profile: Profile, name: string): string {
  const makers = [...new Set(products.map((p) => p.maker).filter((m) => m !== ''))];
  if (makers.length === 0) throw new InputError(`${name} has no product of ${profile.product.code} or ${profile.modelling.code}`);
  if (wanted !== undefined) return makers.includes(wanted) ? wanted : fail(`${name} has no such product of ${shown(wanted)}. It has ${makers.map(shown).join(', ')}`);
  return makers.length === 1 ? makers[0]! : fail(`${name} has products of several makers, and a definition is for one. Choose with --maker: ${makers.map(shown).join(', ')}`);
}

function fail(message: string): never {
  throw new InputError(message);
}

type Definition = ReturnType<typeof readDefinition> & { text: string; copied: boolean; notes: string[] };

function makerDefinition(request: ImportRequest, given: ReturnType<typeof readDefinition>, maker: string): Definition {
  if (!request.copy) {
    if (given.facts.manufacturer?.normalize('NFC') !== maker) fail(`${request.names.definition} is a definition of ${shown(given.facts.manufacturer)}, and the products are of ${shown(maker)}. Give --id to make a copy of it for this maker`);
    return { ...given, text: JSON.stringify(given.json), copied: false, notes: [] };
  }
  const { json, unchangedTexts } = copyDefinition(given.json, { ...request.copy, manufacturer: maker, outputGrant: request.package.outputGrant });
  return {
    ...readDefinition(json, `the copy of ${request.names.definition}`),
    // A writer stores text in NFC (spec/value-resolution.md of ifcx-param), a licence given in another form too.
    text: `${JSON.stringify(json, null, 2)}\n`.normalize('NFC'),
    copied: true,
    notes: unchangedTexts.map((language) => `The description in "${language}" is that of the original. Check that it is true of these products.`),
  };
}

function acceptedReadings(request: ImportRequest, profile: Profile, maker: string): { accepted: Set<string>; answers: Answer[] } {
  const open = readings(profile).filter((r) => r.refuseUnlessAccepted && !r.confirmed);
  const unknown = request.accept.find((id) => !open.some((r) => r.id === id));
  if (unknown !== undefined) fail(`--accept ${unknown}: this profile ${open.length === 0 ? 'asks nothing' : `asks for ${open.map((r) => r.id).join(', ')}`}`);
  const answers = open.map((r): Answer => ({ manufacturer: maker, class: profile.modelling.code, version: profile.modelling.version, id: r.id, reading: r.reading }))
    .filter((a) => request.accept.includes(a.id) || request.answers.some((b) => canonicalStringify(a) === canonicalStringify(b)));
  return { accepted: new Set(answers.map((a) => a.id)), answers };
}

/** Refuses every product that shares a number or a row id with another one. */
function refuseShared(candidates: Candidate[]): void {
  const refuse = (code: string, keys: (c: Candidate) => readonly string[], message: (value: string) => string) => {
    for (const [c, value] of shared(candidates, keys)) c.problems.add({ code, path: c.product.path, message: message(value) });
  };
  refuse('articleTwice', (c) => (c.article === '' ? [] : [c.article]), (value) => `more than one product has the number ${shown(value)}`);
  // Each number a product lists counts, also when its row takes none of them.
  refuse('gtinTwice', (c) => c.product.gtins.map((gtin) => gtin.padStart(14, '0')), (value) => `more than one product has the GTIN ${value.replace(/^0+/, '')}`);
  // Products with one number have one row id too, which the first message says.
  const articles = new Map<string, Set<string>>();
  for (const { row, article } of candidates) {
    if (row !== null) articles.set(row, (articles.get(row) ?? new Set()).add(article));
  }
  for (const { product, row, problems } of candidates) {
    if (row === null || articles.get(row)!.size < 2) continue;
    problems.add({ code: 'rowIdTwice', path: product.path, message: `more than one product gets the row id ${row}. Name another with --row-ids` });
  }
}

/** A number of the `--row-ids` file that no product and no successor has is most likely misspelt. */
function unusedRowIds(given: ReadonlyMap<string, string>, candidates: readonly Candidate[]): string[] {
  const known = new Set(candidates.flatMap((c) => [c.article, ...c.product.successors.map((s) => s.normalize('NFC'))]));
  const unused = [...given.keys()].filter((number) => !known.has(number));
  if (unused.length === 0) return [];
  return [`The file of row ids names products that are not in this import: ${firstOf(unused.map(shown))}`];
}

const ROLES = { articleNumber: 'article', gtin: 'gtin', gln: 'gln', status: 'status', successor: 'successor', validFrom: 'validFrom', validTo: 'validTo', name: 'text' } as const;

/** `limitTable` and `limitEmbedded` of ifcx-param. */
const MAX_ROWS = 10_000;
const MAX_PACKAGE_BYTES = 4_194_304;

/** Builds the package from the rows without a problem, and again without those the evaluator refuses. */
function writePackage(request: ImportRequest, evaluator: Evaluator, definition: Definition, candidates: Candidate[]) {
  const taken = Object.keys(definition.facts.inputs);
  const columnOf = (name: string): string => (taken.includes(name) ? columnOf(`${name}_`) : name);
  const columns = Object.fromEntries([
    ...taken.map((id) => [id, { role: 'input' }]),
    ...Object.entries(ROLES).map(([name, role]) => [columnOf(name), { role }]),
  ]);
  const id = definition.facts.catalog;
  for (;;) {
    const rows = candidates.flatMap((c) => (c.problems.size === 0 && c.row !== null ? [{ ...c, candidate: c, row: c.row }] : []));
    if (rows.length === 0) return null;
    const rowOf = new Map(rows.map((c) => [c.article, c.row]));
    const successors = new Map(rows.map((c) => [c, successorCell(c.product, c.row, rowOf, request.rowIds)]));
    const text = canonicalStringify({
      form: 'canonical', kind: 'package', id, version: request.package.version, for: definition.facts.id, language: definition.facts.language,
      licence: request.package.licence, outputGrant: request.package.outputGrant, columns,
      rows: Object.fromEntries(rows.map((c) => [c.row, {
        ...c.cells,
        ...Object.fromEntries(Object.entries({ ...c.metadata, successor: successors.get(c)!.cell }).map(([name, cell]) => [columnOf(name), cell])),
      }])),
    });
    const bytes = Buffer.byteLength(text);
    if (bytes > MAX_PACKAGE_BYTES) fail(`the package of ${rows.length} rows would be larger than ${MAX_PACKAGE_BYTES} bytes, which hold about ${Math.floor((rows.length * MAX_PACKAGE_BYTES) / bytes)} of them. Split the file`);
    const digest = evaluator.digest(text);
    if (!digest.ok) return fail('the package has no digest');
    const document = loadDefinition(evaluator, definition.text, [text], request.names.definition);
    let refused: Map<string, Finding[]>;
    try {
      refused = checkPackage(document, text, { package: `${id}@${request.package.version}`, digest: digest.digest }, rows.map((c) => c.row));
    } finally {
      document.free();
    }
    if (refused.size === 0) {
      for (const c of rows) {
        c.candidate.written = true;
        const { note } = successors.get(c)!;
        if (note) c.notes.add(note);
      }
      return { id, digest: digest.digest, text, rows: rows.length };
    }
    const byRow = new Map(rows.map((c) => [c.row, c]));
    for (const [row, findings] of refused) (byRow.get(row) ?? fail(`the evaluator refuses the row ${shown(row)}, which is not in the package`)).problems.add(...findings);
  }
}

/** The `--row-ids` file: an object of product number to row id, or to a row of another package. */
export function readRowIds(value: unknown, name: string): Map<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(`${name} is not an object of product numbers and row ids`);
  const out = new Map<string, string>();
  for (const number of Object.keys(value)) {
    const row = own(value as Record<string, unknown>, number);
    if (typeof row !== 'string' || !(ROW_ID.test(row) || OTHER_ROW.test(row))) return fail(`${name}: ${shown(number)} has no row id, but ${shown(row)}. A row id is a letter, then letters, digits or _`);
    if (out.has(number.normalize('NFC'))) return fail(`${name} names ${shown(number)} twice, in two spellings`);
    out.set(number.normalize('NFC'), row);
  }
  return out;
}

export const ANSWERS_FORMAT = 'ifc-lite-etim-answers/0';

export function readAnswers(value: unknown, name: string): Answer[] {
  const file = value as { format?: unknown; answers?: unknown } | null;
  if (typeof file !== 'object' || file?.format !== ANSWERS_FORMAT || !Array.isArray(file.answers)) return fail(`${name} is not a file of answers (${ANSWERS_FORMAT})`);
  return file.answers.map((a: Partial<Answer> | null, i): Answer => {
    const text = (key: keyof Answer): string => (typeof a?.[key] === 'string' ? a[key] : fail(`${name}: answer ${i + 1} has no ${key}`));
    return { manufacturer: text('manufacturer').normalize('NFC'), class: text('class'), version: text('version'), id: text('id'), reading: text('reading') };
  });
}

/** The answers of a file with those of this run added, in a fixed order. */
export function mergeAnswers(before: readonly Answer[], now: readonly Answer[]): Answer[] {
  return [...new Map([...before, ...now].map((a) => [canonicalStringify(a), a]))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, a]) => a);
}
