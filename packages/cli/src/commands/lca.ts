/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite lca <file.ifc>` — life cycle assessment against KBOB from lcadata.ch
 * (default edition 2009/1:2022 v9.0) or a `--dataset` file.
 */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalculateOptions } from '@ifc-lite/lca';
import { resolveCsvDelimiter } from '../csv-separator.js';
import { loadIfcFile } from '../loader.js';
import { fatal, routeConsoleDiagnosticsToStderr, splitInlineValues, writeOutput } from '../output.js';
import type { LcaDatasetOptions } from './lca-dataset.js';
import { exactNumber } from './number-flags.js';

const USAGE =
  'Usage: ifc-lite lca <file.ifc> [--json|--csv|--format table|json|csv] [--mass-range min|mean|max] ' +
  '[--assign MATERIAL=CODE ...] [--min-score N] [--dataset FILE | --edition E [--refresh]] [--separator CHAR] [--out F]';

type LcaFormat = 'table' | 'json' | 'csv';
type MassRange = NonNullable<CalculateOptions['massRange']>;

const FORMATS = new Set<LcaFormat>(['table', 'json', 'csv']);
const MASS_RANGES = new Set<MassRange>(['min', 'mean', 'max']);
/** Flags that take a value, also written `--flag=value` (index.ts already splits `--out=`). */
const VALUE_FLAGS = ['--format', '--mass-range', '--assign', '--min-score', '--dataset', '--edition', '--separator'];

interface ParsedLcaArgs {
  filePath: string;
  format: LcaFormat;
  massRange?: MassRange;
  minScore?: number;
  assign: Map<string, string>;
  dataset: LcaDatasetOptions;
  separator: string;
  outPath?: string;
}

function setFormat(current: LcaFormat | undefined, next: LcaFormat): LcaFormat {
  if (current !== undefined && current !== next) {
    fatal(`Conflicting output format flags (${current} vs ${next}). Use one of --json, --csv, or --format.`);
  }
  return next;
}

/** `MATERIAL=CODE`, split at the last `=`: a material name may contain one, a KBOB code never does. */
function parseAssign(value: string): [string, string] {
  const at = value.lastIndexOf('=');
  const name = value.slice(0, at).trim();
  const code = value.slice(at + 1).trim();
  if (at < 0 || name === '' || code === '') fatal(`--assign needs MATERIAL=CODE, got "${value}".\n${USAGE}`);
  return [name, code];
}

/**
 * True when `out` names the input file: the same resolved path, or the same
 * existing file by device + inode (following symlinks), so a symlink or hard
 * link to the input is refused. A missing path cannot be the input.
 */
function isInputFile(out: string, input: string): boolean {
  if (resolve(out) === resolve(input)) return true;
  try {
    // bigint: a 64-bit file id does not fit a JS number exactly.
    const x = statSync(out, { bigint: true });
    const y = statSync(input, { bigint: true });
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    // swallow-ok: a missing or unreadable path cannot be the input; loading the model or writing --out reports it
    return false;
  }
}

function readValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined) fatal(`${flag} requires a value.\n${USAGE}`);
  return value;
}

function parseLcaArgs(rawArgs: readonly string[]): ParsedLcaArgs {
  const args = splitInlineValues(rawArgs, VALUE_FLAGS);
  let explicitFormat: LcaFormat | undefined;
  let massRange: MassRange | undefined;
  let minScore: number | undefined;
  const assign = new Map<string, string>();
  const dataset: LcaDatasetOptions = { refresh: false };
  let rawSeparator: string | undefined;
  let outPath: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    const value = (): string => readValue(args, i++, arg);
    if (arg === '--json') {
      explicitFormat = setFormat(explicitFormat, 'json');
    } else if (arg === '--csv') {
      explicitFormat = setFormat(explicitFormat, 'csv');
    } else if (arg === '--format') {
      const format = value().toLowerCase() as LcaFormat;
      if (!FORMATS.has(format)) fatal(`Invalid --format "${format}". Expected: table, json, csv`);
      explicitFormat = setFormat(explicitFormat, format);
    } else if (arg === '--mass-range') {
      const range = value().toLowerCase() as MassRange;
      if (!MASS_RANGES.has(range)) fatal(`Invalid --mass-range "${range}". Expected: min, mean, max`);
      massRange = range;
    } else if (arg === '--assign') {
      const [name, code] = parseAssign(value());
      const earlier = assign.get(name);
      if (earlier !== undefined && earlier !== code) fatal(`--assign "${name}" given twice: ${earlier} and ${code}.`);
      assign.set(name, code);
    } else if (arg === '--min-score') {
      const raw = value();
      minScore = exactNumber(raw);
      if (!(minScore >= 0 && minScore <= 1)) fatal(`Invalid --min-score "${raw}". Expected a number from 0 to 1.`);
    } else if (arg === '--dataset') {
      dataset.file = value();
    } else if (arg === '--edition') {
      dataset.edition = value();
    } else if (arg === '--refresh') {
      dataset.refresh = true;
    } else if (arg === '--separator') {
      rawSeparator = value();
    } else if (arg === '--out') {
      outPath = value();
    } else if (arg.startsWith('-')) {
      fatal(`Unknown option "${arg}".\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length === 0 || positional[0].trim() === '') {
    fatal(USAGE);
  }
  if (positional.length > 1) {
    fatal(`Unexpected extra argument "${positional[1]}".\n${USAGE}`);
  }

  // An empty or repeated --out is refused by checkOutFlag in index.ts before this runs.
  const filePath = positional[0];
  if (outPath !== undefined && isInputFile(outPath, filePath)) {
    fatal(`--out ${outPath} is the input model; pass a different output path.`);
  }
  if (outPath !== undefined && dataset.file !== undefined && isInputFile(outPath, dataset.file)) {
    fatal(`--out ${outPath} is the --dataset file; pass a different output path.`);
  }

  if (dataset.file !== undefined && (dataset.refresh || dataset.edition !== undefined)) {
    fatal('--dataset reads a file; it cannot be combined with --edition or --refresh.');
  }

  let separator: string;
  try {
    separator = resolveCsvDelimiter(rawSeparator);
  } catch (err) {
    fatal((err as Error).message);
  }

  return {
    filePath,
    format: explicitFormat ?? 'table',
    massRange,
    minScore,
    assign,
    dataset,
    separator,
    outPath,
  };
}

export async function lcaCommand(args: string[]): Promise<void> {
  routeConsoleDiagnosticsToStderr();

  const { filePath, format, massRange, minScore, assign, dataset, separator, outPath } = parseLcaArgs(args);
  // Load the pipeline only after the arguments parse, so a usage error stays cheap.
  const [{ assessStoreLca }, { formatLcaCsv, formatLcaText }, { loadLcaDataset }] = await Promise.all([
    import('./lca-report.js'),
    import('./lca-format.js'),
    import('./lca-dataset.js'),
  ]);
  // A missing model is reported before any download; the dataset loads before the expensive parse.
  if (!existsSync(filePath)) fatal(`File not found: ${filePath}`);
  const kbob = await loadLcaDataset(dataset);
  const store = await loadIfcFile(filePath);
  const report = await assessStoreLca(store, kbob, { file: filePath, massRange, minScore, assign });

  const content =
    format === 'json'
      ? JSON.stringify(report, null, 2) + '\n'
      : format === 'csv'
        ? formatLcaCsv(report, separator)
        : formatLcaText(report);
  await writeOutput(content, outPath);
}
