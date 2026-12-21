/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14219: a neighbour's silhouette is its outline, not its bounding rectangle. */

import { describe, expect, it } from 'vitest';
import { generateSiteContextSection, type SiteSectionBuildingInput, type SiteSectionResult } from './site-section.js';

type V = [number, number, number];

/** A closed mesh from polygons (fanned), each given by its corners. */
function polyMesh(faces: V[][]) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const face of faces) {
    const base = positions.length / 3;
    for (const v of face) positions.push(...v);
    for (let k = 1; k + 1 < face.length; k += 1) indices.push(base, base + k, base + k + 1);
  }
  return { positions: new Float64Array(positions), indices: new Uint32Array(indices) };
}

/** The faces of an axis-aligned box; x along the section, y behind it, z up. */
function boxFaces(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): V[][] {
  return [
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]],
  ];
}

/** A gabled house: walls to `eaves`, ridge at `ridge` over x = (x0+x1)/2, running away from the section. */
function gableFaces(x0: number, x1: number, y0: number, y1: number, eaves: number, ridge: number): V[][] {
  const xm = (x0 + x1) / 2;
  const gable = (y: number): V[] => [[x0, y, 0], [x1, y, 0], [x1, y, eaves], [xm, y, ridge], [x0, y, eaves]];
  return [
    gable(y0),
    gable(y1).reverse(),
    [[x0, y1, 0], [x0, y0, 0], [x0, y0, eaves], [x0, y1, eaves]],
    [[x1, y0, 0], [x1, y1, 0], [x1, y1, eaves], [x1, y0, eaves]],
    [[x0, y0, eaves], [xm, y0, ridge], [xm, y1, ridge], [x0, y1, eaves]],
    [[x1, y1, eaves], [xm, y1, ridge], [xm, y0, ridge], [x1, y0, eaves]],
    [[x0, y1, 0], [x1, y1, 0], [x1, y0, 0], [x0, y0, 0]],
  ];
}

function silhouette(buildings: SiteSectionBuildingInput[], depthMetres = 30): SiteSectionResult {
  return generateSiteContextSection({ plane: { origin: [0, 0], direction: [1, 0], depthMetres }, neighborBuildings: buildings });
}

/** Silhouette segments as sorted `x1,y1>x2,y2` strings, rounded to millimetres. */
function edges(result: SiteSectionResult): string[] {
  const pt = (p: { x: number; y: number }) => `${+p.x.toFixed(3)},${+p.y.toFixed(3)}`;
  return result.segments
    .filter((s) => s.layer === 'SITE-NEIGHBORS-SILHOUETTE')
    .map((s) => [pt(s.start), pt(s.end)].sort().join('>'))
    .sort();
}

const outline = (...pairs: [number, number, number, number][]) =>
  pairs.map(([a, b, c, d]) => [`${a},${b}`, `${c},${d}`].sort().join('>')).sort();

describe('site section neighbour silhouettes (#14219)', () => {
  it('draws a gable facing the section with its slopes, not a flat top at the ridge', () => {
    const result = silhouette([{ id: 'house', mesh: polyMesh(gableFaces(0, 10, 10, 20, 6, 10)) }]);
    expect(edges(result)).toEqual(outline([0, 0, 10, 0], [0, 0, 0, 6], [10, 0, 10, 6], [0, 6, 5, 10], [5, 10, 10, 6]));
    expect(result.bounds).toEqual({ min: { x: 0, y: 0 }, max: { x: 10, y: 10 } });
    // Nothing at ridge height except the ridge point itself.
    const top = result.segments.filter((s) => s.start.y === 10 && s.end.y === 10);
    expect(top).toEqual([]);
    expect(result.segments.every((s) => s.depthMetres === 10 && s.entityId === 'house')).toBe(true);
  });

  it('draws a box as its four sides, without the diagonals of its faces', () => {
    const result = silhouette([{ id: 'box', mesh: polyMesh(boxFaces(2, 8, 12, 20, 0, 9)) }]);
    expect(edges(result)).toEqual(outline([2, 0, 8, 0], [2, 0, 2, 9], [8, 0, 8, 9], [2, 9, 8, 9]));
    expect(result.stats.neighborSilhouetteSegments).toBe(4);
  });

  it('steps with a stepped roof, and hides the edge between the two volumes', () => {
    const mesh = polyMesh([...boxFaces(0, 6, 10, 20, 0, 10), ...boxFaces(6, 12, 10, 20, 0, 4)]);
    expect(edges(silhouette([{ id: 'stepped', mesh }]))).toEqual(
      outline([0, 0, 12, 0], [12, 0, 12, 4], [6, 4, 12, 4], [6, 4, 6, 10], [0, 10, 6, 10], [0, 0, 0, 10]),
    );
  });

  it('draws a gable whose ridge runs along the section up to the ridge', () => {
    // The roof slope facing the section covers everything between eaves and ridge.
    const rotated = gableFaces(10, 20, 0, 10, 6, 10).map((face) => face.map(([x, y, z]): V => [y, x, z]));
    expect(edges(silhouette([{ id: 'eaves', mesh: polyMesh(rotated) }]))).toEqual(
      outline([0, 0, 10, 0], [0, 0, 0, 10], [10, 0, 10, 10], [0, 10, 10, 10]),
    );
  });

  it('shows nothing of a building in front of the plane or beyond the depth band', () => {
    const result = silhouette([
      { id: 'front', mesh: polyMesh(gableFaces(0, 10, -20, -10, 6, 10)) },
      { id: 'far', mesh: polyMesh(gableFaces(0, 10, 45, 55, 6, 10)) },
    ]);
    expect(result.segments).toEqual([]);
    expect(result.bounds).toBeNull();
  });

  it('clips a building that reaches past the depth band to what lies inside it', () => {
    // A low wing inside the band, a tower behind it that starts beyond 30 m.
    const mesh = polyMesh([...boxFaces(0, 12, 20, 35, 0, 6), ...boxFaces(3, 9, 35, 60, 0, 30)]);
    const result = silhouette([{ id: 'deep', mesh }]);
    expect(edges(result)).toEqual(outline([0, 0, 12, 0], [0, 0, 0, 6], [12, 0, 12, 6], [0, 6, 12, 6]));
    expect(result.bounds?.max.y).toBe(6);
  });

  it('clips a building in two parts at the plane to the part behind it', () => {
    // Nothing crosses the plane, so it is not cut; the tall part stands in front.
    const mesh = polyMesh([...boxFaces(-20, -5, -15, -5, 0, 50), ...boxFaces(0, 8, 5, 15, 0, 8)]);
    const result = silhouette([{ id: 'split', mesh }]);
    expect(result.stats.neighborCutSegments).toBe(0);
    expect(edges(result)).toEqual(outline([0, 0, 8, 0], [0, 0, 0, 8], [8, 0, 8, 8], [0, 8, 8, 8]));
    expect(result.segments.every((s) => s.depthMetres === 5)).toBe(true);
  });

  it('clips a sloped face that crosses the far bound of the band', () => {
    // A ramp rising from z = 0 at y = 10 to z = 40 at y = 50; the band ends at y = 30 (z = 20).
    const mesh = polyMesh([[[0, 10, 0], [10, 10, 0], [10, 50, 40], [0, 50, 40]]]);
    expect(edges(silhouette([{ id: 'ramp', mesh }]))).toEqual(
      outline([0, 0, 10, 0], [0, 0, 0, 20], [10, 0, 10, 20], [0, 20, 10, 20]),
    );
  });

  it('is the same for any order of triangles and handles a dense hipped roof', () => {
    const faces = gableFaces(0, 10, 10, 20, 6, 10);
    const forward = polyMesh(faces);
    const reversed = polyMesh([...faces].reverse());
    expect(edges(silhouette([{ id: 'a', mesh: reversed }]))).toEqual(edges(silhouette([{ id: 'a', mesh: forward }])));

    // A hipped roof with each of its four faces split into 100 x 100 triangles:
    // 40,000 triangles, all seen at an angle, and a pentagon for an outline.
    const n = 100;
    const apex: V = [5, 15, 10];
    const dense: V[][] = boxFaces(0, 10, 10, 20, 0, 6).filter((_, k) => k !== 4);
    const eaves: V[] = [[0, 10, 6], [10, 10, 6], [10, 20, 6], [0, 20, 6]];
    for (let f = 0; f < 4; f += 1) {
      const [a, b] = [eaves[f]!, eaves[(f + 1) % 4]!];
      const at = (i: number, j: number): V => {
        const c = (k: number) => a[k]! + ((b[k]! - a[k]!) * i + (apex[k]! - a[k]!) * j) / n;
        return [c(0), c(1), c(2)];
      };
      for (let i = 0; i < n; i += 1) {
        for (let j = 0; i + j < n; j += 1) {
          dense.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
          if (i + j < n - 1) dense.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
        }
      }
    }
    expect(dense.length).toBe(5 + 4 * n * n);
    const started = performance.now();
    const result = silhouette([{ id: 'dense', mesh: polyMesh(dense) }]);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(edges(result)).toEqual(outline([0, 0, 10, 0], [0, 0, 0, 6], [10, 0, 10, 6], [0, 6, 5, 10], [5, 10, 10, 6]));
  });
});
