/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cell readers of the KBOB converter, apart so tests import them without exceljs or a workbook. */

const BASIS = { kg: 'kg/m3', m3: 'kg/m3', m2: 'kg/m2', m: 'kg/m' };
const UNIT = { kg: 'kg', m3: 'm3', m2: 'm2', m: 'm', Stk: 'pcs', 'Stk.': 'pcs' };
/** The second basis a group heading may list next to kg/m3. */
const SECOND_BASIS = { 'kg/m2': 'kg/m2', 'kg/lm': 'kg/m' };

export function text(v) {
  // Formula, rich-text and hyperlink cells keep their text in different fields.
  if (v?.result?.error !== undefined) throw new Error(`formula cell evaluates to ${v.result.error}`);
  if (v && typeof v === 'object' && !(v instanceof Date)) v = v.result ?? v.richText?.map((t) => t.text).join('') ?? v.text ?? '';
  return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim();
}

/**
 * A name cell's text without trailing superscript runs, which are footnote
 * marks (`1`, `7,5`). An exponent right after a unit stays (`kg/m²`).
 */
export function nameText(v) {
  const runs = v?.richText;
  if (!runs) return text(v);
  const footnote = (i) => runs[i].font?.vertAlign === 'superscript' && !(i > 0 && /(?:^|[\s/\d])m$/.test(runs[i - 1].text));
  let end = runs.length;
  while (end > 0 && (footnote(end - 1) || runs[end - 1].text.trim() === '')) end--;
  return text({ richText: runs.slice(0, end) });
}

/** The declared unit of a unit cell, or undefined for one KBOB does not use (`constructor` too). */
export function unitOf(v) {
  const unit = text(v);
  return Object.hasOwn(UNIT, unit) ? UNIT[unit] : undefined;
}

/** The second basis a group heading lists after kg/m3 (`kg/m3; kg/lm`), if any. */
export function secondBasis(v) {
  const parts = text(v).split(';').map((s) => s.trim());
  if (parts.length === 1) return undefined;
  if (parts.length > 2 || parts[0] !== 'kg/m3' || !Object.hasOwn(SECOND_BASIS, parts[1])) throw new Error(`group basis '${text(v)}' is not kg/m3 plus one of ${Object.keys(SECOND_BASIS).join(', ')}`);
  return SECOND_BASIS[parts[1]];
}

/** `1'400` is 1400; an empty cell or `-` is NaN. */
export function num(v) {
  const s = text(v).replace(/'/g, '');
  return s === '' || s === '-' ? Number.NaN : Number(s);
}

/**
 * In 9.0's mixed groups no mass per area or length exceeds 12.6 and no
 * density is below 272. A value up to `above` is the second basis, from
 * `below` on a density, and anything between fails: neither is safe.
 */
const AMBIGUOUS = { above: 20, below: 200 };

/** The basis of one mass value; a mixed group's kg row up to AMBIGUOUS.above uses the second. */
function basisOf(v, unit, second) {
  if (!second || unit !== 'kg') return BASIS[unit];
  if (v > AMBIGUOUS.above && v < AMBIGUOUS.below) throw new Error(`mass ${v} in a mixed-unit group could be kg/m3 or ${second}`);
  return v <= AMBIGUOUS.above ? second : BASIS[unit];
}

export function massPer(raw, unit, second) {
  const range = text(raw).replace(/'/g, '').match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
  if (range) {
    const [min, max] = [Number(range[1]), Number(range[2])];
    if (!(min > 0 && max >= min)) return undefined;
    const basis = basisOf(min, unit, second);
    if (basisOf(max, unit, second) !== basis) throw new Error(`range ${min} - ${max} in a mixed-unit group spans two bases`);
    return basis ? { unit: basis, min, max } : undefined;
  }
  const value = num(raw);
  const basis = basisOf(value, unit, second);
  return basis && value > 0 ? { unit: basis, value } : undefined;
}
