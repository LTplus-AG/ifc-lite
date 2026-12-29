/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The last word on a row: the evaluator loads the package and evaluates each row with the definition. */

import type { Document, Entry, FlexValues, Report } from 'ifcx-param';
import type { Evaluator } from './evaluator.js';
import { checkDisplayUnits } from './expression-types.js';
import { plain, type Finding } from './finding.js';
import { InputError, isObject, own, type JsonObject } from './json-input.js';

/** Enough to say what is wrong with a row, and a bound on what one row can add to the report. */
export const MAX_BYTES = 65_536;

export const describe = ({ diagnostic, message }: Entry): string => `${plain(message)}${diagnostic.code === undefined ? '' : ` (${diagnostic.code})`}`;

export function all(report: Report): Entry[] {
  return [...report.diagnostics, ...report.unsupported, ...(report.pending ?? [])];
}

/** Loads a definition, with the packages its type nodes pin. What does not load is not the rows' fault. */
export function loadDefinition(evaluator: Evaluator, text: string, packages: readonly string[], name: string): Document {
  const result = evaluator.load(text, packages, { maxBytes: MAX_BYTES });
  if (result.ok) {
    const { document } = result;
    try {
      const { inputs, properties, tables } = JSON.parse(document.canonical) as JsonObject;
      const columns = Object.entries(isObject(tables) ? tables : {}).flatMap(([id, table]) =>
        Object.entries(isObject(table) && isObject(table.columns) ? table.columns : {}).map(([column, value]) => [`${id}.${column}`, value]));
      checkDisplayUnits({ input: inputs, property: properties, 'table column': Object.fromEntries(columns) }, document.canonical, packages, evaluator, name);
    } catch (error) {
      document.free();
      throw error;
    }
    return document;
  }
  throw new InputError(`${name} does not load:\n  ${all(result).slice(0, 20).map((e) => `${plain(e.diagnostic.path ?? '')} ${describe(e)}`.trim()).join('\n  ')}`);
}

/** Runs the flex cases of a definition. Returns the numbers of those that fail, and of those that decide nothing here. */
export function runCases(document: Document): { failed: number[]; undecided: number[] } {
  const failed: number[] = [];
  const undecided: number[] = [];
  for (let i = 0; i < document.caseCount; i++) {
    const pass = document.runCase(i, { maxBytes: MAX_BYTES })?.pass;
    if (pass === false) failed.push(i + 1);
    else if (pass === undefined) undecided.push(i + 1);
  }
  return { failed, undecided };
}

/** What a definition says of a check. */
export interface Check { warns: boolean; message?: string }

/** The checks of a definition, by id. Of a message in several languages, the English one or else the first. */
export function readChecks(document: Document): ReadonlyMap<string, Check> {
  return new Map(Object.entries(document.describe().checks).map(([id, { severity, message }]) => {
    const text = isObject(message) ? own(message, 'en') ?? Object.values(message)[0] : message;
    return [id, { warns: severity === 'warning', ...(typeof text === 'string' && { message: plain(text) }) }];
  }));
}

/** Every check that did not pass, those that only warn apart. The evaluator's own diagnostics name just the
 * first that refuses the row. They name one that warns only when it cannot be computed, which refuses the row too. */
export function failedChecks(result: Pick<FlexValues, 'checks' | 'diagnostics'>, checks: ReadonlyMap<string, Check>): { problems: Finding[]; notes: Finding[] } {
  const out = { problems: [] as Finding[], notes: [] as Finding[] };
  const named = new Set(result.diagnostics.map((entry) => entry.diagnostic.check));
  for (const [id, outcome] of Object.entries(result.checks)) {
    if (outcome === 'pass') continue;
    const check = checks.get(id);
    const path = `#/checks/${id}`;
    if (check?.warns && named.has(path)) out.problems.push({ code: 'check', path, message: `the check ${id} only warns, but it cannot be computed` });
    else (check?.warns ? out.notes : out.problems).push({ code: 'check', path, message: `the check ${id} fails${check?.message === undefined ? '' : `: ${check.message}`}` });
  }
  return out;
}

/** Checks the whole package, then writes the type node of each row. Returns the findings by row id. */
export function checkPackage(document: Document, text: string, pin: { package: string; digest: string }, rows: Iterable<string>): Map<string, Finding[]> {
  const byRow = new Map<string, Finding[]>();
  const add = (row: string, entry: Entry) => {
    const finding = { code: 'package', path: entry.diagnostic.path, message: describe(entry) };
    byRow.set(row, [...(byRow.get(row) ?? []), finding]);
  };
  const checked = document.checkPackage(text);
  if (!checked.ok) {
    for (const entry of all(checked)) {
      const row = /^#\/rows\/([^/]+)/.exec(entry.diagnostic.path ?? '')?.[1];
      if (row === undefined) throw new InputError(`the package is refused as a whole: ${plain(entry.diagnostic.path ?? '')} ${describe(entry)}`);
      add(row, entry);
    }
    if (byRow.size === 0) throw new InputError('the package is refused, and the evaluator does not say why');
    return byRow;
  }
  if (!checked.catalog) throw new InputError('the package is not read as a catalogue');
  for (const row of rows) {
    const node = document.typeNode(row, {}, { catalog: pin, maxBytes: MAX_BYTES });
    if (!node.ok) for (const entry of all(node)) add(row, entry);
  }
  return byRow;
}
