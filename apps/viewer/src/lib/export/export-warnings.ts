/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The exporter's warnings in the language of the viewer (#14777). Loads with
 * an export: its catalogue must stay out of the startup code, so import only
 * from code that is itself loaded on use, or with `import()`.
 */

import { leftOutDetail, type ExportWarningDetail } from '@ifc-lite/export';
import { exportWarningsEn } from '@/i18n/catalogues/export-warnings.en';
import type { TranslationKey } from '@/i18n';
import { registerEnglish } from '@/i18n/registry';
import { refusal, RefusalError, type Refusal, type RefusalMessage, type ShownNumber } from '../refusal';
import type { ExportWarning } from './shown-warning';
import type { SectionWarningDetail } from './section-warnings';

registerEnglish(exportWarningsEn);

/** `warning` as a line about one model of a merge, named as the merge names it. */
export function warningOfModel(model: string, warning: ExportWarning): ExportWarning {
  if (typeof warning === 'string') return `${model}: ${warning}`;
  return { reason: `${model}: ${warning.reason}`, message: { labelKey: 'exportWarning.ofModel', params: { model, warning } } };
}

/** The units in which the exporter compares the models of a merge, by its names for them. */
const UNIT_NAMES = new Map<string, TranslationKey>([
  ['length', 'exportWarning.unit.length'],
  ['plane angle', 'exportWarning.unit.planeAngle'],
  ['area', 'exportWarning.unit.area'],
  ['volume', 'exportWarning.unit.volume'],
]);

/** A list of the exporter such as `length, plane angle`, with each unit in the language of the viewer. */
function unitList(units: string): Refusal {
  return units.split(', ').map((name): Refusal => {
    const labelKey = UNIT_NAMES.get(name);
    return { reason: name, ...(labelKey && { message: { labelKey } }) };
  }).reduce((units, next) => ({ reason: `${units.reason}, ${next.reason}`, message: { labelKey: 'exportWarning.unit.list', params: { units, next } } }));
}

/** A unit without a symbol comes as its length in metres, such as `0.304801 m`. */
function unitSymbol(unit: string): string | ShownNumber {
  const metres = /^(\d+(?:\.\d+)?) m$/.exec(unit);
  return metres ? { number: Number(metres[1]), after: ' m' } : unit;
}

/** How much too small or too large the elements are. `factor` is what their sizes are multiplied by, in the exporter's six digits. */
function wrongSize(factor: number, total: string | number): Refusal {
  const times = factor < 1 ? 1 / factor : factor, six = Number(times.toPrecision(6));
  // The two feet differ in the sixth decimal, where six digits would say 1.
  const count = six === 1 ? Number(times.toPrecision(7)) : six;
  return refusal(factor < 1 ? 'exportWarning.deletedProjectElements.small' : 'exportWarning.deletedProjectElements.large', { count, countDisplay: { number: count }, total });
}

/** The values of a warning as the viewer says them: words and numbers of the exporter in the language of the user. Other unit types are IFC names. */
function shownParams({ code, params }: ExportWarningDetail): RefusalMessage['params'] {
  if (!params) return params;
  if (code === 'mergeFederated') return { ...params, units: unitList(String(params.units)) };
  if (code !== 'deletedProjectElements' && code !== 'deletedProjectMap') return params;
  const { factor, total, ...rest } = params, number = Number(factor);
  return { ...rest, unit: unitSymbol(String(params.unit)), readIn: unitSymbol(String(params.readIn)),
    ...(code === 'deletedProjectMap' ? { factor: { number } } : { wrongSize: wrongSize(number, total) }) };
}

function fromDetail(detail: ExportWarningDetail): ExportWarning {
  const { message, code, editsLeftOut, model, also = [] } = detail;
  const reason = model === undefined ? message : message.slice(model.length + 2);
  const first: Refusal = { reason, message: { labelKey: `exportWarning.${code}`, params: shownParams(detail) } };
  const line = also.reduce<Refusal>((before, next) => ({ reason, message: { labelKey: 'exportWarning.andAlso', params: {
    line: before, next: { reason: next.message, message: { labelKey: `exportWarning.${next.code}`, params: next.params } },
  } } }), first);
  const whole: Refusal = editsLeftOut ? { reason, message: { labelKey: 'exportWarning.editsLeftOut', params: { reason: line } } } : line;
  return model === undefined ? whole : warningOfModel(model, whole);
}

/** The lines of `stats.warnings` in their order. A line without a code stays the exporter's English. */
export function exportWarnings(stats: { warnings: readonly string[]; warningDetails?: readonly SectionWarningDetail[] }): ExportWarning[] {
  // Equal lines can name different fields when names contain the words between them.
  // Keep their order. One deduplicated detail may still describe several copies.
  const details = new Map<string, { lines: SectionWarningDetail[]; index: number }>();
  for (const detail of stats.warningDetails ?? []) {
    const group = details.get(detail.message);
    if (group) group.lines.push(detail);
    else details.set(detail.message, { lines: [detail], index: 0 });
  }
  return stats.warnings.map<ExportWarning>((line) => {
    const group = details.get(line);
    if (!group) return line;
    const detail = group.lines[Math.min(group.index++, group.lines.length - 1)];
    const warning = fromDetail(detail);
    if (!detail.section || typeof warning === 'string') return warning;
    return { reason: line, message: { labelKey: 'exportWarning.sectionKept', params: { warning, ...detail.section } } };
  });
}

/** `line` says that the georeferencing edits were left out because the exporter threw `error`. */
export const editsLeftOut = (line: string, error: unknown): ExportWarning =>
  exportWarnings({ warnings: [line], warningDetails: leftOutDetail(line, error) })[0];

/** The session's georeferencing edits are not in the bytes another format is made from; `why` when the exporter refused them. */
export function sessionGeorefLeftOut(why?: Error): Refusal {
  const alone = refusal('exportWarning.sessionLeftOut');
  if (!why) return alone;
  const [detail] = leftOutDetail(why.message, why);
  const reason: Refusal = { reason: why.message, ...(detail && { message: { labelKey: `exportWarning.${detail.code}`, params: detail.params } }) };
  return refusal('exportWarning.sessionLeftOutWhy', { reason });
}

/** `error` as thrown, or the exporter's refusal of georeferencing edits as one the viewer can say in its language. */
export function exportRefusalError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const [detail] = leftOutDetail(error.message, error);
  if (!detail) return error;
  const why: Refusal = { reason: error.message, message: { labelKey: `exportWarning.${detail.code}`, params: detail.params } };
  // The line for IFC2X3 says itself that georeferencing cannot be written.
  const said = new RefusalError(detail.code === 'georefIfc2x3' ? why
    : { reason: error.message, message: { labelKey: 'exportWarning.notExported', params: { reason: why } } });
  said.name = 'Error';
  return said;
}
