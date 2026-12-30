/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite param import-etim`: products of an ETIM xChange file as a data package for a
 * parametric definition (LTplus-AG/ifcx-param#94).
 *
 * Exit codes: 0 every row was accepted, 1 at least one was refused, 2 input or output error.
 */

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { loadEvaluator } from '../param/evaluator.js';
import { DOC_ID, NAMESPACE } from '../param-etim/definition.js';
import { forTerminal, shown } from '../param/finding.js';
import { firstOf } from '../param-etim/findings.js';
import { PART, readPartNames } from '../param-etim/packages.js';
import { ANSWERS_FORMAT, importEtim, mergeAnswers, NOT_TESTED, readAnswers, readRowIds, type Answer, type ImportReport, type ImportRequest } from '../param-etim/import.js';
import { InputError, readJson } from '../param/json-input.js';
import { MAX_CATALOGUE_BYTES, MAX_CATALOGUE_DEPTH } from '../param-etim/xchange.js';
import { guardOutputs, isSameFile } from '../same-file.js';
import { BATCH_HELP, batchCommand } from './param-batch.js';
import { withOutputWriter } from './param-output.js';
import { parseOptions, type Options } from './param-options.js';

export const PARAM_HELP = `
  ifc-lite param import-etim <catalogue.json> --definition F --profile F --package-version V
                             --licence L --output-grant G [options]

  Turns the products of an ETIM xChange V2.0 file into the rows of a data package for a
  parametric definition (ifcx-param), and says in a report what it refused, changed or left out.
  A row with any fault is refused, never written in part.

  ${NOT_TESTED}

    --definition F          Reference definition, or the maker's own definition
    --profile F             Importer profile of the ETIM class, beside the reference definition
    --package-version V     Version of the data package, such as 2026.1.0
    --licence L             Licence of the data package (SPDX). It has no default: only the maker can give it
    --output-grant G        Grant for the evaluated output, such as ifcx-param-output-1.0. It has no default

  A reference definition needs a copy for the maker. Give these four together; without them the
  definition is used as it is and must be the maker's own:
    --id ID                 Id of the copy, such as example.com/heating/vessel
    --uri URL               Where the copy will be published (https)
    --namespace NS          Namespace of the maker's property keys, such as com.example
    --definition-licence L  Licence of the copy

    --maker NAME            Maker to import, as the file writes it, when the file has several
    --accept ID[,ID...]     Accept a reading that ETIM does not settle; the report asks for each by its id
    --answers F             Remember accepted readings in F for each maker and class, and use those in it
    --row-ids F             JSON object of product number to row id. A product of another package may be
                            given as "<package id>#<row>", to name it as a successor
    --split-by NAME         Write one package for each value of an input of the definition or of an ETIM feature:
                            EF000040 of the product class, EF000040@0 of port 0 of the modelling class.
                            The id of a part is <package id>/<value>. Choose what a product never changes
    --part VALUE=NAME[,...] Name the part of a value, such as EV000460=stainless-steel. A value with capitals or a
                            point needs a name. Values with one name go into one package. A name may not be another
                            value of the file, unless that one is named too (11=11). The report lists the
                            names used: give the same ones for the next release
    --previous F[,F...]     Packages of the last release. A row that was in another part is refused. If a row has to
                            move, keep it in the earlier package as discontinued, with the successor
                            "<package id>#<row>", and name that package here. The import does not write that row;
                            the report lists it with all rows and packages that are not there any more
    --out DIR               Write the definition copy, the packages and import-report.json there.
                            Without it nothing is written but the file of --answers
    --json                  Print the report as JSON

`;

const VALUE_FLAGS = [
  '--definition', '--profile', '--package-version', '--licence', '--output-grant', '--id', '--uri', '--namespace',
  '--definition-licence', '--maker', '--accept', '--answers', '--row-ids', '--split-by', '--part', '--previous', '--out',
] as const;
type ImportOptions = Options<(typeof VALUE_FLAGS)[number]>;

const VERSION = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$/;

function form(flag: string, value: string, pattern: RegExp, example: string): string {
  if (!pattern.test(value)) throw new InputError(`${flag} ${shown(value)} has another form than ${example}`);
  return value;
}

/** The four options of a copy, all or none. */
function copyOptions(options: ImportOptions): ImportRequest['copy'] {
  const flags = ['--id', '--uri', '--namespace', '--definition-licence'] as const;
  if (flags.every((flag) => options.value(flag) === undefined)) return undefined;
  const [id, uri, namespace, licence] = flags.map((flag) => options.needed(flag)) as [string, string, string, string];
  return {
    id: form('--id', id, DOC_ID, 'example.com/heating/vessel'),
    uri: form('--uri', uri, /^https:\/\/[^\s]+$/, 'https://example.com/vessel.json'),
    namespace: form('--namespace', namespace, NAMESPACE, 'com.example'),
    licence,
  };
}

/** Protect earlier packages even when the filesystem preserves a different spelling. */
function earlierPackages(dir: string, stem: string, planned: ReadonlySet<string>, savedAnswers?: string): string[] {
  const whole = `${stem}.json`;
  const wholePath = join(dir, whole);
  const retained: string[] = [];
  if (!planned.has(whole) && wholePath !== savedAnswers && existsSync(wholePath)) retained.push(wholePath);

  const prefix = `${stem}.`;
  for (const entry of readdirSync(dir)) {
    const name = entry.toLowerCase();
    if (!name.startsWith(prefix) || !name.endsWith('.json') || planned.has(name)) continue;
    if (!PART.test(name.slice(prefix.length, -'.json'.length))) continue;
    const path = join(dir, entry);
    if (entry !== name && !isSameFile(path, join(dir, name))) continue;
    // Exclude only the directory entry read as answers. Another hard link is still protected.
    if (path !== savedAnswers) retained.push(path);
  }
  return retained.sort();
}

function importCommand(options: ImportOptions): Promise<number> {
  const paths = { definition: options.needed('--definition'), profile: options.needed('--profile') };
  const versions = { version: form('--package-version', options.needed('--package-version'), VERSION, '2026.1.0'), licence: options.needed('--licence'), outputGrant: options.needed('--output-grant') };
  const copy = copyOptions(options);
  const answersPath = options.value('--answers');
  const rowIdsPath = options.value('--row-ids');
  const previousPaths = options.list('--previous');
  const out = options.value('--out');
  const catalogue = readJson(options.file, MAX_CATALOGUE_BYTES, MAX_CATALOGUE_DEPTH);
  const hadAnswers = answersPath !== undefined && existsSync(answersPath);
  const answers: Answer[] = hadAnswers ? readAnswers(readJson(answersPath).value, answersPath) : [];
  const request: ImportRequest = {
    catalogue: catalogue.value,
    profile: readJson(paths.profile).value,
    definition: readJson(paths.definition).value,
    names: { catalogue: options.file, ...paths },
    maker: options.value('--maker'),
    copy, package: versions, accept: options.list('--accept'), answers,
    splitBy: options.value('--split-by'), partNames: readPartNames(options.list('--part')), previous: previousPaths.map((name) => ({ name, value: readJson(name).value })),
    rowIds: rowIdsPath === undefined ? new Map() : readRowIds(readJson(rowIdsPath).value, rowIdsPath),
  };
  return loadEvaluator().then((evaluator) => {
    const result = importEtim(request, evaluator);
    const source = { file: basename(options.file), sha256: createHash('sha256').update(catalogue.bytes).digest('hex') };
    const written: string[] = [];
    const report = withOutputWriter(written, (write) => {
      const plan: [flag: string, path: string, text: string][] = [];
      const preview = { ...result.report, source };
      let retainedPackages: string[] = [];
      if (out !== undefined) {
        mkdirSync(out, { recursive: true });
        // Resolve symlinks before join can collapse a following "..".
        const dir = realpathSync.native(out);
        // A package in the family valve-catalog with part dn100 becomes valve-catalog.dn100.json.
        const stem = result.family.split('/').at(-1)!;
        const fileOf = (id: string) => `${stem}${id.slice(result.family.length).replace('/', '.')}.json`;
        const packages = new Set(result.files?.packages.map(({ id }) => fileOf(id)));
        // Following an answers symlink here would exempt its target from the output guards.
        const saved = hadAnswers && lstatSync(answersPath).isFile() ? realpathSync.native(answersPath) : undefined;
        retainedPackages = earlierPackages(dir, stem, packages, saved);
        if (retainedPackages.length > 0) preview.notes.push(`${firstOf(retainedPackages)}: of an earlier import and not changed by this one`);
        if (result.files) {
          const name = result.report.definition.id.split('/').at(-1)!;
          if (result.files.definition !== null) plan.push(['the definition', join(dir, `${name}.json`), result.files.definition]);
          for (const { id, text } of result.files.packages) plan.push([`the package ${id}`, join(dir, fileOf(id)), text]);
        }
        plan.push(['the report', join(dir, 'import-report.json'), `${JSON.stringify(preview, null, 2)}\n`]);
      } else {
        // The package metadata describes the preview. No row reached disk.
        preview.counts = { ...preview.counts, written: 0 };
        preview.rows = preview.rows.map((row) => ({ ...row, written: false }));
      }
      // Creating the directory can make a path such as out/../answers.json
      // resolve to an existing file whose saved readings we never loaded.
      if (answersPath !== undefined && !hadAnswers && existsSync(answersPath)) {
        throw new InputError(`--answers ${answersPath} appeared after reading inputs. Retry to load it before writing.`);
      }
      // Reserve --answers even when there are no new answers. Only its own update
      // may replace it, never the report, definition or package.
      const outputs = Object.fromEntries(plan.map(([what, path]) => [what, path]));
      guardOutputs([options.file, paths.definition, paths.profile, rowIdsPath, ...previousPaths, ...retainedPackages], { ...outputs, '--answers': answersPath },
        (message) => { throw new InputError(message); });
      if (answersPath !== undefined && result.answers.length > 0) {
        plan.push(['--answers', answersPath, `${JSON.stringify({ format: ANSWERS_FORMAT, answers: mergeAnswers(answers, result.answers) }, null, 2)}\n`]);
      }
      for (const [, path, text] of plan) write(path, text);
      return preview;
    });
    process.stdout.write(forTerminal(options.json ? `${JSON.stringify(report, null, 2)}\n` : summary(report, written)));
    return result.report.counts.refused === 0 ? 0 : 1;
  });
}

const LISTED = 20;

function summary(report: ImportReport, written: readonly string[]): string {
  const { counts } = report;
  const lines = [
    report.notice, '',
    `${report.rows.length - counts.refused} of ${report.rows.length} products of ${shown(report.manufacturer)} accepted for ${report.definition.id}@${report.definition.version}`,
  ];
  if (report.packages.length > 1) lines.push(...report.packages.map((p) => `  ${p.id}: ${p.rows} rows`));
  if (counts.otherMakers > 0) lines.push(`${counts.otherMakers} products of other makers left out`);
  if (counts.otherClasses > 0) lines.push(`${counts.otherClasses} products of other classes left out`);
  for (const q of report.questions) lines.push('', `Question for ${q.rows} products: ${q.reading}`, `  ${q.note}`, `  If this holds for them, import again with ${q.answer}`);
  // A question is asked once above, and its rows would only repeat it.
  const refused = report.rows.flatMap((r) => {
    const problems = r.problems.filter((p) => p.code !== 'reading');
    return r.written || problems.length === 0 ? [] : [`  ${shown(r.article)}: ${problems.map((p) => p.message).join('; ')}`];
  });
  if (refused.length > 0) lines.push('', 'Refused:', ...refused.slice(0, LISTED), ...(refused.length > LISTED ? [`  and ${refused.length - LISTED} more, all in the report`] : []));
  if (counts.notes > 0) lines.push('', `${counts.notes} values were left out, changed or read in a way to check. See the report`);
  lines.push(...report.notes, ...report.definition.notes);
  lines.push('', written.length > 0 ? `Written: ${written.join(', ')}` : 'Nothing was written. Give --out DIR to write the files');
  return `${lines.join('\n')}\n`;
}

export async function paramCommand(args: string[]): Promise<void> {
  const [action, ...rest] = args;
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(PARAM_HELP + BATCH_HELP);
    return;
  }
  try {
    if (action === 'import-etim') process.exitCode = await importCommand(parseOptions(rest, VALUE_FLAGS, ['--accept', '--part', '--previous'], 'xChange file'));
    else if (action === 'batch') process.exitCode = await batchCommand(rest);
    else throw new InputError(`${action === undefined ? 'name an action' : `unknown action ${action}`}: import-etim or batch`);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    process.stderr.write(forTerminal(`Error [param]: ${error.message}\n`));
    process.exitCode = 2;
  }
}
