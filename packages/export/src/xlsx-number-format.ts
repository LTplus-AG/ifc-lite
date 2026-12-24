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

const FORMAT_CONDITION = /^(<=|>=|<>|<|>|=)\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;

const COMPARE: Record<string, (value: number, limit: number) => boolean> = {
  '<': (value, limit) => value < limit,
  '<=': (value, limit) => value <= limit,
  '>': (value, limit) => value > limit,
  '>=': (value, limit) => value >= limit,
  '=': (value, limit) => value === limit,
  '<>': (value, limit) => value !== limit,
};

type Condition = (value: number) => boolean;

/** The condition in the text of a `[...]`, such as `<100`. */
function parseCondition(text: string): Condition | undefined {
  const found = FORMAT_CONDITION.exec(text);
  if (!found) return undefined;
  const compare = COMPARE[found[1]!]!;
  const limit = Number(found[2]);
  return (value) => compare(value, limit);
}

/** What one section of a format holds, without its literal text. */
interface SectionParts {
  codes: string;
  hasElapsed: boolean;
  condition: Condition | undefined;
}

/**
 * Split a format into its sections, from left to right in one pass: a workbook
 * can hold thousands of formats with 16,000 characters each. Leaves out quoted
 * text, characters after `\`, `_` or `*`, and the zeros of `ss.00`, which are
 * parts of a second and no digits of a number.
 */
function scanSections(formatCode: string): SectionParts[] {
  const start = (): SectionParts => ({ codes: '', hasElapsed: false, condition: undefined });
  let section = start();
  const sections = [section];
  let bracketsClosed = true;
  let inFraction = false;
  let lastCode = '';
  let i = 0;
  while (i < formatCode.length) {
    const char = formatCode[i]!;
    if (char === '"') {
      const end = formatCode.indexOf('"', i + 1);
      i = end < 0 ? formatCode.length : end + 1;
      continue;
    }
    if ((char === '\\' || char === '_' || char === '*') && i + 1 < formatCode.length) {
      i += 2;
      continue;
    }
    if (char === '[' && bracketsClosed) {
      const end = formatCode.indexOf(']', i + 1);
      if (end >= 0) {
        const text = formatCode.slice(i + 1, end);
        if (/^[hms]+$/i.test(text)) {
          section.hasElapsed = true;
          section.codes += text;
          lastCode = text.slice(-1);
          inFraction = false;
        } else {
          section.condition ??= parseCondition(text);
        }
        i = end + 1;
        continue;
      }
      bracketsClosed = false;
    }
    i++;
    if (char === ';') {
      section = start();
      sections.push(section);
      inFraction = false;
      lastCode = '';
      // The fourth section is for text, and there is no fifth.
      if (sections.length === 4) break;
      continue;
    }
    if (char === '0' && inFraction) continue;
    inFraction = char === '.' && (lastCode === 's' || lastCode === 'S');
    section.codes += char;
    lastCode = char;
  }
  return sections;
}

function classifySection({ codes, hasElapsed }: SectionParts): CellDateKind {
  if (/general/i.test(codes)) return 'none';
  if (/[#?0@]/.test(codes)) return 'none';
  if (/[yd]/i.test(codes)) return 'date';
  if (hasElapsed) return 'elapsed-time';
  if (/[hs]/i.test(codes)) return 'time';
  if (/m/i.test(codes)) return 'date';
  return 'none';
}

/**
 * The sections of a format that apply to numbers (ECMA-376 §18.8.31): one for
 * all; two for "0 or more" and "negative"; three for "positive", "negative" and
 * zero. A condition such as `[<100]` replaces the rule of its section. A fourth
 * section, and a last one with `@`, is for text.
 */
export function parseNumberFormat(formatCode: string): NumberFormatSection[] {
  const sections = scanSections(formatCode);
  if (sections.length === 4 || sections[sections.length - 1]!.codes.includes('@')) sections.pop();
  const count = sections.length;
  return sections.map((section, i) => {
    const byPosition = i === 0 && count > 1
      ? (value: number): boolean => (count === 2 ? value >= 0 : value > 0)
      : i === 1 && count === 3
        ? (value: number): boolean => value < 0
        : (): boolean => true;
    return { dateKind: classifySection(section), applies: (i < 2 && section.condition) || byPosition };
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
