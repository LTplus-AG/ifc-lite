/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `ifc-lite param batch`: the rows of a data package as evaluated products in IFCX files. */

import { existsSync, lstatSync, mkdtempSync, opendirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { runBatch, type BatchReport, type BatchRequest } from '../param-batch/batch.js';
import { loadKernel } from '../param-batch/kernel.js';
import { loadEvaluator } from '../param/evaluator.js';
import { forTerminal } from '../param/finding.js';
import { InputError, readJson } from '../param/json-input.js';
import { guardOutputs, isSameFile } from '../same-file.js';
import { parseOptions } from './param-options.js';

export const BATCH_HELP = `
  ifc-lite param batch <definition.json> --package F [--rows ID,...] [--out F.ifcx] [options]

  Writes the rows of a data package as products in an IFCX file: for each row a type and one
  placed object with its geometry, side by side. The definition and the package are in the file.
  A row that does not evaluate is refused, never written in part. A package with a fault, such as a
  value outside its range, is refused whole, also when --rows names only other rows.

  Rows that do not fit into one file go on in F.part2.ifcx, F.part3.ifcx and so on. Each file is
  complete, and the parts of one run stand beside each other when they are loaded together. The
  files of two runs overlap.

    --package F             Data package of the definition
    --rows ID[,ID...]       Write only these rows
    --out F.ifcx            The file. Without it nothing is written
    --report F              Write the report as JSON to F
    --json                  Print the report as JSON

  Definitions of ifcx-param 1.0 only, without nested products, slots, supplied meshes, lookup
  packages, a context or inputs that each occurrence sets.

  Exit codes of the param commands: 0 every row accepted, 1 a row was refused, 2 nothing could be read
`;

const FLAGS = ['--package', '--rows', '--out', '--report'] as const;
const LISTED = 20;

/** `valves.ifcx`, then `valves.part2.ifcx` and so on. */
const partPath = (out: string, part: number): string => (part === 1 ? out : `${out.slice(0, -'.ifcx'.length)}.part${part}${out.slice(-'.ifcx'.length)}`);

// Earlier runs can leave gaps. Compare only the report with those parts, since
// a retained part may also be an input and this run need not write to it.
function guardRetainedParts(out: string, report: string): void {
  if (!existsSync(report)) return;
  // Resolve symlinks before join can collapse a following "..".
  const parent = realpathSync.native(dirname(out));
  const dir = opendirSync(parent);
  try {
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      const suffix = /\.part([1-9][0-9]*)\.ifcx$/i.exec(entry.name);
      if (!suffix || suffix[1] === '1') continue;
      const name = `${basename(out).slice(0, -5)}.part${suffix[1]}${out.slice(-5)}`;
      if (entry.name.normalize().toLowerCase() !== name.normalize().toLowerCase()) continue;
      const part = join(parent, name);
      if (existsSync(part) && isSameFile(part, report)) {
        throw new InputError(`--out part ${part} and --report must have different output paths.`);
      }
    }
  } finally {
    dir.closeSync();
  }
}

function summary({ counts, definition, rows, notes }: BatchReport, written: readonly string[]): string {
  const refused = rows.filter((r) => r.problems.length > 0);
  const warned = rows.filter((r) => r.notes.length > 0);
  const evaluated = rows.length - counts.refused;
  return [
    `${evaluated} of ${rows.length} rows of ${definition.id}@${definition.version} evaluated`,
    ...refused.slice(0, LISTED).map((r) => `  ${r.row} refused: ${r.problems.map((p) => p.message).join('; ')}`),
    ...(refused.length > LISTED ? [`  and ${refused.length - LISTED} more, all in the report`] : []),
    ...warned.slice(0, LISTED).map((r) => `  ${r.row} warning: ${r.notes.map((n) => n.message).join('; ')}`),
    ...(warned.length > LISTED ? [`  and ${warned.length - LISTED} more with warnings, all in the report`] : []),
    ...notes,
    written.length > 0 ? `Written: ${written.join(', ')}` : 'Nothing was written. Give --out FILE to write the products',
  ].join('\n') + '\n';
}

// Track both the inode replaced by rename and the installed file. A later part may
// be a hard link to the old destination even though that link now has a different name.
function outputWriter(written: string[]) {
  const originals = new Map<string, string>();
  return (path: string, value: string): string => {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new InputError(`${path} is not a regular file`);
    if (stat?.ino) {
      const key = `${stat.dev}:${stat.ino}`;
      const prior = originals.get(key);
      if (prior) throw new InputError(`${path} and ${prior} name the same output file`);
      // After replacement, the next alias may be the only remaining link.
      if (stat.nlink > 1n) originals.set(key, path);
    }
    const dir = mkdtempSync(join(realpathSync.native(dirname(path)), '.ifcx-batch-'));
    try {
      const temp = join(dir, 'part');
      writeFileSync(temp, value, { flag: 'wx', mode: stat ? Number(stat.mode & 0o777n) : 0o666 });
      const installed = lstatSync(temp, { bigint: true });
      renameSync(temp, path);
      if (installed.ino) originals.set(`${installed.dev}:${installed.ino}`, path);
      written.push(path);
      return path;
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
}

/** `limits` lets a test fill a file with few rows. */
export async function batchCommand(args: readonly string[], limits: Pick<BatchRequest, 'maxPoints'> = {}): Promise<number> {
  const options = parseOptions(args, FLAGS, ['--rows'], 'definition');
  const packagePath = options.needed('--package');
  const [out, reportPath] = [options.value('--out'), options.value('--report')];
  if (out !== undefined && !out.toLowerCase().endsWith('.ifcx')) throw new InputError('--out names an .ifcx file');
  const guard = (path: string | undefined) => guardOutputs([options.file, packagePath], { '--out': path, '--report': reportPath }, (message) => { throw new InputError(message); });
  guard(out);
  const request = {
    definition: readJson(options.file).value,
    package: readJson(packagePath).value,
    rows: options.list('--rows').length > 0 ? options.list('--rows') : undefined,
    names: { definition: options.file, package: packagePath },
    timestamp: new Date().toISOString(),
    ...limits,
  };
  const [evaluator, bake] = await Promise.all([loadEvaluator(), loadKernel()]);
  const written: string[] = [];
  const write = outputWriter(written);
  let report: BatchReport;
  try {
    if (out !== undefined && reportPath !== undefined) guardRetainedParts(out, reportPath);
    report = runBatch(request, evaluator, bake, (file, part) => {
      if (out === undefined) return undefined;
      const path = partPath(out, part);
      guard(path);
      return write(path, `${JSON.stringify(file)}\n`);
    });
    if (out !== undefined) {
      const next = partPath(out, Math.max(report.parts.length, 1) + 1);
      if (existsSync(next)) report.notes.push(`${next} is of an earlier run and was not changed`);
      if (report.parts.length === 0 && existsSync(out)) report.notes.push(`${out} is of an earlier run and was not changed`);
    }
    if (reportPath !== undefined) write(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    const completed = written.length ? `\nWritten before that: ${written.join(', ')}` : '';
    if (error instanceof InputError || (error instanceof Error && 'code' in error)) {
      throw new InputError(error.message + completed);
    }
    throw error;
  }
  process.stdout.write(forTerminal(options.json ? `${JSON.stringify(report, null, 2)}\n` : summary(report, written)));
  return report.counts.refused === 0 ? 0 : 1;
}
