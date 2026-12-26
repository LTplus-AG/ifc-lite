/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure primitive input checks for `bim.georef` writes. Kept separate from
 * `validate.ts` (which validates STEP-expressible map units via `@ifc-lite/export`)
 * so `site-write.ts` and the viewer's georef diagnosis stay off schema tables.
 */

import { GeoreferencingError } from './types.js';

export function requireNumber(value: unknown, path: string, opts: { positive?: boolean } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new GeoreferencingError('INVALID_INPUT', `${path} must be a finite number, got ${JSON.stringify(value)}.`, [path]);
  }
  if (opts.positive && !(value > 0)) {
    throw new GeoreferencingError('INVALID_INPUT', `${path} must be greater than 0, got ${value}.`, [path]);
  }
  return value;
}

export function requireText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new GeoreferencingError('INVALID_INPUT', `${path} must be a non-empty string, got ${JSON.stringify(value)}.`, [path]);
  }
  return value;
}

/**
 * Refuse a key `fields` does not list, so a typo or a guessed name
 * (`Rotation`, `scale`, `Zone`) is never silently dropped. `path` prefixes
 * the key in the message and in `missing`; '' for the top level.
 */
export function rejectUnknownKeys(obj: object | undefined, fields: readonly string[], path: string): void {
  // `Object.keys(42)` is empty, so a number, text or list would pass for "nothing to refuse" and be dropped silently.
  if (obj !== undefined && obj !== null && (typeof obj !== 'object' || Array.isArray(obj))) {
    throw new GeoreferencingError('INVALID_INPUT', `${path || 'the input'} must be an object, got ${JSON.stringify(obj)}.`, [path]);
  }
  for (const key of Object.keys(obj ?? {})) {
    if (!fields.includes(key)) {
      const at = path ? `${path}.${key}` : key;
      const what = path ? 'an attribute bim.georef writes' : 'a bim.georef input';
      throw new GeoreferencingError('INVALID_INPUT', `${at} is not ${what} (known: ${fields.join(', ')}).`, [at]);
    }
  }
}

/** Throw MISSING_INPUT for every listed path whose value is undefined. */
export function requirePresent(entries: Array<[string, unknown]>, what: string): void {
  const missing = entries.filter(([, v]) => v === undefined).map(([k]) => k);
  if (missing.length > 0) {
    throw new GeoreferencingError('MISSING_INPUT', `${what} needs ${missing.join(', ')}.`, missing);
  }
}
