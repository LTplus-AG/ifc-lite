/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sectionCapHighlight } from './cap-highlight.js';
import { capOverlayInput } from './cap-overlay.js';

const state = (over: Partial<Parameters<typeof sectionCapHighlight>[0]> = {}) => ({
  theme: 'light' as const, activeTool: 'section', hoverHighlightEnabled: true, hoverState: { entityId: null as number | null }, ...over,
});
/** `#rrggbb` as opaque sRGB-direct rgba, written out independently of `tokenToRgba`. */
const hex = (r: number, g: number, b: number) => [r / 255, g / 255, b / 255, 1];
/**
 * Literal oracles, not read back from `OVERLAY_PALETTES`: the selection is the theme's
 * `highlight-primary` and the hover wash its `highlight-muted`. Light and dark selection differ, so
 * a selection read from the wrong theme fails; the hover wash is distinct from every selection blue
 * (and from `highlight-secondary`, which matches `highlight-primary`), so a selection/hover swap fails.
 */
const EXPECTED = {
  light: { selection: hex(0x2e, 0x7d, 0xe9), hover: hex(0x9e, 0xcc, 0xff) },
  dark: { selection: hex(0x7a, 0xa2, 0xf7), hover: hex(0x9e, 0xcc, 0xff) },
} as const;
const CAP_SELECTION_COLOR = EXPECTED.light.selection;
const CAP_HOVER_COLOR = EXPECTED.light.hover;

describe('sectionCapHighlight (#7950)', () => {
  it('takes its colours from the theme\'s highlight groups', () => {
    for (const theme of ['light', 'dark'] as const) {
      const map = sectionCapHighlight(state({ theme, hoverState: { entityId: 9 } }), 5, undefined)!;
      assert.deepEqual(map.get('*:5'), EXPECTED[theme].selection, `${theme} selection`);
      assert.deepEqual(map.get('*:9'), EXPECTED[theme].hover, `${theme} hover`);
      assert.notDeepEqual(map.get('*:5'), map.get('*:9'), `${theme}: selection and hover must stay distinguishable`);
    }
  });

  it('paints the selected element and every multi-selected one in the selection colour', () => {
    const map = sectionCapHighlight(state(), 5, new Set([6, 7]))!;
    assert.deepEqual([...map.keys()].sort(), ['*:5', '*:6', '*:7']);
    for (const c of map.values()) assert.deepEqual(c, CAP_SELECTION_COLOR);
  });

  it('paints the hovered element, but selection wins when it is also selected', () => {
    const map = sectionCapHighlight(state({ hoverState: { entityId: 9 } }), 5, undefined)!;
    assert.deepEqual(map.get('*:9'), CAP_HOVER_COLOR);
    const both = sectionCapHighlight(state({ hoverState: { entityId: 5 } }), 5, undefined)!;
    assert.deepEqual(both.get('*:5'), CAP_SELECTION_COLOR);
  });

  it('scopes selection and hover to their model', () => {
    const map = sectionCapHighlight(state({ hoverState: { entityId: 9, modelIndex: 2 } }), 5, undefined, 1)!;
    assert.deepEqual([...map.keys()].sort(), ['1:5', '2:9']);
  });

  it('drops a scoped hover of an element that is selected unscoped, so selection wins', () => {
    const map = sectionCapHighlight(state({ hoverState: { entityId: 5, modelIndex: 2 } }), 5, undefined)!;
    assert.deepEqual([...map.keys()], ['*:5']);
    const viaSet = sectionCapHighlight(state({ hoverState: { entityId: 6, modelIndex: 2 } }), null, new Set([6]))!;
    assert.deepEqual([...viaSet.keys()], ['*:6']);
    const other = sectionCapHighlight(state({ hoverState: { entityId: 5, modelIndex: 2 } }), 5, undefined, 1)!;
    assert.deepEqual([...other.keys()].sort(), ['1:5', '2:5'], 'a different model is a different element');
  });

  it('ignores hover while hover highlight is off', () => {
    assert.equal(sectionCapHighlight(state({ hoverHighlightEnabled: false, hoverState: { entityId: 9 } }), null, undefined), null);
  });

  it('is null with nothing selected, and outside the section tool', () => {
    assert.equal(sectionCapHighlight(state(), null, new Set()), null);
    assert.equal(sectionCapHighlight(state({ activeTool: 'measure' }), 5, undefined), null);
  });
});

describe('capOverlayInput fill mode (#7950)', () => {
  const square = { outer: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], holes: [] };
  const cut = {
    cutPolygons: [
      { polygon: square, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true, sourceColor: [0.2, 0.4, 0.6, 0.5] as [number, number, number, number] },
      { polygon: square, entityId: 2, ifcType: 'IfcSlab', modelIndex: 0, isCut: true, color: [1, 0, 0, 0.5] as [number, number, number, number], sourceColor: [0, 1, 0, 1] as [number, number, number, number] },
      { polygon: square, entityId: 3, ifcType: 'IfcBeam', modelIndex: 0, isCut: true },
    ],
    layerBaseCutPolygons: [],
    lines: [],
  };

  it('uniform (default): single-material polygons carry no colour', () => {
    const { polygons } = capOverlayInput(cut, false);
    assert.equal(polygons[0].color, undefined);
    assert.deepEqual(polygons[1].color, [1, 0, 0, 0.5], 'uniform mode leaves layer colours as they were');
  });

  it('element: polygons keep their source colour, opaque; layer colour wins, also opaque; colourless stays uniform', () => {
    const { polygons } = capOverlayInput(cut, false, 'element');
    assert.deepEqual(polygons[0].color, [0.2, 0.4, 0.6, 1]);
    assert.deepEqual(polygons[1].color, [1, 0, 0, 1]);
    assert.equal(polygons[2].color, undefined);
  });

  it('carries modelIndex on base and layer polygons alike, so a model-scoped highlight reaches both', () => {
    const base = { polygon: square, entityId: 4, ifcType: 'IfcWall', modelIndex: 2, isCut: true };
    const { polygons } = capOverlayInput({ ...cut, cutPolygons: [{ ...base }], layerBaseCutPolygons: [base] }, false);
    assert.deepEqual(polygons.map((p) => p.modelIndex), [2, 2]);
  });
});
