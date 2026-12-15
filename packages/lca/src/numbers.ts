/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Numbers in authored and KBOB names: values, lengths in mm, and the keys that compare them. */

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

function nameNumber([, raw, unit, percent]: RegExpExecArray): NameNumber {
  const n = Number(raw.replace(',', '.'));
  const value = canonical(n);
  return unit ? { value, mm: canonical(n * MM_PER[unit]) } : { value: percent ? `${value}%` : value };
}

/**
 * Numbers in a name. Spacing does not matter (`EPS200` and `EPS 200` give
 * `200`); `m2`, `cm3`, `co2` and the like are units, not numbers, and an area or
 * volume unit (`cm²`, `m³`) is no length.
 */
export function numbers(text: string): NameNumber[] {
  return scanAffirmed(affirmed(text)).found.map(nameNumber);
}

const THICKNESS_LABEL = /(?:^|[^a-z])(?:(?:thickness|dicke|staerke|epaisseur|ep\.?)\s*[:=]?|d\s*=)\s*$/u;
const TRAILING_THICKNESS_LABEL = /^\s+(?:thick|dick|epais|epaisse)(?![a-z0-9])/u;
const OTHER_DIMENSION_LABEL = /(?:^|[^a-z])(?:width|length|height|breite|laenge|hoehe|largeur|longueur|hauteur)\s*[:=]?\s*$/u;

/** An explicit thickness, or a lone measurement that could be the thickness. An unlabelled dimension chain provides no such evidence. */
export function slabThicknesses(parts: readonly string[]): string[] {
  // Negations are scoped to their clauses, but a colon can also attach a dimension label to its value.
  const { read, found } = scanAffirmed(parts.map(affirmed).join(':'));
  const thicknesses = found.filter((m, i) => {
    if (!m[2]) return false;
    const previous = found[i - 1];
    const start = previous ? previous.index + previous[0].length : 0;
    const end = m.index + m[0].length;
    return THICKNESS_LABEL.test(read.slice(start, m.index)) ||
      TRAILING_THICKNESS_LABEL.test(read.slice(end, found[i + 1]?.index));
  });
  if (thicknesses.length === 0 && found.length === 1 && found[0][2] &&
    !OTHER_DIMENSION_LABEL.test(read.slice(0, found[0].index))) {
    thicknesses.push(found[0]);
  }
  return thicknesses.flatMap((m) => {
    const { mm } = nameNumber(m);
    return mm === undefined ? [] : [mm];
  });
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
