/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { Drawing2D, DrawingLine, DrawingPolygon } from '../types.js';
import type { PlanSymbol } from './opening-symbols.js';
import { withoutSymbolizedBodies } from './symbolized-bodies.js';

function lineFor(entityId: number, ifcType: string, modelIndex = 0): DrawingLine {
  return {
    line: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
    category: 'projection',
    visibility: 'visible',
    entityId,
    ifcType,
    modelIndex,
    depth: 0,
  };
}

function polygonFor(entityId: number, ifcType: string, modelIndex = 0): DrawingPolygon {
  return {
    polygon: { outer: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], holes: [] },
    entityId,
    ifcType,
    modelIndex,
    isCut: true,
  };
}

function symbolFor(kind: PlanSymbol['kind'], entityId: number, ifcType: string, modelIndex = 0): PlanSymbol {
  const type = kind === 'door' || kind === 'opening-lines' ? 'door-swing' : kind === 'window' ? 'window-frame' : 'stair-arrow';
  return {
    kind,
    entityId,
    ifcType,
    modelIndex,
    lines: [{ start: { x: 0, y: 0 }, end: { x: 0.9, y: 0 } }],
    symbol: {
      type,
      position: { x: 0, y: 0 },
      rotation: 0,
      scale: 1,
      parameters: {},
    },
  };
}

function baseDrawing(planSymbols?: PlanSymbol[]): Drawing2D {
  return {
    config: { plane: { axis: 'y', position: 1.2, flipped: false }, projectionDepth: 3, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
    lines: [lineFor(1, 'IfcDoor'), lineFor(2, 'IfcWindow'), lineFor(3, 'IfcStairFlight'), lineFor(4, 'IfcWall')],
    cutPolygons: [polygonFor(1, 'IfcDoor'), polygonFor(2, 'IfcWindow'), polygonFor(3, 'IfcStairFlight'), polygonFor(4, 'IfcWall')],
    projectionPolygons: [polygonFor(1, 'IfcDoor'), polygonFor(3, 'IfcStairFlight')],
    layerBaseCutPolygons: [polygonFor(1, 'IfcDoor'), polygonFor(3, 'IfcStairFlight')],
    planSymbols,
    bounds: { min: { x: 0, y: 0 }, max: { x: 2, y: 2 } },
    stats: { cutLineCount: 0, projectionLineCount: 4, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 4, totalTriangles: 0, processingTimeMs: 0 },
  };
}

describe('withoutSymbolizedBodies (#12672)', () => {
  it('drops door and window bodies while keeping stair-arrow and unsymbolized bodies', () => {
    const drawing = baseDrawing([
      symbolFor('door', 1, 'IfcDoor'),
      symbolFor('window', 2, 'IfcWindow'),
      symbolFor('stair-arrow', 3, 'IfcStairFlight'),
    ]);

    const filtered = withoutSymbolizedBodies(drawing);
    expect(filtered.lines.map((l) => l.entityId)).toEqual([3, 4]);
    expect(filtered.cutPolygons.map((p) => p.entityId)).toEqual([3, 4]);
    expect(filtered.projectionPolygons.map((p) => p.entityId)).toEqual([3]);
    expect(filtered.layerBaseCutPolygons?.map((p) => p.entityId)).toEqual([3]);
  });

  it('returns the original drawing unchanged when only stair arrows or opening lines are present', () => {
    const drawing = baseDrawing([
      symbolFor('stair-arrow', 3, 'IfcStairFlight'),
      symbolFor('opening-lines', 1, 'IfcDoor'),
    ]);
    expect(withoutSymbolizedBodies(drawing)).toBe(drawing);
  });

  it('keeps door and window bodies when only opening-lines symbols augment them (#13064)', () => {
    const drawing = baseDrawing([
      symbolFor('opening-lines', 1, 'IfcDoor'),
      symbolFor('window', 2, 'IfcWindow'),
    ]);

    const filtered = withoutSymbolizedBodies(drawing);
    expect(filtered.lines.map((l) => l.entityId)).toEqual([1, 3, 4]);
    expect(filtered.cutPolygons.map((p) => p.entityId)).toEqual([1, 3, 4]);
    expect(filtered.projectionPolygons.map((p) => p.entityId)).toEqual([1, 3]);
    expect(filtered.layerBaseCutPolygons?.map((p) => p.entityId)).toEqual([1, 3]);
  });
});
