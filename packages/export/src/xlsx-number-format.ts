/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Number formats of `xl/styles.xml`: which section of a format applies to a
 * number, whether that section shows a date or a time, and the texts of stored
 * numbers and ISO 8601 dates.
 */

export type CellDateKind = 'none' | 'date' | 'time' | 'elapsed-time';

/** One section of a number format, tried in order. */
export interface NumberFormatSection {
  readonly dateKind: CellDateKind;
  readonly applies: (value: number) => boolean;
}

/** Quoted text, escaped, padding and fill characters, and `[...]` codes. */
const FORMAT_LITERAL = /"[^"]*(?:"|$)|\\.|[_*].|\[[^\]]*\]/g;
const FORMAT_CONDITION = /\[(<=|>=|<>|<|>|=)\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*\]/;

const COMPARE: Record<string, (value: number, limit: number) => boolean> = {
  '<': (value, limit) => value < limit,
  '<=': (value, limit) => value <= limit,
  '>': (value, limit) => value > limit,
  '>=': (value, limit) => value >= limit,
  '=': (value, limit) => value === limit,
  '<>': (value, limit) => value !== limit,
};

function parseCondition(section: string): ((value: number) => boolean) | undefined {
  const found = FORMAT_CONDITION.exec(section);
  if (!found) return undefined;
  const compare = COMPARE[found[1]!]!;
  const limit = Number(found[2]);
  return (value) => compare(value, limit);
}

/** `section` has no literal text any more, only format codes and `[...]`. */
function classifySection(section: string): CellDateKind {
  if (/general/i.test(section)) return 'none';
  const hasElapsed = /\[[hms]+\]/i.test(section);
  const stripped = section
    .replace(/\[([hms]+)\]/gi, '$1')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/s+\.0+/gi, 's');
  if (/[#?0@]/.test(stripped)) return 'none';
  if (/[yd]/i.test(stripped)) return 'date';
  if (hasElapsed) return 'elapsed-time';
  if (/[hs]/i.test(stripped)) return 'time';
  if (/m/i.test(stripped)) return 'date';
  return 'none';
}

/**
 * The sections of a format that apply to numbers (ECMA-376 §18.8.31): one for
 * all; two for "0 or more" and "negative"; three for "positive", "negative" and
 * zero. A condition such as `[<100]` replaces the rule of its section. A fourth
 * section, and a last one with `@`, is for text.
 */
export function parseNumberFormat(formatCode: string): NumberFormatSection[] {
  const codes = formatCode.replace(FORMAT_LITERAL, (full) => (full.startsWith('[') ? full.replace(/;/g, '') : ''));
  const sections = codes.split(';', 4);
  const last = sections[sections.length - 1]!;
  if (sections.length === 4 || last.replace(/\[[^\]]*\]/g, '').includes('@')) sections.pop();
  const count = sections.length;
  return sections.map((section, i) => {
    const byPosition = i === 0 && count > 1
      ? (value: number): boolean => (count === 2 ? value >= 0 : value > 0)
      : i === 1 && count === 3
        ? (value: number): boolean => value < 0
        : (): boolean => true;
    return { dateKind: classifySection(section), applies: (i < 2 && parseCondition(section)) || byPosition };
  });
}

/** Whether `text` is an ISO 8601 date, time, or date with a time, as a cell of type `d` stores it. */
export function isIsoDateText(text: string): boolean {
  const isDay = (day: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const date = new Date(`${day}T00:00:00Z`);
    // `Date` moves 30 February on to March.
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
  };
  const isTime = (time: string): boolean =>
    /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d([.,]\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)?$/.test(time);
  const at = text.indexOf('T');
  if (at < 0) return isDay(text) || isTime(text);
  return (at === 0 || isDay(text.slice(0, at))) && isTime(text.slice(at + 1));
}

/**
 * The days an ISO 8601 duration such as `PT36H0M0.000S` stands for, or
 * `undefined`. Excel writes an elapsed time this way in the Strict form of the
 * format. Years and months have no fixed length and are not taken.
 */
export function parseIsoDuration(text: string): number | undefined {
  const found = /^(-?)P(?!$)(?:(\d+)D)?(?:T(?!$)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/.exec(text);
  if (!found) return undefined;
  const [days, hours, minutes, seconds] = found.slice(2).map((part?: string) => Number(part?.replace(',', '.') ?? 0));
  const total = days! + hours! / 24 + minutes! / 1440 + seconds! / 86_400;
  return found[1] ? -total : total;
}

/** The number a decimal XML number stands for; `NaN` for other forms `Number()` takes, such as `0x10`. */
export function parseXmlNumber(text: string): number {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ? Number(text) : Number.NaN;
}

/** The index or row number `text` holds, or `NaN` when it is not made of digits only. */
export function parseXmlIndex(text: string): number {
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * Excel writes some decimals with up to 17 digits: 1.1 is stored as
 * `1.1000000000000001`. When 15 digits or fewer name the same number, that is
 * what the cell shows and what the text should be.
 */
export function numberText(stored: string, value: number): string {
  const digits = (text: string): number =>
    text.replace(/[eE].*$/, '').replace(/[^0-9]/g, '').replace(/^0+/, '').length;
  if (stored.length < 16 || !/[.eE]/.test(stored)) return stored;
  const count = digits(stored);
  if (count < 16 || count > 17) return stored;
  const shortest = String(value);
  return digits(shortest) <= 15 ? shortest : stored;
}
