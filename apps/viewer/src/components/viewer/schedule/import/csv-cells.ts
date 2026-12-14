/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { SECONDS_PER_DAY, SECONDS_PER_HOUR, SECONDS_PER_MINUTE, unitToSeconds } from './csv-predecessors.js';

/** Column aliases, lower-cased and stripped of non-alphanumerics for matching. */
const COLUMN_ALIASES: Record<string, string[]> = {
  id: ['id', 'uid', 'uniqueid', 'taskid', 'no', 'number'],
  name: ['name', 'taskname', 'task', 'activity', 'activityname', 'title'],
  outlineLevel: ['outlinelevel', 'level', 'indent', 'indentlevel'],
  wbs: ['wbs', 'wbscode', 'outlinenumber', 'code'],
  start: ['start', 'startdate', 'scheduledstart', 'plannedstart', 'earlystart'],
  finish: ['finish', 'finishdate', 'end', 'enddate', 'scheduledfinish', 'plannedfinish'],
  duration: ['duration', 'dur', 'days'],
  predecessors: ['predecessors', 'predecessor', 'depends', 'dependson'],
  percentComplete: ['complete', 'percentcomplete', 'progress', 'pctcomplete'],
  milestone: ['milestone', 'ismilestone'],
  notes: ['notes', 'note', 'comment', 'comments', 'description'],
};

function normalizeHeader(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Map header cells to canonical column keys; unmatched columns are ignored. */
export function mapColumns(header: string[]): Record<string, number> {
  const byKey: Record<string, number> = {};
  header.forEach((cell, index) => {
    const normalized = normalizeHeader(cell);
    if (!normalized) return;
    for (const [key, aliases] of Object.entries(COLUMN_ALIASES)) {
      if (byKey[key] === undefined && aliases.includes(normalized)) {
        byKey[key] = index;
        return;
      }
    }
  });
  return byKey;
}

/**
 * `5 days`, `2 wks`, `8 hrs`, `0 days`, `1 mon`, or a bare number (days).
 * `edays` (elapsed days) are treated as days — the distinction is a calendar
 * concern this importer does not model, and is noted in the guide.
 *
 * An unrecognised unit (`2 yrs`, a typo like `3 dyas`) returns `undefined`
 * rather than silently falling back to days — `parseScheduleCsv` turns that
 * into an `unparsable-duration` warning. Guessing days for an unknown unit
 * would corrupt the duration exactly the way a wrong date-order guess would
 * corrupt a date, which is the one thing this importer is built to avoid.
 */
export function parseCsvDuration(raw: string): string | undefined {
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  const match = /^(-?\d+(?:[.,]\d+)?)\s*([a-z]*)$/.exec(text);
  if (!match) return undefined;
  const value = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(value)) return undefined;
  const unitSeconds = unitToSeconds(match[2]);
  if (unitSeconds === undefined) return undefined;
  const seconds = value * unitSeconds;
  // Only a genuine explicit 0 means milestone. A negative duration is a bad
  // input (a typo, a sign that slipped in), not a milestone — folding it
  // into PT0S here used to silently turn it into a valid-looking milestone
  // downstream; report it via the same unparsable-duration path instead.
  if (seconds < 0) return undefined;
  if (seconds === 0) return 'PT0S';
  if (seconds % SECONDS_PER_DAY === 0) return `P${seconds / SECONDS_PER_DAY}D`;
  if (seconds % SECONDS_PER_HOUR === 0) return `PT${seconds / SECONDS_PER_HOUR}H`;
  if (seconds % SECONDS_PER_MINUTE === 0) return `PT${seconds / SECONDS_PER_MINUTE}M`;
  return `PT${Math.round(seconds)}S`;
}

/** Derive outline depth from a WBS/outline number like `1.2.3` (depth 3). */
export function depthFromWbs(wbs: string | undefined): number | undefined {
  if (!wbs) return undefined;
  const trimmed = wbs.trim();
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return undefined;
  return trimmed.split('.').length;
}

export function truthy(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'yes' || v === 'true' || v === 'y';
}

/**
 * Parse a percent-complete cell, tolerating a `%` suffix and a comma decimal
 * separator. `splitCsvRows` already resolves the semicolon-delimited
 * European export shape (see `detectDelimiter` in `csv.ts`), where a comma is
 * unambiguously a decimal point rather than a field separator — so
 * `"12,5"` (12.5%) is a locale variant to read, not garbage to reject. Only
 * a lone comma is treated this way; a value already using `.` is left
 * alone rather than mangled.
 */
export function parsePercentCell(raw: string): number {
  const stripped = raw.replace('%', '').trim();
  const normalized = !stripped.includes('.') && /^-?\d+,\d+$/.test(stripped)
    ? stripped.replace(',', '.')
    : stripped;
  return Number(normalized);
}
