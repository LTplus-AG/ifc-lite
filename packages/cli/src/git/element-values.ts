/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compare the property and quantity sets of one element for `ifc-lite git-diff`: what the fingerprint counts as a change
 * gets a row, and the row says how the two sides differ.
 */

/** Set name -> member name -> values: a set can hold one name twice, and an element two sets of one name. */
export type Sets<T> = ReadonlyMap<string, ReadonlyMap<string, readonly T[]>>;

export function addValue<T>(members: Map<string, T[]>, name: string, value: T): void {
  const values = members.get(name);
  if (values) values.push(value);
  else members.set(name, [value]);
}

export interface PropertyChange {
  readonly set: string;
  readonly name: string;
  readonly kind: 'added' | 'removed' | 'changed';
  readonly from?: string;
  readonly to?: string;
}

export interface QuantityChange {
  readonly set: string;
  readonly name: string;
  readonly kind: 'added' | 'removed' | 'changed';
  /** In SI. `NaN`, so `null` in JSON, when the unit cannot be read: then `fromText` has the value. */
  readonly from?: number;
  readonly to?: number;
  /** Only for a unit that cannot be read: the number in the file, a `?`, and how the file writes the unit if that is known. */
  readonly fromText?: string;
  readonly toText?: string;
}

export interface PropertySnapshot {
  /** The value in SI with its dimension, as the fingerprint has it: decides whether the property changed. */
  readonly scaled: unknown;
  /** The value as the file has it. */
  readonly value: unknown;
  /** Its IFC type, `IfcLabel` for example. */
  readonly dataType?: string;
  /** Set for a range, a list and the like, not for a single value. */
  readonly structure?: string;
  /** Unit of a number, its own or that of the project. */
  readonly unit?: string;
}

export function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** As the fingerprint sees them: the text '2' is not the number 2, and an empty text is not a missing value. */
const sameScaled = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const siText = (scaled: unknown): string =>
  formatScalarValue(typeof scaled === 'object' && scaled !== null && 'value' in scaled ? scaled.value : scaled);

function withType({ value, dataType }: PropertySnapshot): string {
  // `.U.` of an IfcLogical has no value but a type, `$` has neither.
  if (value === null || value === undefined) return dataType ? '(unknown)' : '(no value)';
  return `${value === '' ? '(empty text)' : formatScalarValue(value)}${dataType ? ` (${dataType})` : ''}`;
}

/**
 * The two sides of a changed property, never with the same text. The first way of writing them that tells them apart
 * counts: as the file has them, with the unit where it differs (2.5 m against 2.5 mm), with the type (the text '2'
 * against the integer 2), with the kind (a range that became a single value), with the value in SI (one unit name with
 * two sizes), and at last just as they are compared.
 */
function changedTexts(a: PropertySnapshot, b: PropertySnapshot): { from: string; to: string } {
  const plain = ({ value }: PropertySnapshot): string => formatScalarValue(value);
  const ways: Array<(side: PropertySnapshot, other: PropertySnapshot) => string> = [
    (side, other) => (side.unit !== undefined && side.unit !== other.unit ? `${plain(side)} ${side.unit}` : plain(side)),
    withType,
    (side) => (side.structure ? `${plain(side)} (${side.structure === 'bounded' ? 'range' : side.structure})` : plain(side)),
    (side) => `${plain(side)}${side.unit ? ` ${side.unit}` : ''} (SI: ${siText(side.scaled)})`,
    (side) => `${plain(side)} (${JSON.stringify(side.scaled ?? null)})`,
  ];
  let texts = { from: '', to: '' };
  for (const way of ways) {
    texts = { from: way(a, b), to: way(b, a) };
    if (texts.from !== texts.to) break;
  }
  return texts;
}

/**
 * The values that differ, with their set and name in alphabetical order. Of several values with one name, the equal ones
 * belong together, whatever their order, and the rest are paired in order.
 */
function* unequal<T>(base: Sets<T>, head: Sets<T>, scaled: (value: T) => unknown): Generator<{ set: string; name: string; from?: T; to?: T }> {
  for (const set of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const before = base.get(set);
    const after = head.get(set);
    for (const name of [...new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])].sort()) {
      const right = [...(after?.get(name) ?? [])];
      const left = (before?.get(name) ?? []).filter((value) => {
        const same = right.findIndex((other) => sameScaled(scaled(value), scaled(other)));
        if (same >= 0) right.splice(same, 1);
        return same < 0;
      });
      for (let i = 0; i < Math.max(left.length, right.length); i++) yield { set, name, from: left[i], to: right[i] };
    }
  }
}

export function diffProperties(base: Sets<PropertySnapshot>, head: Sets<PropertySnapshot>): PropertyChange[] {
  const rows: PropertyChange[] = [];
  for (const { set, name, from, to } of unequal(base, head, (value) => value.scaled)) {
    if (from && to) rows.push({ set, name, kind: 'changed', ...changedTexts(from, to) });
    else if (to) rows.push({ set, name, kind: 'added', to: formatScalarValue(to.value) });
    else if (from) rows.push({ set, name, kind: 'removed', from: formatScalarValue(from.value) });
  }
  return rows;
}

/** One side of a quantity row. A text stands for a number in a unit that cannot be read. */
const quantityFrom = (value: number | string) => (typeof value === 'number' ? { from: value } : { from: Number.NaN, fromText: value });
const quantityTo = (value: number | string) => (typeof value === 'number' ? { to: value } : { to: Number.NaN, toText: value });

export function diffQuantities(base: Sets<number | string>, head: Sets<number | string>): QuantityChange[] {
  const rows: QuantityChange[] = [];
  for (const { set, name, from, to } of unequal(base, head, (value) => value)) {
    if (from !== undefined && to !== undefined) rows.push({ set, name, kind: 'changed', ...quantityFrom(from), ...quantityTo(to) });
    else if (to !== undefined) rows.push({ set, name, kind: 'added', ...quantityTo(to) });
    else if (from !== undefined) rows.push({ set, name, kind: 'removed', ...quantityFrom(from) });
  }
  return rows;
}
