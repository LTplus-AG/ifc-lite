/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractGeoreferencingOnDemand, georeferenceLengthUnitScale, mapAxisPair } from '@ifc-lite/parser';
import type { OpenedFile, State } from '../core/opened-file.js';
import type { KnownPosition } from '../core/between.js';
import type { Model } from '../types/model.js';

function readPosition({ store }: State): KnownPosition | null {
  const info = extractGeoreferencingOnDemand(store);
  const op = info?.mapConversion;
  const crs = info?.projectedCRS;
  if (!op || !info || info.source === 'siteLocation' || crs?.kind === 'geographic'
    || crs?.mapUnitResolved === false || info.projectLengthUnitScale === null || store.lengthUnitUnknown
    || op.unstated?.length || op.zeroFactors?.length) return null;
  const local = georeferenceLengthUnitScale(info, store.lengthUnitScale ?? 1);
  const unit = crs?.mapUnitScale ?? local;
  const [x, y] = mapAxisPair(op.xAxisAbscissa, op.xAxisOrdinate);
  if ((op.xAxisAbscissa == null) !== (op.xAxisOrdinate == null) || !Math.hypot(x, y)) return null;
  // IFC Scale maps file units to map units. Our callers use metres on both sides.
  const factor = (op.scale ?? 1) * unit / local;
  const scale = { x: factor * (op.factorX ?? 1), y: factor * (op.factorY ?? 1), height: factor * (op.factorZ ?? 1) };
  const east = op.eastings * unit;
  const north = op.northings * unit;
  const height = op.orthogonalHeight * unit;
  if (![east, north, height, x, y].every(Number.isFinite)
    || ![unit, local, ...Object.values(scale)].every((n) => Number.isFinite(n) && n > 0)) return null;
  const system = crs?.wellKnownText?.trim() || crs?.name.trim() || null;
  return {
    system, east, north, height, rotation: Math.atan2(y, x), scale,
    geodeticDatum: crs?.geodeticDatum?.trim() || null,
    verticalDatum: crs?.verticalDatum?.trim() || null,
  };
}

const positions = new WeakMap<State, KnownPosition | null>();

export function positionOf(state: State): KnownPosition | null {
  if (!positions.has(state)) {
    const position = readPosition(state);
    const info = extractGeoreferencingOnDemand(state.store);
    if (!position && info?.mapConversion && info.source !== 'siteLocation') {
      state.reports.add({ code: 'not-read', ids: [], message: 'The map conversion has missing or unusable coordinates, axes or units.' });
    }
    positions.set(state, position);
  }
  return positions.get(state) ?? null;
}

export async function mapPosition(file: OpenedFile): ReturnType<Model['mapPosition']> {
  const p = positionOf(await file.now());
  if (!p) return null;
  const { system, east, north, height, rotation, scale } = p;
  return { system, east, north, height, rotation, scale: { ...scale } };
}
