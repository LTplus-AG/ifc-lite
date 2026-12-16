/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Numbers in authored and KBOB names: values, lengths in mm, and the keys that compare them. */

import { TYPE_MARK } from './clean.js';
import { UNITS } from './normalize.js';
import { affirmed } from './words.js';

/** Length units and their size in mm. */
const MM_PER: Record<string, number> = { mm: 1, cm: 10, dm: 100, m: 1000 };

export interface NameNumber {
  /** Canonical decimal: `12,5` and `12.50` give `12.5`. A percentage keeps its sign (`30 %` gives `30%`), so it never pairs with a bare number. */
  value: string;
  /** The same length in mm when a length unit follows (`25cm` gives `250`). */
  mm?: string;
}

const NUMBER = new RegExp(String.raw`(\d+(?:[.,]\d+)?)(?:\s*(?:(${UNITS})(?![a-z0-9²³])|(%)))?`, 'g');
/** Area and volume units, and CO2: their digit is no number. */
const NOT_LENGTH = new RegExp(String.raw`(?<![a-z])(?:(?:${UNITS})[23]|co2)(?![0-9])`, 'g');
const canonical = (n: number): string => String(Number(n.toFixed(6)));

/** Number matches and their source text, with the area and volume units removed. */
function scanAffirmed(text: string): { read: string; found: RegExpExecArray[] } {
  const read = text.replace(NOT_LENGTH, ' ');
  return { read, found: [...read.matchAll(NUMBER)] };
}

function nameNumber([, raw, unit, percent]: RegExpExecArray, sharedUnit?: string): NameNumber {
  const n = Number(raw.replace(',', '.'));
  const value = canonical(n);
  const lengthUnit = unit ?? sharedUnit;
  return lengthUnit ? { value, mm: canonical(n * MM_PER[lengthUnit]) } : { value: percent ? `${value}%` : value };
}

/**
 * Numbers in a name. Spacing does not matter (`EPS200` and `EPS 200` give
 * `200`); `m2`, `cm3`, `co2` and the like are units, not numbers, and an area or
 * volume unit (`cm²`, `m³`) is no length.
 */
export function numbers(text: string): NameNumber[] {
  return scanAffirmed(affirmed(text)).found.map((match) => nameNumber(match));
}

const THICKNESS_NOUN = 'thickness|dicke|staerke|epaisseur';
const THICKNESS_LABEL = new RegExp(String.raw`(?:^|[^a-z])(?:(?:${THICKNESS_NOUN}|ep\.?)\s*[:=]?|d\s*=)\s*$`, 'u');
const COMPARISON = '[<>]=?|[≤≥]';
const COMPARISON_SUFFIX = new RegExp(String.raw`(${COMPARISON})\s*$`, 'u');
const CONTINUED_BOUND = new RegExp(String.raw`^\s*,\s*(${COMPARISON})\s*$`, 'u');
const THICKNESS_BOUND = new RegExp(String.raw`(?:^|[^a-z])(?:${THICKNESS_NOUN}|ep\.?|d)\s*:?\s*(${COMPARISON})\s*$`, 'u');
const TRAILING_THICKNESS_LABEL = new RegExp(String.raw`^\s+(?:${THICKNESS_NOUN}|thick|dick|epais|epaisse|d['’]\s*epaisseur)(?![a-z0-9])`, 'u');
const OTHER_DIMENSION = 'width|length|height|breite|laenge|hoehe|largeur|longueur|hauteur';
const OTHER_DIMENSION_LABEL = new RegExp(String.raw`(?:^|[^a-z])(?:${OTHER_DIMENSION})\s*[:=]?\s*(?:${COMPARISON})?\s*$`, 'u');
const TRAILING_OTHER_DIMENSION = new RegExp(String.raw`^\s+(?:de\s+)?(?:${OTHER_DIMENSION}|wide|breit|long|high)(?![a-z0-9])`, 'u');
const TOLERANCE = new RegExp(String.raw`(\d+(?:[.,]\d+)?)\s*(?:(${UNITS})\s*)?±\s*\d+(?:[.,]\d+)?(?:\s*(${UNITS})(?![a-z0-9²³]))?`, 'gu');
/** Smoke and droplet grades in a fire class, such as `B-s1, d0`, are independent of slab dimensions. */
const FIRE_CLASS = /(?<![\p{L}\p{N}])(?:a2|[b-d])\s*-\s*s[1-3](?:\s*(?:[,/-]\s*)?d[0-2])?(?![\p{L}\p{N}])/gu;
const MEASUREMENT_CONTINUES = String.raw`[.,]\d|\s*(?:[x×]\s*\d|±|(?:${UNITS})(?![\p{L}\p{N}]))`;
/** A bare type identifier, leaving a measurement or dimension chain after `type` intact. */
const TYPE_NUMBER = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:typ|type)\s+\d+(?![\p{L}\p{N}]|${MEASUREMENT_CONTINUES})`, 'gu');
const MARK_MEASUREMENT = new RegExp(`^(?:${MEASUREMENT_CONTINUES})`, 'iu');
const LENGTH = String.raw`\d+(?:[.,]\d+)?\s*(?:${UNITS})(?![\p{L}\d])`;
/** After a number, `St` is Stück before a clause end, word or unit-bearing dimension. A steel grade such as `St 37` is neither. */
export const STUECK_SUFFIX = String.raw`st\.?(?![\p{L}\d])(?=\s*(?:$|[;:,)]|\p{L}{2}|${LENGTH}|\d+(?:[.,]\d+)?\s*[x×]\s*${LENGTH}))`;
/** Whole piece counts. Leave a number in a dimension chain or a steel grade for the normal scanner. */
const PIECE_COUNT = new RegExp(String.raw`(?<![\p{L}\p{N}.,+-]|\d\s*[x×]\s*)\d+(?:\s+(?:stueck|stk)\.?(?![\p{L}\d])|\s*${STUECK_SUFFIX})`, 'gu');
const QUANTITY_NUMBER = String.raw`(?<![\p{L}\p{N}.,])\d+(?:[.,]\d+)?\s*`;
const UNIT_END = String.raw`(?![\p{L}\p{N}])`;
const CONDUCTIVITY_UNIT = String.raw`w\s*\/\s*\(?\s*m\s*[·.*]?\s*k(?!\p{L})\s*\)?`;
/** A thermal conductivity unit in a material qualifier, e.g. `W/(m·K)`. */
export const CONDUCTIVITY = new RegExp(String.raw`(?<!\p{L})${CONDUCTIVITY_UNIT}`, 'giu');
/** Percentages and other non-length quantities do not supply thickness dimensions. */
const OTHER_QUANTITY = new RegExp(String.raw`${QUANTITY_NUMBER}(?:%|${CONDUCTIVITY_UNIT}|(?:(?:kg|kn|g|t|l)(?:\s*/\s*(?:${UNITS})[23²³]?)?|[gkm]?pa|(?:${UNITS})[23²³])${UNIT_END})`, 'gu');
/** The numeric SI unit `Pa` before folding, where `PA` may be a material code. */
export const PASCAL_UNIT = new RegExp(`(${QUANTITY_NUMBER})Pa${UNIT_END}`, 'gu');
/** A chain whose only unit follows its final dimension, such as `x 600 x 600 mm`. */
const SHARED_CHAIN_TAIL = new RegExp(String.raw`^(?:\s*[x×]\s*\d+(?:[.,]\d+)?)+\s*(${UNITS})(?![a-z0-9²³]|\s*[x×]\s*\d)`, 'u');
const sharedChainUnit = (read: string, match: RegExpExecArray): string | undefined =>
  !match[2] && !match[3] ? SHARED_CHAIN_TAIL.exec(read.slice(match.index + match[0].length))?.[1] : undefined;
const CHAIN_SEPARATOR = /^\s*[x×]\s*$/u;
const BARE_DIMENSION = new RegExp(String.raw`^(\s*(?:${COMPARISON})?\s*)\d+(?:[.,]\d+)?\s*$`, 'u');

interface ThicknessBound {
  operator: string;
  mm: number;
  labelled: boolean;
}

const ATTACHED_NUMBER_PREFIX = /(?:[\p{L}\p{N}.,]|[+–−-]\s*)$/u;

function hasTrailingOtherDimension(gap: string, next: RegExpExecArray | undefined): boolean {
  const trailing = TRAILING_OTHER_DIMENSION.exec(gap);
  if (!trailing) return false;
  // In `≤14 mm Breite 600`, Breite belongs to the next dimension even without its unit.
  const nextPrefix = next && OTHER_DIMENSION_LABEL.exec(gap);
  return !nextPrefix || nextPrefix.index >= trailing[0].length;
}

function slabRange(read: string, found: readonly RegExpExecArray[], i: number): ThicknessBound[] | undefined {
  const first = found[i], last = found[i + 1];
  const unit = last?.[2];
  if (first[3] || !unit) return undefined;

  const previous = found[i - 1], next = found[i + 2];
  const before = read.slice(previous ? previous.index + previous[0].length : 0, first.index);
  const between = read.slice(first.index + first[0].length, last.index);
  const after = read.slice(last.index + last[0].length, next?.index);
  // Only a labelled interval can be recognized among other measurements.
  const prefix = THICKNESS_LABEL.test(before);
  if (found.length !== 2 && !prefix) return undefined;
  if (!/^\s*[-–−]\s*$/u.test(between) || ATTACHED_NUMBER_PREFIX.test(before) ||
    COMPARISON_SUFFIX.test(before) || OTHER_DIMENSION_LABEL.test(before) ||
    hasTrailingOtherDimension(after, next) || (next && CHAIN_SEPARATOR.test(after))) return undefined;

  const labelled = prefix || TRAILING_THICKNESS_LABEL.test(after);
  return [
    { operator: '>=', mm: Number(nameNumber(first, unit).mm), labelled },
    { operator: '<=', mm: Number(nameNumber(last).mm), labelled },
  ];
}

function loneSlabLength(read: string, found: readonly RegExpExecArray[]): RegExpExecArray | undefined {
  const [first, second] = found;
  if (found.length === 1) return first[2] ? first : undefined;
  if (found.length !== 2 || first[3] || second[3]) return undefined;

  // One detached bare value can accompany the length. A dimension or grade separator still ties the numbers together.
  const gap = read.slice(first.index + first[0].length, second.index);
  if (!/^(?:\s+|\s*[,;:]\s*)$/u.test(gap)) return undefined;
  if (first[2]) return second[2] ? undefined : first;
  const prefix = read.slice(0, first.index);
  return second[2] && !ATTACHED_NUMBER_PREFIX.test(prefix) && !COMPARISON_SUFFIX.test(prefix) ? second : undefined;
}

function readSlabThicknesses(parts: readonly string[]): { explicit: string[]; inferred: string[]; bounds: ThicknessBound[]; unitless: boolean } {
  // Negations are scoped to their clauses, but a colon can also attach a dimension label to its value.
  const text = parts.map((part) => {
    // Type marks are case-sensitive, but a following measurement unit is not.
    const withoutMarks = part.replace(TYPE_MARK, (mark: string, offset: number) =>
      MARK_MEASUREMENT.test(part.slice(offset + mark.length)) ? mark : ' ');
    return affirmed(withoutMarks);
  }).join(':').replace(FIRE_CLASS, ' ').replace(TYPE_NUMBER, ' ').replace(PIECE_COUNT, ' ');
  // Leave a clause separator so a label or chain cannot span an unrelated quantity.
  const dimensions = text.replace(OTHER_QUANTITY, ';');
  // Compare the nominal dimension whether the unit appears before or after the tolerance.
  const { read, found } = scanAffirmed(dimensions.replace(TOLERANCE, (measurement, nominal: string, nominalUnit?: string, toleranceUnit?: string) => {
    const unit = nominalUnit ?? toleranceUnit;
    return unit ? `${nominal} ${unit}` : measurement;
  }));
  const bounds: ThicknessBound[] = [];
  const explicit: string[] = [];
  let lastBound: RegExpExecArray | undefined;
  let unitless = false;
  for (let i = 0; i < found.length; i++) {
    const range = slabRange(read, found, i);
    if (range) {
      bounds.push(...range);
      i++;
      continue;
    }
    const m = found[i];
    const end = m.index + m[0].length;
    const previous = found[i - 1];
    const start = previous ? previous.index + previous[0].length : 0;
    const before = read.slice(start, m.index);
    const prefix = THICKNESS_LABEL.test(before);
    let bound = THICKNESS_BOUND.exec(before)?.[1];
    const next = found[i + 1];
    const gap = read.slice(end, next?.index);
    // An immediately following comma and comparator can continue the same thickness interval.
    if (!bound && previous && previous === lastBound && !(next && CHAIN_SEPARATOR.test(gap)) &&
      !hasTrailingOtherDimension(gap, next)) {
      bound = CONTINUED_BOUND.exec(before)?.[1];
    }
    if (!prefix && !bound) {
      const trailing = TRAILING_THICKNESS_LABEL.exec(gap);
      if (!trailing) continue;
      // A prefix owns the next measurement, including an interval or a chain with a shared unit.
      const nextPrefix = next && (THICKNESS_BOUND.exec(gap) ??
        (next[2] || sharedChainUnit(read, next) || slabRange(read, found, i + 1) ? THICKNESS_LABEL.exec(gap) : null));
      if (nextPrefix && nextPrefix.index < trailing[0].length) continue;
      bound = COMPARISON_SUFFIX.exec(before)?.[1];
      if (bound && OTHER_DIMENSION_LABEL.test(before)) continue;
    }
    const sharedUnit = prefix || bound ? sharedChainUnit(read, m) : undefined;
    const { mm } = nameNumber(m, sharedUnit);
    if (bound) {
      lastBound = m;
      if (mm === undefined) unitless = true;
      else bounds.push({ operator: bound, mm: Number(mm), labelled: true });
      continue;
    }
    if (mm !== undefined) {
      explicit.push(mm);
      continue;
    }
    // A chain without a usable shared unit remains ambiguous. A standalone labelled value needs a unit.
    const inChain = (previous && CHAIN_SEPARATOR.test(before)) || (next && CHAIN_SEPARATOR.test(gap));
    if (!m[3] && !inChain) unitless = true;
  }
  const only = bounds.length === 0 ? loneSlabLength(read, found) : undefined;
  const inferred: string[] = [];
  if (only) {
    const { mm } = nameNumber(only);
    const before = read.slice(0, only.index);
    const after = read.slice(only.index + only[0].length);
    if (mm !== undefined && !OTHER_DIMENSION_LABEL.test(before) && !TRAILING_OTHER_DIMENSION.test(after)) {
      const operator = COMPARISON_SUFFIX.exec(before)?.[1];
      if (!operator) inferred.push(mm);
      else bounds.push({ operator, mm: Number(mm), labelled: false });
    }
  }
  return { explicit, inferred, bounds, unitless };
}

export function matchesSlabThickness(parts: readonly string[], metadata: readonly boolean[], labels: readonly string[]): boolean {
  // Drop metadata clauses. The scanner joins the remaining clauses with a single colon.
  const relevant: string[] = [];
  for (const [i, part] of parts.entries()) {
    if (!metadata[i]) {
      relevant.push(part);
      continue;
    }
    // A bare colon clause is normally an ID, but `thickness:30` or `thickness:≥30` is an incomplete dimension.
    const bare = BARE_DIMENSION.exec(part);
    if (!bare) continue;
    const label = `${affirmed(relevant.at(-1) ?? '')}:${bare[1]}`;
    if (THICKNESS_LABEL.test(label) || THICKNESS_BOUND.test(label)) relevant.push(part);
  }
  const { explicit, inferred, bounds, unitless } = readSlabThicknesses(relevant);
  if (unitless) return false;
  const requested = explicit.length ? explicit : inferred;
  if (requested.length === 0 && bounds.length === 0) return true;

  const reference = slabThicknesses(...labels.map((label) => label.split(':')));
  // Every comparable reference must satisfy the exact measurements and bounds.
  return reference.values.length > 0 && reference.values.every((mm) =>
    requested.every((value) => value === mm) && bounds.every((bound) => withinThicknessBound(Number(mm), bound)) &&
    reference.bounds.every((bound) => withinThicknessBound(Number(mm), bound)));
}

function withinThicknessBound(mm: number, bound: ThicknessBound): boolean {
  switch (bound.operator) {
    case '<': return mm < bound.mm;
    case '<=':
    case '≤': return mm <= bound.mm;
    case '>': return mm > bound.mm;
    case '>=':
    case '≥': return mm >= bound.mm;
    default: return false;
  }
}

/** Prefer labelled measurements, and keep the bounds that can describe those same thicknesses. */
function slabThicknesses(...names: (readonly string[])[]): { values: string[]; bounds: ThicknessBound[] } {
  const measurements = names.map(readSlabThicknesses);
  const explicit = measurements.flatMap((m) => m.explicit);
  return {
    values: explicit.length ? explicit : measurements.flatMap((m) => m.inferred),
    bounds: measurements.flatMap((m) => m.bounds).filter((bound) => !explicit.length || bound.labelled),
  };
}

/** A grade opens on a concrete class (`C30`, `LC 25`, `C-30`, SIA `B 35/25`); `EPS200`, `18mm 60` and `2x60` open none. */
const GRADE_START = /(?:^|[^a-z0-9])(?:l?c|b)[\s-]{0,2}$/;
/** A class glued or dashed to one number (`C30`, `C-30`, `LC25`); SIA `B` always takes two, and `°C 50`, `20° C50` or `Typ C 200` are no class. */
const ONE_NUMBER_CLASS = /(?:^|[^a-z0-9°\s]|(?<!°)\s)l?c-?$/;
/** The characters GRADE_START can span: one before the class, `lc`, and the gap. */
const GRADE_START_SPAN = 5;
/** What may join the two numbers of a grade: a slash with an optional `E` class kept in the key (`C25/E30`), or a bare dash. */
const GRADE_JOIN = /^(?:\s*\/\s*(?:e\s*)?|[-–—])$/;

/**
 * Keys for the numbers of a name, compared whole: a grade's two numbers are
 * one key (`30/37`; `25/e30` for `C25/E30`), so `C30/37` shares nothing with
 * `C25/30`, and `EPS 200/2`, `60/120` and `C30/XC4` stay apart. A class with
 * one number keeps the slash (`30/` for `C30`), so it reads as a grade. Every other
 * number, a percentage included, is a key of its own. Lengths count only
 * with `lengths` (for entries, so `900 mm` answers a bare `900`).
 */
export function valueGroups(text: string, lengths = false): string[] {
  const { read, found } = scanAffirmed(affirmed(text));
  const keys = new Set<string>();
  let current: string[] = [];
  let single = false; // whether `current` opened on a class that stands with one number
  const close = () => current.length > 0 && keys.add(single && current.length === 1 ? `${current[0]}/` : current.join('/'));
  let grade = false;
  let end = 0;
  for (const match of found) {
    const [, , unit, percent] = match;
    const { value } = nameNumber(match);
    const bare = !unit && !percent;
    const gap = read.slice(end, match.index);
    const dash = /^[-–—]$/.test(gap);
    if (bare && grade && current.length === 1 && GRADE_JOIN.test(gap)) {
      current.push(gap.includes('e') ? `e${value}` : value);
      grade = dash; // once joined: whether a third dashed number makes a run of dimensions
    } else {
      if (grade && current.length === 2 && dash && !percent) {
        for (const v of current) keys.add(v); // `140-100-70` and `140-100-70mm` are no grade
        current = [];
      }
      close();
      current = bare ? [value] : [];
      const before = read.slice(Math.max(0, match.index - GRADE_START_SPAN), match.index);
      grade = GRADE_START.test(before);
      single = ONE_NUMBER_CLASS.test(before);
      if (percent || (unit && lengths)) keys.add(value);
    }
    end = match.index + match[0].length;
  }
  close();
  return [...keys];
}

/** What a {@link valueGroups} key measures: a grade (`25/30`, `30/`), a percentage (`25%`) or a bare value (`200`). */
export const kindOf = (key: string): 'grade' | 'percent' | 'bare' => (key.includes('/') ? 'grade' : key.endsWith('%') ? 'percent' : 'bare');

/** Two keys of one kind name the same value; a one-number class agrees with a full grade it opens (`30/` with `30/37`). */
export const sameValue = (a: string, b: string): boolean => a === b || (a.endsWith('/') && b.startsWith(a)) || (b.endsWith('/') && a.startsWith(b));
