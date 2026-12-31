/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A definition and a data package to IFCX files with an evaluated, meshed product per row: one file, or
 * more when the rows do not fit into one.
 *
 * A row is written whole or not at all. Nothing here reads or writes a file.
 */

import { canonicalStringify, type IfcxFile } from '@ifc-lite/ifcx';
import type { Document } from 'ifcx-param';
import { all, checkPackage, describe, failedChecks, loadDefinition, readChecks, runCases, type Check } from '../param/evaluate.js';
import type { Evaluator } from '../param/evaluator.js';
import { plain, shown, type Finding } from '../param/finding.js';
import { InputError, isObject, own } from '../param/json-input.js';
import { checkSupported, readBatchDefinition, type BatchDefinition } from './definition.js';
import type { Bake } from './kernel.js';
import { propertyTypes } from './property-types.js';
import { createScene, materialOf, VERSIONS, type EvaluatedRow, type Material } from './scene.js';
import { checkProperty, inputSchema, type Schema } from './schemas.js';

/** Count shared bodies only once. Encoded file size is limited separately. */
const MAX_FILE_BYTES = 500_000_000;
export const MAX_POINTS = 2_000_000;
const MAX_BYTES = 65_536;

export interface BatchRequest {
  definition: unknown;
  package: unknown;
  /** The rows to write, or all. */
  rows?: readonly string[];
  /** How messages name the two inputs. */
  names: { definition: string; package: string };
  timestamp: string;
  /** The points of one file, {@link MAX_POINTS} by default. */
  maxPoints?: number;
  maxFileBytes?: number;
}

export interface BatchRow {
  row: string;
  written: boolean;
  problems: Finding[];
  /** The checks that only warn and did not pass. */
  notes: Finding[];
  /** The file it is in, counted from 1. */
  part?: number;
  /** The paths of its two nodes in the file. */
  type?: string;
  occurrence?: string;
  triangles?: number;
}

export interface BatchReport {
  format: 'ifc-lite-param-batch-report/0';
  evaluator: string;
  definition: { id: string; version: string; digest: string };
  package: { id: string; version: string; digest: string };
  representations: string[];
  counts: { written: number; refused: number };
  /** The files, in order. `file` is where one was written. */
  parts: { part: number; rows: number; points: number; file?: string }[];
  /** What concerns no single row. */
  notes: string[];
  rows: BatchRow[];
}

type Outcome = { row: EvaluatedRow; notes: Finding[] } | { problems: Finding[] };

function evaluate(document: Document, definition: BatchDefinition, pin: { package: string; digest: string }, bake: Bake, row: string, materials: ReadonlyMap<string, Material>, checks: ReadonlyMap<string, Check>): Outcome {
  const problems = (entries: Parameters<typeof describe>[0][]): Finding[] =>
    entries.map((entry) => ({ code: entry.diagnostic.code ?? 'evaluation', path: entry.diagnostic.path, message: describe(entry) }));
  const given = Object.fromEntries([...materials].map(([input, { path }]) => [input, { ref: path }]));
  const node = document.typeNode(row, given, { catalog: pin, maxBytes: MAX_BYTES });
  if (!node.ok) return { problems: problems(all(node)) };
  const result = document.flex(node.values, { representations: definition.profile, part: 'values' });
  const failed = failedChecks(result, checks);
  // A check that only warns leaves the hash in place, and its row is written.
  if (result.sourceHash === undefined) {
    const found = [...failed.problems, ...problems(all(result).filter((entry) => entry.diagnostic.check === undefined))];
    return { problems: found.length > 0 ? found : [{ code: 'evaluation', message: 'the evaluator gave no result' }] };
  }
  const meshed = bake(definition.text, JSON.stringify(node.values), definition.profile);
  // It concerns the definition and not the row, so it would only repeat.
  if (meshed.status === 'load-error') throw new InputError(`the kernel of this ifc-lite cannot read the definition: ${plain(meshed.message)}`);
  if (meshed.status !== 'ok') return { problems: [{ code: meshed.status === 'pending' ? 'pending' : meshed.code ?? 'geometry', path: meshed.path, message: plain(meshed.message) }] };
  if (meshed.sourceHash !== result.sourceHash) throw new InputError(`row ${row}: the evaluator and the kernel read different values. ${VERSIONS}`);
  if (meshed.bakeProfileDigest !== definition.bakeProfileDigest) {
    throw new InputError(`row ${row}: the kernel used a different bake profile. ${VERSIONS}`);
  }
  if (!meshed.children.some((child) => !child.invisible && child.mesh.indices.length > 0)) return { problems: [{ code: 'geometry', message: 'the row has no visible body' }] };
  return {
    row: { row, type: node.attributes, properties: result.properties ?? {}, ports: result.ports, sourceHash: result.sourceHash, children: meshed.children, materials: [...materials.values()] },
    notes: failed.notes,
  };
}

/** The rows to write, in the order of the package. */
function chosen(request: BatchRequest, rows: Readonly<Record<string, unknown>>): string[] {
  const names = Object.keys(rows);
  if (request.rows === undefined) return names;
  const missing = request.rows.filter((row) => !Object.hasOwn(rows, row));
  if (missing.length > 0) throw new InputError(`${request.names.package} has no row ${missing.slice(0, 5).map(shown).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}`);
  const wanted = new Set(request.rows);
  return names.filter((row) => wanted.has(row));
}

/** The material of each material input in a row: that of its cell, or of the definition's default. */
function materialsOf(definition: BatchDefinition, columns: Record<string, unknown>, cells: unknown): Map<string, Material> {
  const out = new Map<string, Material>();
  for (const [input, standard] of definition.materials) {
    const column = own(columns, input);
    const cell = isObject(column) && column.role === 'input' && isObject(cells) ? own(cells, input) : undefined;
    const uri = isObject(cell) && typeof cell.uri === 'string' ? cell.uri : standard;
    if (uri !== undefined) out.set(input, materialOf(uri));
  }
  return out;
}

/** The schema of each key that a `property` column of the package writes on the type nodes. */
function propertyColumns(columns: Record<string, unknown>, name: string): Record<string, Schema> {
  const out: Record<string, Schema> = {};
  for (const [id, column] of Object.entries(columns)) {
    if (!isObject(column) || column.role !== 'property' || typeof column.property !== 'string') continue;
    const schema = column.type === 'material' ? undefined : inputSchema(column.type);
    if (schema === undefined) throw new InputError(`${name}: the column ${plain(id)} has the type ${shown(column.type)}, which this version cannot write`);
    checkProperty(column.property, schema, column.type);
    out[column.property] = schema;
  }
  return out;
}

/** Evaluates the rows and gives each file to `write` as soon as it is full, which may say where it put it. */
export function runBatch(request: BatchRequest, evaluator: Evaluator, bake: Bake, write: (file: IfcxFile, part: number) => string | undefined): BatchReport {
  const { names } = request;
  const pack = request.package;
  if (!isObject(pack) || own(pack, 'kind') !== 'package' || !isObject(pack.rows) || typeof pack.id !== 'string' || typeof pack.version !== 'string') {
    throw new InputError(`${names.package} is not a data package`);
  }
  const text = canonicalStringify(pack);
  const digest = evaluator.digest(text);
  if (!digest.ok) throw new InputError(`${names.package} cannot be read: ${all(digest).slice(0, 5).map(describe).join('; ')}`);
  const pin = { package: `${pack.id}@${pack.version}`, digest: digest.digest };
  const rows = chosen(request, pack.rows);
  if (rows.length === 0) throw new InputError(`${names.package} has no rows`);

  if (isObject(request.definition)) checkSupported(request.definition, names.definition);
  // The stored text is in Unicode form NFC, so what is read beside the evaluator comes from it too.
  const stored = JSON.parse(text) as { columns?: unknown; rows: Record<string, unknown> };
  const columns = isObject(stored.columns) ? stored.columns : {};
  const properties = propertyColumns(columns, names.package);
  const document = loadDefinition(evaluator, JSON.stringify(request.definition), [text], names.definition);
  try {
    const own = evaluator.digest(document.canonical);
    if (!own.ok) throw new InputError(`${names.definition} has no digest`);
    const definition = readBatchDefinition(document.canonical, own.digest, names.definition);
    const cases = runCases(document);
    if (cases.failed.length > 0) throw new InputError(`${names.definition} fails its flex cases ${cases.failed.slice(0, 20).join(', ')}`);
    const faults = checkPackage(document, text, pin, []);
    if (faults.size > 0) {
      const [row, [first]] = [...faults][0] as [string, [Finding]];
      throw new InputError(`${names.package} is refused, and nothing was written: ${faults.size} rows have a fault. Row ${row}: ${first.message}`);
    }

    const measured = propertyTypes(document.canonical, [text], evaluator);
    const scene = createScene(definition, { id: pack.id, text, digest: digest.digest, properties, propertyTypes: measured.types }, `ifcx-param@${evaluator.version}`);
    const parts: BatchReport['parts'] = [];
    let inPart = 0;
    const finish = () => {
      if (inPart === 0) return;
      const part = parts.length + 1;
      const points = scene.points();
      const file = write(scene.finish(request.timestamp, part), part);
      parts.push({ part, rows: inPart, points, ...(file !== undefined && { file }) });
      inPart = 0;
    };
    const cells = stored.rows;
    const checks = readChecks(document);
    const reported = rows.map((row): BatchRow => {
      const outcome = evaluate(document, definition, pin, bake, row, materialsOf(definition, columns, cells[row]), checks);
      if ('problems' in outcome) return { row, written: false, problems: outcome.problems, notes: [] };
      const { children } = outcome.row;
      if (scene.points(children) > (request.maxPoints ?? MAX_POINTS)) finish();
      const limit = Math.min(request.maxFileBytes ?? MAX_FILE_BYTES, MAX_FILE_BYTES);
      let added = scene.add(outcome.row, request.timestamp, limit);
      if (!added && inPart) {
        finish();
        added = scene.add(outcome.row, request.timestamp, limit);
      }
      if (!added) throw new InputError(`row ${row} cannot fit in an IFCX file of ${limit} bytes`);
      inPart++;
      return { row, written: false, problems: [], notes: outcome.notes, part: parts.length + 1, ...added, triangles: children.reduce((n, child) => n + child.mesh.indices.length / 3, 0) };
    });
    finish();
    const writtenParts = new Set(parts.filter((p) => p.file !== undefined).map((p) => p.part));
    for (const row of reported) {
      if (row.part !== undefined && writtenParts.has(row.part)) row.written = true;
    }
    const written = reported.filter((r) => r.written).length;
    const refused = reported.filter((r) => r.problems.length > 0).length;
    const notes = [
      ...(cases.undecided.length > 0 ? [`The evaluator could not decide the flex cases ${cases.undecided.join(', ')}`] : []),
      ...(measured.incomplete ? ['What some properties measure could not be read, so their schemas may lack a quantity kind'] : []),
    ];
    return {
      format: 'ifc-lite-param-batch-report/0',
      evaluator: `ifcx-param ${evaluator.version}`,
      definition: { id: definition.id, version: definition.version, digest: definition.digest },
      package: { id: pack.id, version: pack.version, digest: digest.digest },
      representations: definition.profile,
      counts: { written, refused },
      parts,
      notes,
      rows: reported,
    };
  } finally {
    document.free();
  }
}
