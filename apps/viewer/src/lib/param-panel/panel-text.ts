/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the parameter panel writes about its inputs, in the language of the viewer. */

import type { UseTranslationResult } from '@/i18n/useTranslation';
import { localised, record, resolved, sameValue, type PanelDefinition, type PanelInput, type StoredValue, type Values } from './definition.js';
import { fromSi } from './quantity.js';
import type { TableRow, InputTable } from './rows.js';
import type { PanelState } from './session.js';
import type { ValueProblem } from './values-check.js';

export type PanelText = Pick<UseTranslationResult, 't' | 'locale'> & { materialName(path: string): string | undefined };

export const labelOf = (input: PanelInput, { locale }: PanelText) => localised(input.label, locale) ?? input.id;

const withUnit = (text: string, unit: string | undefined) => (unit === undefined ? text : unit === 'deg' ? `${text}°` : `${text} ${unit}`);

export function valueText(input: PanelInput, value: StoredValue | undefined, text: PanelText): string {
  if (value === undefined) return text.t('paramPanel.notSet');
  const option = input.options?.find((candidate) => sameValue(candidate.value, value));
  if (option) return withUnit(typeof option.label === 'string' ? option.label : localised(option.label, text.locale) ?? '', input.unit);
  if (typeof value === 'boolean') return text.t(value ? 'paramPanel.yes' : 'paramPanel.no');
  if (typeof value === 'number') return withUnit(fromSi(value, input.unit ?? '1'), input.unit);
  if (typeof value === 'string') return value;
  const { ref, definition, uri } = record(value) ?? {};
  if (typeof ref === 'string') return text.materialName(ref) ?? ref;
  return [definition, uri].find((part): part is string => typeof part === 'string') ?? JSON.stringify(value);
}

export function limitsText({ min, max, step, unit }: PanelInput, { t }: PanelText): string | undefined {
  const of = (value: string | undefined) => (value === undefined ? '' : withUnit(value, unit));
  const params = { min: of(min), max: of(max), step: of(step) };
  if (min !== undefined && max !== undefined) return t(step === undefined ? 'paramPanel.limits.range' : 'paramPanel.limits.rangeStep', params);
  if (min !== undefined) return t(step === undefined ? 'paramPanel.limits.min' : 'paramPanel.limits.minStep', params);
  if (max !== undefined) return t(step === undefined ? 'paramPanel.limits.max' : 'paramPanel.limits.maxStep', params);
  return step === undefined ? undefined : t('paramPanel.limits.step', params);
}

function problemText({ code, message }: ValueProblem, { t }: PanelText): string {
  if (code === 'range') return t('paramPanel.error.range');
  if (code === 'step') return t('paramPanel.error.step');
  if (code === 'enumMember' || code === 'allowed') return t('paramPanel.error.choice');
  if (code === 'rowNoMatch') return t('paramPanel.rows.none');
  return message;
}

/** The sizes of a catalog row: `Width 600 mm, Depth 450 mm`. */
export function sizesText(table: InputTable, row: TableRow, text: PanelText): string {
  return table.inputs.filter((input) => row.values[input.id] !== undefined)
    .map((input) => `${labelOf(input, text)} ${valueText(input, row.values[input.id], text)}`).join(', ');
}

export const rowName = (row: TableRow) => row.article ?? row.id;

export interface PanelNote { key: string; severity: 'error' | 'warning'; text: string }
export interface PanelNotes {
  /** At the input that shows them. */
  byInput: ReadonlyMap<string, readonly PanelNote[]>;
  /** For each further input a check reads, the input its message stands at. */
  linked: ReadonlyMap<string, ReadonlySet<string>>;
  /** Inputs affected by errors, including checks whose message is shown elsewhere. */
  invalid: ReadonlySet<string>;
  /** Those no visible input can show. */
  rest: readonly PanelNote[];
}

/** Each message once: at the input it names, or at the first visible one its check reads. */
export function notesOf(definition: PanelDefinition, { report, unreadable, misses }: PanelState, text: PanelText): PanelNotes {
  const visible = definition.inputs.filter(({ id }) => !report?.hidden.includes(id));
  const byInput = new Map<string, PanelNote[]>();
  const linked = new Map<string, Set<string>>();
  const invalid = new Set<string>();
  const rest: PanelNote[] = [];
  const add = (input: string | undefined, note: PanelNote) => {
    if (input !== undefined && note.severity === 'error') invalid.add(input);
    if (input === undefined || !visible.some(({ id }) => id === input)) rest.push(note);
    else byInput.set(input, [...byInput.get(input) ?? [], note]);
  };
  for (const input of visible) {
    if (unreadable.has(input.id)) {
      const message = text.t(input.kind === 'integer' ? 'paramPanel.error.integer' : 'paramPanel.error.number');
      add(input.id, { key: `unreadable:${input.id}`, severity: 'error', text: message });
    }
  }
  // The evaluator can report the same problem more than once. Distinguish
  // repeats within that diagnostic, independently of the translated text.
  const occurrences = new Map<string, number>();
  for (const problem of report?.problems ?? []) {
    // The table says it.
    if (problem.code === 'rowNoMatch' && misses.size) continue;
    if (problem.input !== undefined && unreadable.has(problem.input)) continue;
    const identity = JSON.stringify([problem.input, problem.code, problem.message]);
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    const blocked = problem.code === 'draftUnset' && definition.inputs.find(input => input.id === problem.input);
    add(problem.input, {
      key: `problem:${identity}:${occurrence}`, severity: 'error',
      text: blocked ? text.t('paramPanel.error.draftUnset', { id: labelOf(blocked, text) }) : problemText(problem, text),
    });
  }
  for (const id of new Set(report?.failedChecks)) {
    const check = definition.checks.find((candidate) => candidate.id === id);
    const message = localised(check?.message, text.locale) ?? text.t('paramPanel.check', { id });
    const severity = check?.severity ?? 'error';
    const [first, ...others] = visible.filter((input) => check?.reads.has(input.id)).map((input) => input.id);
    add(first, { key: `check:${id}`, severity, text: severity === 'warning' ? text.t('paramPanel.warning', { message }) : message });
    for (const other of others) {
      if (severity === 'error') invalid.add(other);
      linked.set(other, new Set([...linked.get(other) ?? [], first]));
    }
  }
  return { byInput, linked, invalid, rest };
}

/** The text an input field starts with: the stated value, or the default it stands for. */
export function fieldText(input: PanelInput, values: Values): string {
  const value = resolved(input, values);
  if (typeof value === 'number') return fromSi(value, input.unit ?? '1');
  return typeof value === 'string' ? value : '';
}
