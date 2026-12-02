/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact reading of numeric CLI text (`create`, `generate-spaces`, `analyze --where`).
 *
 * `parseFloat('3,5')` is 3, `parseFloat('12abc')` is 12 and `Number('')` is 0:
 * each is a finite value the IFC writer would happily save. A flag is a number
 * only when the WHOLE trimmed text is decimal notation, and anything else is
 * refused so the user sees the typo instead of a wall of the wrong size.
 */

import { isWhollyNumeric } from '@ifc-lite/encoding';
import { fatal, getFlag } from '../output.js';

/** The number the whole trimmed text spells, or NaN when it is not a finite decimal. */
export function exactNumber(raw: string): number {
  const text = raw.trim();
  const value = isWhollyNumeric(text) ? Number(text) : Number.NaN;
  return Number.isFinite(value) ? value : Number.NaN;
}

export function parseNumberText(flag: string, raw: string): number {
  const value = exactNumber(raw);
  if (Number.isNaN(value)) {
    throw new Error(`${flag} must be a decimal number (use "." as the decimal separator), got ${JSON.stringify(raw)}`);
  }
  return value;
}

export function parseIntegerText(flag: string, raw: string): number {
  const text = raw.trim();
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${flag} must be a whole number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/**
 * The text of a numeric flag: `undefined` when the flag is absent, but an error when it is the
 * last argument and has no value (`getFlag` reports both as `undefined`, so a trailing
 * `--elevation` used to fall back to its default instead of being refused).
 */
export function numericFlag(args: string[], flag: string): string | undefined {
  const text = getFlag(args, flag);
  if (text === undefined && args.includes(flag)) throw new Error(`${flag} needs a value`);
  return text;
}

/** `x,y,z` with every component a number; an empty component is refused, not read as 0. */
export function parseNumberListText(flag: string, raw: string): number[] {
  return raw.split(',').map((part) => parseNumberText(flag, part));
}

/** The `--color` flag of `args`: undefined when absent; an explicitly empty value is refused, not skipped. */
export function parseColorArg(args: string[]): [number, number, number] | undefined {
  const raw = numericFlag(args, '--color');
  return raw === undefined ? undefined : parseColorFlag(raw);
}

/** `--color r,g,b`: every component a number; an empty or non-numeric one is refused, not read as 0 or NaN. */
export function parseColorFlag(raw: string): [number, number, number] {
  const parts = parseNumberListText('--color', raw);
  if (parts.length !== 3) throw new Error(`--color needs three numbers r,g,b, got ${JSON.stringify(raw)}`);
  return parts as [number, number, number];
}

/** Run a flag parser; a refused value ends the command with its message. */
export function orFatal<T>(parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    return fatal(err instanceof Error ? err.message : String(err));
  }
}
