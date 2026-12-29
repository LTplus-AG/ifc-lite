/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { readViennaTrees } from '../src/index.js';

describe('Vienna municipal trees', () => {
  it('normalizes municipal tree points without assigning elevation or shadow rights', async () => {
    const result = await readViennaTrees({
      bounds: [16.368, 48.206, 16.379, 48.212],
      fetch: async () => Response.json({
        type: 'FeatureCollection', crs: { properties: { name: 'urn:ogc:def:crs:EPSG::4326' } }, numberMatched: 2,
        features: [{ geometry: { type: 'Point', coordinates: [16.3788, 48.2113] }, properties: { BAUM_ID: 12265 } }],
      }),
    });
    expect(result.features).toEqual([{
      id: 'wien-baumkataster:12265', kind: 'tree', geometry: { type: 'Point', coordinates: [16.3788, 48.2113] },
      elevation: null, castsShadow: false, meshRole: null, species: null,
    }]);
    expect(result.gaps).toEqual([expect.stringContaining('did not return every tree')]);
  });

  const tree = (id: number, position: [number, number]) =>
    ({ geometry: { type: 'Point', coordinates: position }, properties: { BAUM_ID: id } });
  const collection = (features: unknown[], numberMatched: number) => Response.json({
    type: 'FeatureCollection', numberMatched, features,
    crs: features.length ? { properties: { name: 'urn:ogc:def:crs:EPSG::4326' } } : null,
  });

  it('asks again for the inner half where the city cuts the list', async () => {
    const boxes: number[][] = [];
    const result = await readViennaTrees({
      bounds: [16.36, 48.20, 16.368, 48.204],
      fetch: async input => {
        boxes.push(new URL(String(input)).searchParams.get('bbox')!.split(',').slice(0, 4).map(value => Number(Number(value).toFixed(6))));
        return boxes.length === 1
          ? collection(Array.from({ length: 1500 }, (_, i) => tree(i + 1, [16.3601, 48.2001])), 1742)
          : collection([tree(1500, [16.3601, 48.2001]), tree(1501, [16.364, 48.202])], 2);
      },
    });
    expect(boxes).toEqual([[16.36, 48.2, 16.368, 48.204], [16.362, 48.201, 16.366, 48.203]]);
    expect(result.features).toHaveLength(1501);
    expect(result.gaps).toEqual([expect.stringContaining('did not return every tree'), 'The inner half of the area is complete.']);
  });

  it('reads an answer without trees, which names no coordinate system, as empty and not as a failure', async () => {
    const result = await readViennaTrees({ bounds: [16.36, 48.20, 16.368, 48.204], fetch: async () => collection([], 0) });
    expect(result).toEqual({ features: [], gaps: ['The municipal tree inventory returned no admitted tree points.'] });
  });
});
