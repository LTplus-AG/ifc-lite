/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi } from 'vitest';

// The rule under test needs none of the store, the parser or the model registry: no door has metadata here.
vi.mock('@/store', () => ({ useViewerStore: { getState: () => ({ models: new Map(), ifcDataStore: null, mutationViews: new Map() }) } }));
vi.mock('./drawing-geometry-context', () => ({ drawingEntityOf: () => undefined }));
vi.mock('@ifc-lite/parser', () => ({ effectiveMetadataRecord: () => undefined }));
vi.mock('@ifc-lite/data', () => ({ RelationshipType: { DefinesByType: 1 } }));

import type { SectionConfig } from '@ifc-lite/drawing-2d';
import { box } from '../../../../../packages/drawing-2d/src/drawing-stream.fixtures.test.js';
import { planOpeningSymbols } from './plan-opening-symbols';
import type { DrawingGeometry } from './drawing-geometry-source';
import type { DrawingMeshFilter } from './drawing-mesh-filter';

const door = (id: number, x: number) =>
  [0, 0.05].map((inset) => box(id, [x + inset, 0, -0.1], [x + 0.9 - inset, 2.1 - inset, 0], { ifcType: 'IfcDoor' }));
const meshes = [...door(10, 0), ...door(20, 3), box(1, [0, 0, -0.1], [6, 2.7, 0])];
const geometry = {
  source: (filter: DrawingMeshFilter) => ({
    pass: async function* () {
      yield meshes.filter(filter);
    },
  }),
} as unknown as DrawingGeometry;
const config = { plane: { axis: 'y', position: 1.2, flipped: false } } as unknown as SectionConfig;
const all: DrawingMeshFilter = () => true;
const ids = async (authored?: ReadonlySet<number>) => {
  const { attach, keep } = await planOpeningSymbols(geometry, all, config, authored);
  const drawn = attach({ planSymbols: [], bounds: { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } } } as never);
  return { symbols: (drawn.planSymbols ?? []).map((s) => s.entityId).sort(), kept: new Set(meshes.filter(keep).map((m) => m.expressId)) };
};

describe('planOpeningSymbols with authored symbols', () => {
  it('generates a symbol for every door when nothing is authored', async () => {
    const r = await ids();
    expect(r.symbols).toEqual([10, 20]);
    expect(r.kept.has(10)).toBe(false);
  });

  it('leaves an element with an authored symbol alone: no generated symbol, body kept for the overlay to replace', async () => {
    const r = await ids(new Set([10]));
    expect(r.symbols).toEqual([20]);
    expect(r.kept.has(10)).toBe(true);
    expect(r.kept.has(20)).toBe(false);
  });

  it('draws nothing generated when every opening is authored', async () => {
    const r = await ids(new Set([10, 20]));
    expect(r.symbols).toEqual([]);
    expect(r.kept.has(10) && r.kept.has(20)).toBe(true);
  });
});
