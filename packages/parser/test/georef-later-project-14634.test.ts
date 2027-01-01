/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the georeference of a later project is read with that project's
 * units. Each project states the same map position: a reader that takes the
 * first project's length unit puts the model a thousand times off in size, and
 * an IFC2X3 property-set offset a thousand times off in place.
 */

import { describe, expect, it, vi } from 'vitest';
import { extractGeoreferencingOnDemand } from '../src/on-demand-georeferencing.js';
import { georeferenceLengthUnitScale } from '../src/georef-owner.js';
import type { GeoreferenceInfo } from '../src/georef-extractor.js';
import type { IfcDataStore } from '../src/columnar-parser.js';
import { IfcParser } from '../src/index.js';
import { file, METRES, project, type Georef } from './support/georef-projects.js';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

/** Map metres per local unit, and the map position of the local origin in metres (the ePSet offsets in project units). */
function placement(info: GeoreferenceInfo | null, store: IfcDataStore) {
  const unit = georeferenceLengthUnitScale(info, store.lengthUnitScale ?? 1);
  const conversion = info!.mapConversion!;
  const mapUnit = info!.projectedCRS?.mapUnitScale ?? (info!.source === 'ePSetMapConversion' ? unit : 1);
  return {
    metresPerMetre: ((conversion.scale ?? 1) * mapUnit) / unit,
    eastings: conversion.eastings * mapUnit,
    height: conversion.orthogonalHeight * mapUnit,
  };
}

async function read(...projects: string[]) {
  const store = await parse(file(...projects));
  return { store, info: extractGeoreferencingOnDemand(store) };
}

describe('the georeference of a later project (#14634)', () => {
  it.each<[Georef]>([['conversion'], ['epset']])('%s: same place and size in either order of units, as the project alone', async (georef) => {
    const alone = await read(project(0, 'mm', georef));
    expect(alone.info?.projectLengthUnitScale).toBeUndefined();
    const expected = placement(alone.info, alone.store);
    expect(expected).toEqual({ metresPerMetre: 1, eastings: 2600000, height: 400 });
    for (const [first, later] of [['m', 'mm'], ['mm', 'm']] as const) {
      const { store, info } = await read(project(0, first), project(1, later, georef));
      expect(info?.projectLengthUnitScale).toBe(METRES[later]);
      expect(placement(info, store)).toEqual(expected);
    }
  });

  it('follows a SourceCRS sub-context to the project that lists its parent', async () => {
    const { info } = await read(project(0, 'm'), project(1, 'mm', 'conversion'));
    expect(info?.mapConversion?.sourceCRS).toBe(1_000_011);
    expect(info?.projectLengthUnitScale).toBe(0.001);
  });

  it('reads the site fallback of a later project in its unit', async () => {
    const { store, info } = await read(project(0, 'm'), project(1, 'mm', 'site'));
    expect(info?.source).toBe('siteLocation');
    expect(info!.mapConversion!.orthogonalHeight * georeferenceLengthUnitScale(info, store.lengthUnitScale!)).toBe(400);
  });

  it('leaves a project in the unit of the file without the field, and so a file with one project', async () => {
    for (const projects of [[project(0, 'mm', 'conversion')], [project(0, 'mm'), project(1, 'mm', 'conversion')], [project(0, 'm'), project(1, 'none', 'conversion')]]) {
      const { info } = await read(...projects);
      expect(info?.mapConversion).toBeDefined();
      expect(info && 'projectLengthUnitScale' in info).toBe(false);
    }
  });

  it('guesses nothing when the length unit of the owning project cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const georef of ['conversion', 'epset'] as const) {
        // A site of the first project would be the fallback: it is not taken.
        const { info } = await read(project(0, 'm', 'site'), project(1, 'unreadable', georef));
        expect(info?.mapConversion).toBeUndefined();
        expect(info?.transformMatrix).toBeUndefined();
        expect(info?.source).toBeUndefined();
        expect(info?.projectedCRS?.name).toBe('EPSG:2056');
        expect(info?.hasGeoreference).toBe(true);
        expect(info?.projectLengthUnitScale).toBeNull();
      }
      const { info } = await read(project(0, 'm'), project(1, 'unreadable', 'site'));
      expect(info?.source).toBe('siteLocation');
      expect(info?.mapConversion).toMatchObject({ eastings: 8.25, northings: 47.5, orthogonalHeight: 0, unstated: ['orthogonalHeight'] });
      expect(info?.projectLengthUnitScale).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the plane-angle unit of a later rigid operation (#14634)', () => {
  const lonLat = (info: GeoreferenceInfo | null) => [info?.mapConversion?.eastings, info?.mapConversion?.northings].map((v) => v?.toFixed(9));
  const PLACE = ['8.594366927', '45.836623610'];

  it('is the unit the owning project declares', async () => {
    expect(lonLat((await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'rigid', 'radian'))).info)).toEqual(PLACE);
    expect(lonLat((await read(project(0, 'm', 'none', 'radian'), project(1, 'm', 'rigid', 'degree'))).info)).toEqual(PLACE);
  });

  it("is the first project's when a later project declares none, as for the later project's objects", async () => {
    // The later project's coordinates are in degrees, the first project's unit.
    const { info } = await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'rigid', 'none'));
    expect(lonLat(info)).toEqual(PLACE);
  });

  it('places nothing, keeps the CRS and takes no fallback when the owning project declares one that cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { info } = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'rigid', 'unreadable'));
      expect(info?.mapConversion).toBeUndefined();
      expect(info?.source).toBeUndefined();
      expect(info?.projectedCRS?.name).toBe('EPSG:4326');
      expect(info?.projectLengthUnitScale).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});
