/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { EdgeExtractor } from './edge-extractor.js';
import { createSectionConfig } from './section-config.js';
import type { MeshOutline2D } from './types.js';

function boxMesh(
  expressId: number,
  min: [number, number, number],
  max: [number, number, number],
  ifcType = 'IfcWall',
  origin?: [number, number, number],
): MeshData {
  const o = origin ?? [0, 0, 0];
  const x0 = min[0] - o[0];
  const y0 = min[1] - o[1];
  const z0 = min[2] - o[2];
  const x1 = max[0] - o[0];
  const y1 = max[1] - o[1];
  const z1 = max[2] - o[2];
  const positions = new Float32Array([
    x0, y0, z0,
    x1, y0, z0,
    x1, y1, z0,
    x0, y1, z0,
    x0, y0, z1,
    x1, y0, z1,
    x1, y1, z1,
    x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]);
  const mesh: MeshData = {
    expressId,
    ifcType,
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [1, 1, 1, 1],
  };
  if (origin) mesh.origin = origin;
  return mesh;
}

function outlineOfBox(mesh: MeshData): MeshOutline2D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const ox = mesh.origin ? mesh.origin[0] : 0;
  const oy = mesh.origin ? mesh.origin[1] : 0;
  const oz = mesh.origin ? mesh.origin[2] : 0;
  for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]! + ox;
    const y = mesh.positions[i + 1]! + oy;
    const z = mesh.positions[i + 2]! + oz;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {
    contours: [[minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ]],
    axisMin: minY,
    axisMax: maxY,
  };
}

describe('ProjectionCollector projection-band prefilter (#13104)', () => {
  it('skips out-of-band meshes before calling outlineProvider while preserving in-band and origin-shifted meshes', async () => {
    const gen = new Drawing2DGenerator();
    await gen.initialize();
    const config = createSectionConfig('y', 1.2, {
      projectionDepth: 1.5,
      projectionBelowDepth: 1.4,
      projectionAboveDepth: 0.8,
    });

    const above = boxMesh(101, [0, 3.0, 0], [1, 6.0, 1]);
    const below = boxMesh(102, [2, -5.0, 0], [3, -2.0, 1]);
    const originOut = boxMesh(103, [0, 10.0, 0], [1, 11.0, 1], 'IfcWall', [0, 10.0, 0]);
    const inBand = boxMesh(104, [4, 0.0, 0], [5, 1.0, 1]);
    const originIn = boxMesh(105, [6, 0.5, 0], [7, 1.5, 1], 'IfcWall', [0, 0.5, 0]);

    const seenByProvider: number[] = [];
    const drawing = await gen.generate(
      [above, below, originOut, inBand, originIn],
      config,
      {
        useGPU: false,
        includeProjection: true,
        includeEdges: true,
        includeHiddenLines: false,
        mergeLines: false,
        outlineProvider: (mesh) => {
          seenByProvider.push(mesh.expressId);
          return outlineOfBox(mesh);
        },
      },
    );

    expect([...new Set(seenByProvider)].sort((a, b) => a - b)).toEqual([104, 105]);
    const lineIds = new Set(drawing.lines.map((l) => l.entityId));
    expect([...lineIds].sort((a, b) => a - b)).toEqual([104, 105]);
  });

  it('keeps an IfcRoof entering the band from below while skipping a roof strictly below the band', async () => {
    const gen = new Drawing2DGenerator();
    await gen.initialize();
    const config = createSectionConfig('y', 1.2, {
      projectionDepth: 1.5,
      projectionBelowDepth: 1.4,
      projectionAboveDepth: 0.8,
    });

    const roofBelow = boxMesh(201, [0, -10.0, 0], [4, -5.0, 4], 'IfcRoof');
    const roofEntering = boxMesh(202, [5, -5.0, 0], [9, 0.5, 4], 'IfcRoof');

    const seenByProvider: number[] = [];
    const drawing = await gen.generate(
      [roofBelow, roofEntering],
      config,
      {
        useGPU: false,
        includeProjection: true,
        includeEdges: true,
        includeHiddenLines: false,
        mergeLines: false,
        outlineProvider: (mesh) => {
          seenByProvider.push(mesh.expressId);
          return outlineOfBox(mesh);
        },
      },
    );

    expect(seenByProvider).toEqual([202]);
    expect(drawing.lines.some((l) => l.entityId === 202)).toBe(true);
    expect(drawing.lines.some((l) => l.entityId === 201)).toBe(false);
  });

  it('respects flipped cardinal planes', async () => {
    const gen = new Drawing2DGenerator();
    await gen.initialize();
    const config = createSectionConfig('y', 1.2, {
      projectionDepth: 1.5,
      projectionBelowDepth: 1.4,
      projectionAboveDepth: 0.8,
    });
    config.plane.flipped = true;

    // With flipped=true at y=1.2: visible [-1.4, 0] is y in [1.2, 2.6], overhead [0, 0.8] is y in [0.4, 1.2].
    const outsideBelow = boxMesh(301, [0, 3.5, 0], [1, 5.0, 1]);
    const outsideAbove = boxMesh(302, [2, -2.0, 0], [3, -0.5, 1]);
    const inside = boxMesh(303, [4, 1.5, 0], [5, 2.4, 1]);

    const seenByProvider: number[] = [];
    const drawing = await gen.generate(
      [outsideBelow, outsideAbove, inside],
      config,
      {
        useGPU: false,
        includeProjection: true,
        includeEdges: true,
        includeHiddenLines: false,
        mergeLines: false,
        outlineProvider: (mesh) => {
          seenByProvider.push(mesh.expressId);
          return outlineOfBox(mesh);
        },
      },
    );

    expect(seenByProvider).toEqual([303]);
    expect([...new Set(drawing.lines.map((l) => l.entityId))]).toEqual([303]);
  });

  it('skips out-of-band meshes for customPlane in both unflipped and flipped orientations', async () => {
    const gen = new Drawing2DGenerator();
    await gen.initialize();
    const origExtractEdges = EdgeExtractor.prototype.extractEdges;
    const seenIds: number[] = [];
    EdgeExtractor.prototype.extractEdges = function (mesh, options) {
      seenIds.push(mesh.expressId);
      return origExtractEdges.call(this, mesh, options);
    };

    try {
      for (const flipped of [false, true]) {
        seenIds.length = 0;
        const config = createSectionConfig('y', 1.2, {
          projectionDepth: 1.5,
          projectionBelowDepth: 1.4,
          projectionAboveDepth: 0.8,
        });
        config.plane.flipped = flipped;
        config.plane.customPlane = {
          normal: { x: 0, y: 1, z: 0 },
          distance: 1.2,
          origin: { x: 0, y: 1.2, z: 0 },
          tangent: { x: 1, y: 0, z: 0 },
          bitangent: { x: 0, y: 0, z: 1 },
        };

        // Always outside for flipped=false ([-0.2, 2.0]) and flipped=true ([0.4, 2.6]):
        const farBelow = boxMesh(401, [0, -5.0, 0], [1, -3.0, 1]);
        const farAbove = boxMesh(402, [2, 4.0, 0], [3, 6.0, 1]);
        // Strictly in [0.5, 1.0]: overhead in flipped=true, visible in flipped=false:
        const inBand = boxMesh(403, [4, 0.5, 0], [5, 1.0, 1]);

        const drawing = await gen.generate(
          [farBelow, farAbove, inBand],
          config,
          {
            useGPU: false,
            includeProjection: true,
            includeEdges: true,
            includeHiddenLines: false,
            mergeLines: false,
          },
        );

        expect(seenIds).toEqual([403]);
        expect([...new Set(drawing.lines.map((l) => l.entityId))]).toEqual([403]);
      }
    } finally {
      EdgeExtractor.prototype.extractEdges = origExtractEdges;
    }
  });
});
