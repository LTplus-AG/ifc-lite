/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ElementSplitRequest } from '@ifc-lite/create';
import type { AuthoringUnits } from './model-authoring';
import { parseLength, record } from './model-authoring-fields';

export type SplitCut = ElementSplitRequest['cut'];

export function parseSplitCut(value: unknown, units: AuthoringUnits, at: string): SplitCut {
  if (!record(value)) throw new Error(`${at}: supply a native split cut`);
  if (value.kind === 'wall' || value.kind === 'linear') {
    if (Object.keys(value).some(key => !['kind', 'distance'].includes(key))) throw new Error(`${at}: unsupported native axis split field`);
    const distance = parseLength(value.distance, units, { min: 0, max: 10_000 }, `${at} distance`);
    if (!(distance > 0)) throw new Error(`${at}: distance must be positive`);
    return { kind: value.kind, distance };
  }
  if (value.kind !== 'slab' || Object.keys(value).some(key => !['kind', 'a', 'b'].includes(key))) throw new Error(`${at}: state a wall, linear or slab cut`);
  const point = (v: unknown, field: string): [number, number] => {
    if (!Array.isArray(v) || v.length !== 2) throw new Error(`${at} ${field}: state two storey-local coordinates`);
    return v.map((entry, index) => parseLength(entry, units, { min: -10_000, max: 10_000, signed: true }, `${at} ${field}[${index}]`)) as [number, number];
  };
  return { kind: 'slab', a: point(value.a, 'a'), b: point(value.b, 'b') };
}

export function splitCutInMetres(cut: SplitCut, units: AuthoringUnits): SplitCut {
  if (units === 'm') return cut;
  return cut.kind === 'slab' ? { kind: 'slab', a: [cut.a[0] / 1000, cut.a[1] / 1000], b: [cut.b[0] / 1000, cut.b[1] / 1000] }
    : { kind: cut.kind, distance: cut.distance / 1000 };
}
