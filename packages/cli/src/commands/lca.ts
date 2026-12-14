/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite lca <file.ifc>` — life cycle assessment against KBOB 2009/1:2022 v9.0.
 */

import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalculateOptions } from '@ifc-lite/lca';
import { resolveCsvDelimiter } from '../csv-separator.js';
import { loadIfcFile } from '../loader.js';
import { fatal, routeConsoleDiagnosticsToStderr, writeOutput } from '../output.js';

const USAGE =
  'Usage: ifc-lite lca <file.ifc> [--json|--csv|--format table|json|csv] [--mass-range min|mean|max] [--separator CHAR] [--out F]';

type LcaFormat = 'table' | 'json' | 'csv';
type MassRange = NonNullable<CalculateOptions['massRange']>;

const FORMATS = new Set<LcaFormat>(['table', 'json', 'csv']);
const MASS_RANGES = new Set<MassRange>(['min', 'mean', 'max']);

interface ParsedLcaArgs {
  filePath: string;
  format: LcaFormat;
  massRange?: MassRange;
  separator: string;
  outPath?: string;
}

function setFormat(current: LcaFormat | undefined, next: LcaFormat): LcaFormat {
  if (current !== undefined && current !== next) {
    fatal(`Conflicting output format flags (${current} vs ${next}). Use one of --json, --csv, or --format.`);
  }
  return next;
}

function readValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined) fatal(`${flag} requires a value.\n${USAGE}`);
  return value;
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

function parseLcaArgs(args: readonly string[]): ParsedLcaArgs {
  let explicitFormat: LcaFormat | undefined;
  let massRange: MassRange | undefined;
  let rawSeparator: string | undefined;
  let outPath: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg === '--json') {
      explicitFormat = setFormat(explicitFormat, 'json');
    } else if (arg === '--csv') {
      explicitFormat = setFormat(explicitFormat, 'csv');
    } else if (arg === '--format') {
      const value = readValue(args, i, '--format').toLowerCase() as LcaFormat;
      i++;
      if (!FORMATS.has(value)) fatal(`Invalid --format "${value}". Expected: table, json, csv`);
      explicitFormat = setFormat(explicitFormat, value);
    } else if (arg === '--mass-range') {
      const value = readValue(args, i, '--mass-range').toLowerCase() as MassRange;
      i++;
      if (!MASS_RANGES.has(value)) fatal(`Invalid --mass-range "${value}". Expected: min, mean, max`);
      massRange = value;
    } else if (arg === '--separator') {
      rawSeparator = readValue(args, i, '--separator');
      i++;
    } else if (arg === '--out') {
      outPath = readValue(args, i, '--out');
      i++;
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
    separator,
    outPath,
  };
}

export async function lcaCommand(args: string[]): Promise<void> {
  routeConsoleDiagnosticsToStderr();

  const { filePath, format, massRange, separator, outPath } = parseLcaArgs(args);
  // Load the pipeline only after the arguments parse, so a usage error stays cheap.
  const [{ assessStoreLca }, { formatLcaCsv, formatLcaText }] = await Promise.all([
    import('./lca-report.js'),
    import('./lca-format.js'),
  ]);
  const store = await loadIfcFile(filePath);
  const report = await assessStoreLca(store, { file: filePath, massRange });

  const content =
    format === 'json'
      ? JSON.stringify(report, null, 2) + '\n'
      : format === 'csv'
        ? formatLcaCsv(report, separator)
        : formatLcaText(report);
  await writeOutput(content, outPath);
}
