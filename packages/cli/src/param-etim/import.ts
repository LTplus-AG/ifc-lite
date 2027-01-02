/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An ETIM xChange V2.0 file, an importer profile and a definition to data packages and a report.
 *
 * A row is written whole or not at all: any finding in `problems` keeps it out of the package.
 * Nothing here reads or writes a file.
 */

import { canonicalStringify } from '@ifc-lite/ifcx';
import type { Evaluator } from '../param/evaluator.js';
import { loadDefinition, readChecks, runCases } from '../param/evaluate.js';
import { evaluateRow } from './evaluate-row.js';
import { shown, type Finding } from '../param/finding.js';
import { firstOf, MAX_ALL_FINDINGS, MAX_ALL_NOTES, MAX_FINDINGS, type Budget } from './findings.js';
import { checkFit, copyDefinition, readDefinition, type CopyOptions } from './definition.js';
import { InputError, own } from '../param/json-input.js';
import { articleOf, OTHER_ROW, readMetadata, ROW_ID, rowIdOf, shared } from './numbers.js';
import { checkRowCount, lostNotes, lostRows, readPrevious, refuseMoved, splitBy, writePackages, type Candidate, type Definition, type LostRows, type PackageOptions } from './packages.js';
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
  package: PackageOptions;
  /** The input or feature whose values part the rows into packages. Without it there is one package. */
  splitBy?: string;
  /** The names of parts, by the value they stand for. */
  partNames?: ReadonlyMap<string, string>;
  /** The packages of an earlier release, whose rows keep their part. */
  previous?: { value: unknown; name: string }[];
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
  packages: { id: string; version: string; digest: string; rows: number; bytes: number }[];
  /** What the packages are split by, and the names of `--part` that were used, for the next release. Null without a split. */
  split: { by: string; names: Record<string, string> } | null;
  /** What is not written any more of each package of `--previous`. */
  previous: LostRows[];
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
  files: { definition: string | null; packages: { id: string; text: string }[] } | null;
  /** The id of the package family, which is the package when the rows are not split. */
  family: string;
  /** The answers of this maker and class that now hold, for the next run. */
  answers: Answer[];
}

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
    const family = definition.facts.catalog;
    const partNames = request.partNames ?? new Map<string, string>();
    if (request.splitBy === undefined && partNames.size > 0) fail('--part names a part of --split-by, which is not given');
    const split = request.splitBy === undefined ? undefined : splitBy(request.splitBy, partNames, definition.facts.inputs, profile);
    const previous = readPrevious(request.previous ?? [], family);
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
      const part = split?.partOf(values);
      // A product that was refused before its values were read has its own message.
      if (part && 'problem' in part && values.entry) problems.add({ code: 'part', path: product.path, message: part.problem });
      const cells: Record<string, Cell> = Object.fromEntries(profile.notInClass.map((id) => [id, null]));
      return { product, article, row: ROW_ID.test(row) ? row : null, package: part && 'part' in part ? `${family}/${part.part}` : family, problems, notes, written: false, cells: { ...values.cells, ...cells }, metadata: meta.metadata };
    });
    split?.checkNames();
    refuseShared(candidates);
    refuseMoved(candidates.filter((c) => c.problems.size === 0), previous);
    checkRowCount(candidates);
    const representations = [...new Set(document.describe().representations)];
    const checks = readChecks(document);
    for (const c of candidates) {
      if (c.problems.size > 0) continue;
      const { problems, notes } = evaluateRow(document, c.cells, representations, checks);
      c.problems.add(...problems);
      c.notes.add(...notes);
      // One place stays free for the note on the successor, which is known only when the packages are written.
      if (c.notes.size >= MAX_FINDINGS) c.problems.add({ code: 'notesMany', path: c.product.path, message: `the import would change or leave out ${c.notes.size} things of this product, more than the ${MAX_FINDINGS - 1} that the report lists` });
    }
    const packages = writePackages(request.package, request.rowIds, evaluator, definition, names.definition, candidates);
    const unseen = candidates.find((c) => c.written && c.notes.left > 0);
    if (unseen) fail(`the report has no room for ${unseen.notes.left} notes about the product ${shown(unseen.article)}, and no row is written with a change nobody can see. Split the file`);
    const digest = evaluator.digest(document.canonical);
    if (!digest.ok) throw new InputError(`${names.definition} has no digest`);
    const written = candidates.filter((c) => c.written).length;
    const lost = lostRows(previous, candidates);
    const unusedParts = [...partNames.keys()].filter((value) => !split?.used.has(value));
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
      packages: packages.map(({ id, digest: pin, rows, text }) => ({ id, version: request.package.version, digest: pin, rows, bytes: Buffer.byteLength(text) })),
      split: split && request.splitBy !== undefined ? { by: request.splitBy, names: Object.fromEntries([...split.used].sort(([a], [b]) => (a < b ? -1 : 1))) } : null,
      previous: lost,
      readings: readings(profile).filter((r) => !r.confirmed).map(({ id, reading, note, refuseUnlessAccepted }) => ({
        id, reading, note, state: !refuseUnlessAccepted ? 'reported' : accepted.has(id) ? 'accepted' : 'open',
      })),
      questions: readings(profile).filter((r) => asks.has(r.id)).map(({ id, reading, note }) => ({ id, reading, note, rows: asks.get(id)!, answer: `--accept ${id}` })),
      counts: { written, refused: candidates.length - written, otherMakers: catalogue.products.length - products.length, otherClasses: catalogue.otherProducts, notes: candidates.reduce((n, c) => n + c.notes.size, 0) },
      notes: [...lostNotes(lost), ...unusedRowIds(request.rowIds, candidates), ...(unusedParts.length > 0 ? [`--part names values that no product has: ${firstOf(unusedParts.map(shown))}`] : [])],
      rows: candidates.map((c): RowReport => ({ article: c.article, path: c.product.path, row: c.row, package: c.written ? c.package : null, written: c.written, problems: c.problems.listed(), notes: c.notes.listed() })),
    };
    return { report, files: packages.length === 0 ? null : { definition: definition.copied ? definition.text : null, packages: packages.map(({ id, text }) => ({ id, text })) }, family, answers };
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
