/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ElementSizePatch } from '@/store/slices/mutation-element-size';
import { parseLength, record } from './model-authoring-fields';
import type { AuthoringUnits } from './model-authoring';

export type ExpectedSize =
  | { kind: 'wall'; height: number; thickness: number }
  | { kind: 'slab'; thickness: number }
  | { kind: 'linear'; length: number; width: number; cross: number; profiled: boolean };

const ranges = {
  height: { min: .1, max: 200 }, thickness: { min: .01, max: 5 }, length: { min: .05, max: 1000 },
  width: { min: .000001, max: 10 }, cross: { min: .000001, max: 10 },
};

/** Bounded declared-unit contract; the native size editor decides authorability. */
export function parseSizeParams(value: unknown, units: AuthoringUnits, at: string, expected: true): ExpectedSize;
export function parseSizeParams(value: unknown, units: AuthoringUnits, at: string, expected: false): ElementSizePatch;
export function parseSizeParams(value: unknown, units: AuthoringUnits, at: string, expected: boolean): ExpectedSize | ElementSizePatch {
  if (!record(value) || (value.kind !== 'wall' && value.kind !== 'slab' && value.kind !== 'linear')) throw new Error(`${at}: state the native size kind wall, slab or linear`);
  const kind = value.kind;
  const names = kind === 'wall' ? ['height', 'thickness'] : kind === 'slab' ? ['thickness'] : ['length', 'width', 'cross'];
  const extra = kind === 'linear' ? expected ? ['profiled'] : ['fixed'] : [];
  for (const name of Object.keys(value)) if (name !== 'kind' && !names.includes(name) && !extra.includes(name)) throw new Error(`${at}: unsupported native size field ${name}`);
  if (expected) {
    // Expected fields describe existing native geometry; creation/proposal
    // minima would reject a valid small source element before comparison.
    const current = (name: keyof typeof ranges): number => {
      const length = parseLength(value[name], units, { min: 0, max: Number.MAX_VALUE }, `${at} ${name}`);
      if (!(units === 'mm' ? length / 1000 > 0 : length > 0)) throw new Error(`${at} ${name} must describe a positive native dimension`);
      return length;
    };
    if (kind === 'wall') return { kind, height: current('height'), thickness: current('thickness') };
    if (kind === 'slab') return { kind, thickness: current('thickness') };
    const length = current('length'), width = current('width'), cross = current('cross');
    if (typeof value.profiled !== 'boolean') throw new Error(`${at}: expected native linear size must state profiled`);
    return { kind, length, width, cross, profiled: value.profiled };
  }
  if (!names.some(name => value[name] !== undefined)) throw new Error(`${at}: state at least one changed dimension`);
  const changed = (name: keyof typeof ranges): number | undefined =>
    value[name] === undefined ? undefined : parseLength(value[name], units, ranges[name], `${at} ${name}`);
  if (kind === 'wall') {
    const height = changed('height'), thickness = changed('thickness');
    return { kind, ...(height === undefined ? {} : { height }), ...(thickness === undefined ? {} : { thickness }) };
  }
  if (kind === 'slab') return { kind, thickness: parseLength(value.thickness, units, ranges.thickness, `${at} thickness`) };
  const length = changed('length'), width = changed('width'), cross = changed('cross');
  const { fixed } = value;
  if (fixed !== undefined) {
    if (fixed !== 'start' && fixed !== 'end') throw new Error(`${at}: fixed must be start or end`);
    if (length === undefined) throw new Error(`${at}: fixed needs a changed length`);
  }
  return { kind, ...(length === undefined ? {} : { length }), ...(width === undefined ? {} : { width }),
    ...(cross === undefined ? {} : { cross }), ...(fixed === undefined ? {} : { fixed }) };
}

export function sizeInMetres<T extends ExpectedSize | ElementSizePatch>(size: T, units: AuthoringUnits): T {
  return Object.fromEntries(Object.entries(size).map(([key, value]) => [key, typeof value === 'number' && units === 'mm' ? value / 1000 : value])) as T;
}
