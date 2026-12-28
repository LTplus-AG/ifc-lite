/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function supportedLocale(locale: string): string {
  try {
    Intl.getCanonicalLocales(locale);
    return locale;
  } catch (error) {
    if (error instanceof RangeError) return 'en';
    throw error;
  }
}

/** Far more than the app's locale and option combinations, so nothing live is evicted. */
const NUMBER_FORMATTER_LIMIT = 64;
const numberFormatters = new Map<string, Intl.NumberFormat>();

/**
 * The formatter for a locale and its options. Constructing one costs far more
 * than formatting with it, and a panel formats thousands of values. A
 * formatter depends on nothing but this key, so entries never go stale; one
 * that fails to construct is not stored and fails again on the next call.
 * Own enumerable options are read once, for the key and the formatter alike, so
 * pass a plain object.
 */
function numberFormatter(locale: string, options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  // Built per formatted number, so by hand: serialising the options costs more than the formatting.
  // Each text carries its length, so no locale, option name or option value can read as another key.
  let key = `${locale.length}:${locale}`;
  const read = Object.entries(options);
  for (const [name, value] of read) {
    const text = String(value);
    key += `|${name.length}:${name}:${typeof value}:${text.length}:${text}`;
  }
  const cached = numberFormatters.get(key);
  if (cached) return cached;
  const formatter = new Intl.NumberFormat(supportedLocale(locale), Object.fromEntries(read));
  if (numberFormatters.size >= NUMBER_FORMATTER_LIMIT) {
    const oldest = numberFormatters.keys().next();
    if (!oldest.done) numberFormatters.delete(oldest.value);
  }
  numberFormatters.set(key, formatter);
  return formatter;
}

export function formatLocaleNumber(locale: string, value: number, options?: Intl.NumberFormatOptions): string {
  return numberFormatter(locale, options).format(value);
}

export function localeCount(locale: string, count: number): { count: number; countDisplay: string } {
  return { count, countDisplay: formatLocaleNumber(locale, count) };
}

/** Parse a number written with the active locale's digits and separators. */
export function parseLocaleNumber(locale: string, input: string): number | null {
  const canonicalLocale = supportedLocale(locale);
  const formatter = new Intl.NumberFormat(canonicalLocale, { useGrouping: true });
  const parts = formatter.formatToParts(-1234567890.5);
  const group = parts.find((part) => part.type === 'group')?.value;
  const decimal = parts.find((part) => part.type === 'decimal')?.value ?? '.';
  const minus = parts.find((part) => part.type === 'minusSign')?.value ?? '-';
  const digitFormatter = new Intl.NumberFormat(canonicalLocale, { useGrouping: false });
  const digits = new Map(
    Array.from({ length: 10 }, (_, digit) => [digitFormatter.format(digit), String(digit)]),
  );
  let normalized = input.trim().replace(/[\u200e\u200f\u061c]/g, '');
  for (const [localized, ascii] of digits) normalized = normalized.replaceAll(localized, ascii);
  normalized = normalized.replaceAll(minus, '-');
  if (group && normalized.includes(group)) {
    // Grouping applies only to the integer. The last group can be wider than
    // the repeating groups to its left (e.g. 12,34,567 in India).
    const [integer] = normalized.split(decimal, 1)[0].split(/[eE]/, 1);
    if (normalized.slice(integer.length).includes(group)) return null;
    const widths = parts.filter((part) => part.type === 'integer').map((part) => Array.from(part.value).length);
    const last = widths[widths.length - 1];
    const repeating = widths[widths.length - 2];
    const groups = integer.replace(/^[+-]/, '').split(group);
    for (const [i, chunk] of groups.entries()) {
      if (!/^\d+$/.test(chunk)) return null;
      const width = i === groups.length - 1 ? last : repeating;
      if (i === 0 ? chunk.length > width : chunk.length !== width) return null;
    }
    normalized = normalized.replaceAll(group, '');
  }
  normalized = normalized.replaceAll(decimal, '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

export function formatLocaleList(locale: string, values: readonly string[]): string {
  return new Intl.ListFormat(supportedLocale(locale), { style: 'long', type: 'conjunction' }).format(values);
}

/**
 * A list of values that are one quantity's components (`0, 0, -1`), with no
 * conjunction. Where the locale's decimal separator is a comma, items are
 * separated by `; ` so `1,5; 0` is never read as three numbers.
 */
export function formatLocaleValueList(locale: string, values: readonly string[]): string {
  const decimal = new Intl.NumberFormat(supportedLocale(locale)).formatToParts(1.5).find((part) => part.type === 'decimal')?.value;
  return values.join(decimal === ',' ? '; ' : ', ');
}

export function formatLocaleDate(
  locale: string,
  value: number | Date,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(supportedLocale(locale), options).format(value);
}
