/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight CLI entry point for `ifc-lite export`.
 *
 * Kept free of eager imports from `@ifc-lite/query`, `@ifc-lite/export`,
 * `@ifc-lite/parser`, `@ifc-lite/sdk`, and `@ifc-lite/geometry` so unfiltered
 * Rust-backed geometry/energy/cityjson/geoparquet/3dm exports skip both module
 * graph loading (~1,600 ESM modules) and the unused TypeScript parse + query.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ComparisonOp } from '@ifc-lite/sdk';
import { getFlag, fatal, writeOutput, writeWarnings, validateLimit } from '../output.js';
import { outputOverInput } from '../same-file.js';
import type { ModelInput } from '../model-input.js';
import { WHOLE_MODEL_EXPORT_FORMATS, exportDirect, exportsFromBytes } from './export-direct.js';

/** Parse a --where filter string into psetName, propName, operator, value. */
export function parseWhereFilter(filter: string): { psetName: string; propName: string; operator: string; value?: string } {
  const dotIdx = filter.indexOf('.');
  if (dotIdx <= 0) {
    fatal(`Invalid --where syntax: "${filter}". Expected: PsetName.PropName[=Value]`);
  }

  const psetName = filter.slice(0, dotIdx);
  const rest = filter.slice(dotIdx + 1);

  // `~=` MUST be checked before `=` and `~` -- see the same note in
  // `where-filter.ts`, whose token list this mirrors.
  for (const op of ['!=', '>=', '<=', '~=', '>', '<', '=', '~']) {
    const opIdx = rest.indexOf(op);
    if (opIdx > 0) {
      const propName = rest.slice(0, opIdx);
      const value = rest.slice(opIdx + op.length);
      const mappedOp = op === '~' ? 'contains' : op === '~=' ? 'matches' : op;
      return { psetName, propName, operator: mappedOp, value };
    }
  }

  return { psetName, propName: rest, operator: 'exists' };
}

/**
 * B9/F6: Auto-prefix Ifc for --type if user omits it.
 */
function normalizeTypeName(typeStr: string): string {
  return typeStr.split(',').map(t => {
    const trimmed = t.trim();
    if (trimmed.startsWith('Ifc') || trimmed.startsWith('IFC') || trimmed.startsWith('ifc')) {
      return trimmed;
    }
    const prefixed = 'Ifc' + trimmed;
    process.stderr.write(`Note: Auto-corrected type "${trimmed}" → "${prefixed}"\n`);
    return prefixed;
  }).join(',');
}

/** Stringify a column value for CSV output */
export function columnValueToCsv(value: unknown): string {
  if (value == null) return '';
  return String(value);
}

/** Flags of `export` that take a value; their values are never the input path. */
const EXPORT_VALUE_FLAGS = new Set([
  '--format', '--out', '--type', '--columns', '--separator', '--limit', '--where',
  '--units', '--coordinates', '--layers', '--properties', '--3dm-version',
  '--storey', '--name', '--schema', '--scale', '--kernel', '--retained-engine', '--retained-report', '--up-axis',
  '--latitude', '--longitude', '--elevation', '--date', '--sky', '--north', '--ground-reflectance',
  '--turbidity', '--horizontal-illuminance', '--workplane-height', '--grid-spacing', '--wall-offset', '--glazing-transmittance',
]);

/** The first positional argument, skipping the values of value-taking flags. */
export function exportFilePath(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (EXPORT_VALUE_FLAGS.has(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) return args[i];
  }
  return undefined;
}

export async function exportCommand(args: string[], internal?: { retainedChild: true }): Promise<void> {
  const filePath = exportFilePath(args);
  const local = filePath?.startsWith('oci://') ? undefined : filePath;
  const overInput = local && outputOverInput(args, ['--out', '--retained-report'], local);
  if (overInput) fatal(`${overInput} is the input model; pass a different output path`);
  const format = getFlag(args, '--format') ?? 'csv';
  const requestedSchema = format === 'ifc' || format === 'step'
    ? await (await import('./export-rust-formats.js')).resolveExportSchemaFlag(args)
    : undefined;
  const requestedIfcSchema = requestedSchema?.normalized;
  const rhinoArgs = format === '3dm'
    ? (await import('./export-3dm.js')).validateRhinoArgs(args)
    : undefined;
  const hasRetainedFlag = args.includes('--kernel') || args.includes('--retained-engine') || args.includes('--retained-report');
  const retainedEngine = hasRetainedFlag
    ? await (await import('./export-retained.js')).exportKernel(args, format)
    : undefined;
  if (retainedEngine && !internal?.retainedChild) {
    const { exportRetainedIsolated } = await import('../retained/process.js');
    return exportRetainedIsolated(args);
  }
  const outPath = getFlag(args, '--out');
  let type = getFlag(args, '--type');
  const columnsStr = getFlag(args, '--columns');
  // Only the CSV branch reads it, so another format keeps ignoring it.
  let separator = ',';
  if (format === 'csv') {
    const { resolveCsvDelimiter } = await import('../csv-separator.js');
    try { separator = resolveCsvDelimiter(getFlag(args, '--separator')); } catch (e) { fatal((e as Error).message); }
  }
  const limit = getFlag(args, '--limit');
  const propFilter = getFlag(args, '--where');
  const storeyFilter = getFlag(args, '--storey');
  const wholeModelFormat = WHOLE_MODEL_EXPORT_FORMATS.has(format) || format === 'usdz' || format === 'radiance';
  const filterRequested = !!(type || propFilter || storeyFilter || limit);

  if (!filePath) fatal('Usage: ifc-lite export <file.ifc> --format csv|json|ifc|obj|gltf|glb|jsonld|step|ifcx|usd|usdz|radiance|3dm|hbjson|dfjson|cityjson|cityjsonseq|geoparquet [--type IfcWall] [--columns Name,Type,GlobalId] [--where PsetName.Prop=Value] [--storey Name] [--name Model] [--out file]');
  const geoParquetOut = format === 'geoparquet'
    ? (await import('./export-geoparquet.js')).geoParquetOutPath(args)
    : undefined;

  // B9/F6: Auto-prefix Ifc
  if (type) {
    type = normalizeTypeName(type);
  }

  const filterNote = filterRequested && wholeModelFormat
    ? `Note: --type/--storey/--where/--limit do not apply to ${format.toUpperCase()}; exporting the whole model.\n`
    : undefined;

  // The bytes of a sound model are all these formats need. An empty filter value
  // counts as a filter here: the parsed path below says what is wrong with it.
  let source: string | ModelInput = filePath;
  const wholeModel = wholeModelFormat || [type, propFilter, storeyFilter, limit].every((value) => value === undefined);
  if (!retainedEngine && wholeModel && exportsFromBytes(format)) {
    source = local === undefined
      ? await (await import('../model-input.js')).readModelInput(filePath)
      : { bytes: await readFile(local), label: local, name: basename(local) };
    if (await exportDirect({ args, input: source, format, outPath, rhinoArgs, geoParquetOut, note: filterNote })) return;
  }

  const { createReadContext } = await import('../type-inherited-values.js');
  const { bim, store } = await createReadContext(source);

  if (format === 'ifc' && !retainedEngine && !filterRequested) {
    if (requestedSchema === undefined || requestedSchema.family === store.schemaVersion) {
      if (!outPath) fatal('--out is required for IFC export');
      const { StepExporter } = await import('@ifc-lite/export');
      const result = new StepExporter(store).export({ schema: requestedIfcSchema ?? store.schemaVersion, preserveSource: true });
      await writeFile(outPath, result.content); writeWarnings(result.stats.warnings);
      process.stderr.write(`Written to ${outPath}\n`);
      return;
    }
  }

  // Build entity query. Whole-model formats skip all filtering so a bad or
  // zero-match filter can't abort the export.
  let q = bim.query();
  if (type && !wholeModelFormat) {
    q = q.byType(...type.split(','));
  }
  if (propFilter && !wholeModelFormat) {
    const parsed = parseWhereFilter(propFilter);
    q = q.where(parsed.psetName, parsed.propName, parsed.operator as ComparisonOp, parsed.value);
  }
  // Don't apply limit to the query yet — storey filtering must happen first
  let entities = q.toArray();

  // B4: --storey filter (applied before limit so --limit restricts storey-filtered results)
  if (storeyFilter && !wholeModelFormat) {
    const { resolveStoreyIds } = await import('./query-storey.js');
    const storeyIds = resolveStoreyIds(bim, storeyFilter);
    entities = entities.filter(e => storeyIds.has(e.ref.expressId));
  }

  const parsedLimit = wholeModelFormat ? undefined : validateLimit(limit);
  if (parsedLimit !== undefined) {
    entities = entities.slice(0, parsedLimit);
  }

  const refs = entities.map(e => e.ref);
  if (retainedEngine) {
    const { exportRetained } = await import('./export-retained.js');
    await exportRetained(args, retainedEngine, store, refs, filterRequested);
    return;
  }

  const columns = columnsStr
    ? columnsStr.split(',')
    : ['Type', 'Name', 'GlobalId', 'Description', 'ObjectType'];

  const nativeColumns = new Set(['Name', 'name', 'Type', 'type', 'GlobalId', 'globalId', 'Description', 'description', 'ObjectType', 'objectType']);
  const hasCustomColumns = columns.some(c => !nativeColumns.has(c));

  if (filterNote) process.stderr.write(filterNote);

  switch (format) {
    case 'csv': {
      if (hasCustomColumns) {
        const [{ escapeCsvCell }, { resolveColumnValue }] = await Promise.all([
          import('@ifc-lite/export'),
          import('./export.js'),
        ]);
        const rows: string[][] = [columns];
        for (const entity of entities) {
          rows.push(columns.map(col => columnValueToCsv(resolveColumnValue(entity, col, bim))));
        }
        const csv = rows.map(r => r.map(cell => escapeCsvCell(cell, { delimiter: separator })).join(separator)).join('\n');
        await writeOutput(csv, outPath);
      } else {
        const csv = bim.export.csv(refs, { columns, separator });
        await writeOutput(csv, outPath);
      }
      break;
    }
    case 'json': {
      if (hasCustomColumns) {
        const { resolveColumnValue } = await import('./export.js');
        const result: Record<string, unknown>[] = [];
        for (const entity of entities) {
          const row: Record<string, unknown> = {};
          for (const col of columns) {
            row[col] = resolveColumnValue(entity, col, bim);
          }
          result.push(row);
        }
        const content = JSON.stringify(result, null, 2);
        await writeOutput(content, outPath);
      } else {
        const json = bim.export.json(refs, columns);
        const content = JSON.stringify(json, null, 2);
        await writeOutput(content, outPath);
      }
      break;
    }
    case 'ifc': {
      if (filterRequested && refs.length === 0) {
        fatal('Filter matched 0 entities — nothing to export. Check --type/--storey/--where/--limit.');
      }
      const exportRefs = filterRequested ? refs : undefined;
      const content = bim.export.ifc(exportRefs, { ...(requestedIfcSchema ? { schema: requestedIfcSchema } : {}), onWarnings: writeWarnings }) as string;
      if (!outPath) fatal('--out is required for IFC export');
      await writeFile(outPath, content, 'utf-8');
      if (filterRequested) {
        const exportedCount = (content.match(/^#\d+=/gm) ?? []).length;
        process.stderr.write(
          `Exported ${exportedCount} of ${store.entityCount} entities (filtered) to ${outPath}\n`,
        );
      } else {
        process.stderr.write(`Written to ${outPath}\n`);
      }
      break;
    }
    case 'obj':
    case 'gltf':
    case 'glb':
    case 'jsonld':
    case 'ifcx':
    case 'usd':
    case 'step': {
      const { exportRustFormat } = await import('./export-rust-formats.js');
      await exportRustFormat(format, args, store, refs, filterRequested, wholeModelFormat);
      break;
    }
    case '3dm': {
      const isolated = filterRequested ? refs.map((r) => r.expressId) : undefined;
      if (isolated?.length === 0) fatal('Filter matched 0 entities — nothing to export. Check --type/--storey/--where/--limit.');
      if (store.source.byteLength === 0) throw new Error('Export: the parsed model kept no source bytes');
      const { export3dm } = await import('./export-3dm.js');
      await export3dm(store.source.materialize(), rhinoArgs!, isolated);
      break;
    }
    case 'cityjson':
    case 'cityjsonseq': {
      const { exportCityJson } = await import('./export-cityjson.js');
      await exportCityJson(format, args, store);
      break;
    }
    case 'geoparquet': {
      const { exportGeoParquet } = await import('./export-geoparquet.js');
      await exportGeoParquet(geoParquetOut!, store);
      break;
    }
    case 'usdz': {
      const { exportUsdzCli } = await import('./export-usdz.js');
      await exportUsdzCli(args, filePath, store);
      break;
    }
    case 'radiance': {
      const { exportRadianceCli } = await import('./export-radiance.js');
      await exportRadianceCli(args, filePath, store);
      break;
    }
    case 'hbjson': {
      const name = getFlag(args, '--name') ?? basename(filePath).replace(/\.(ifc|ifcx|ifczip)$/i, '');
      const hbjson = await bim.export.hbjson({ name });
      await writeOutput(hbjson, outPath);
      break;
    }
    case 'dfjson': {
      const name = getFlag(args, '--name') ?? basename(filePath).replace(/\.(ifc|ifcx|ifczip)$/i, '');
      const dfjson = await bim.export.dfjson({ name });
      await writeOutput(dfjson, outPath);
      break;
    }
    default:
      fatal(`Unknown format: ${format}. Supported: csv, json, ifc, obj, gltf, glb, jsonld, step, ifcx, usd, usdz, radiance, 3dm, hbjson, dfjson, cityjson, cityjsonseq, geoparquet`);
  }
}
