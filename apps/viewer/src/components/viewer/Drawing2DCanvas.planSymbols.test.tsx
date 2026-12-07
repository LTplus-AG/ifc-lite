/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Graphic overrides apply to plan symbols (door swings and window frames) in
 * both sheet mode and direct mode of `Drawing2DCanvas` (#12672), while
 * unmatched symbols keep the mode's default ink colour.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser } from '@ifc-lite/parser';
import {
  GraphicOverrideEngine,
  andCriteria,
  ifcTypeCriterion,
  propertyCriterion,
  PAPER_SIZE_REGISTRY,
  FRAME_PRESETS,
  TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS,
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW,
  calculateViewportBounds,
  type Drawing2D,
  type DrawingSheet,
  type PlanSymbol,
} from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import { Drawing2DCanvas } from './Drawing2DCanvas.js';
import { resolveDrawingPaperTheme } from './drawing/paper-theme.js';

installLayout();

function sheetFixture(): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  return {
    id: 'fixture', name: 'fixture', paper, frame, titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR, visible: false },
    scale: { name: '1:100', factor: 100, useCase: '' },
    northArrow: { ...DEFAULT_NORTH_ARROW, style: 'none' },
    viewportBounds: calculateViewportBounds(paper, frame, titleBlock),
    revisions: [],
  };
}

const DOOR_SYMBOL: PlanSymbol = {
  kind: 'door', entityId: 10, ifcType: 'IfcDoor', modelIndex: 0,
  lines: [{ start: { x: 0, y: 0 }, end: { x: 0.9, y: 0 } }],
  symbol: { type: 'door-swing', position: { x: 0, y: 0 }, rotation: 0, scale: 1, parameters: {} },
};

const WINDOW_SYMBOL: PlanSymbol = {
  kind: 'window', entityId: 11, ifcType: 'IfcWindow', modelIndex: 0,
  lines: [{ start: { x: 2, y: 0 }, end: { x: 3, y: 0 } }],
  symbol: { type: 'window-frame', position: { x: 2.5, y: 0 }, rotation: 0, scale: 1, parameters: {} },
};

const DRAWING: Drawing2D = {
  config: { plane: { axis: 'y', position: 1.2, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
  lines: [],
  cutPolygons: [],
  projectionPolygons: [],
  planSymbols: [DOOR_SYMBOL, WINDOW_SYMBOL],
  bounds: { min: { x: 0, y: 0 }, max: { x: 4, y: 2 } },
  stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
};

const RED_DOORS = new GraphicOverrideEngine([{
  id: 'red-doors', name: 'Red doors', enabled: true, priority: 10,
  criteria: { type: 'ifcType', ifcTypes: ['IfcDoor'] },
  style: { strokeColor: '#cc0000' },
}]);

const mounted: Array<{ root: Root; container: HTMLElement }> = [];

function strokedCalls(options: { sheetEnabled: boolean; dark?: boolean; overrideEngine?: GraphicOverrideEngine }): Array<{ color: string; lineWidth: number }> {
  const strokes: Array<{ color: string; lineWidth: number }> = [];
  let currentColor = '';
  let currentWidth = 0;
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'canvas') return { width: 800, height: 600 };
      if (prop === 'measureText') return () => ({ width: 0 });
      if (prop === 'stroke') return () => { strokes.push({ color: currentColor, lineWidth: currentWidth }); };
      return () => undefined;
    },
    set(_t, prop, value) {
      if (prop === 'strokeStyle') currentColor = String(value);
      if (prop === 'lineWidth') currentWidth = Number(value);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;

  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = ((kind: string) =>
    kind === '2d' ? ctx : null) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  try {
    act(() => {
      root.render(
        <Drawing2DCanvas
          drawing={DRAWING}
          transform={{ x: 0, y: 0, scale: 10 }}
          showHiddenLines={false}
          overrideEngine={options.overrideEngine ?? RED_DOORS}
          overridesEnabled={true}
          entityColorMap={new Map()}
          useIfcMaterials={false}
          sectionAxis="down"
          sheetEnabled={options.sheetEnabled}
          activeSheet={options.sheetEnabled ? sheetFixture() : null}
          paperTheme={resolveDrawingPaperTheme(options.dark ? 'dark' : 'light', false)}
        />,
      );
    });
    return strokes;
  } finally {
    HTMLCanvasElement.prototype.getContext = original;
  }
}

const strokedColors = (options: { sheetEnabled: boolean; dark?: boolean; overrideEngine?: GraphicOverrideEngine }): string[] =>
  strokedCalls(options).map((s) => s.color);

afterEach(() => {
  useViewerStore.getState().setIfcDataStore(null);
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

const FIRE_DOOR_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10= IFCDOOR('DOOR000000000000000001',$,'D1',$,$,$,$,'D01',2.1,0.9,$,$,$);
#20= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('T30'),$);
#21= IFCPROPERTYSET('PSET000000000000000001',$,'Pset_DoorCommon',$,(#20));
#22= IFCRELDEFINESBYPROPERTIES('REL0000000000000000001',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;
`;

describe('Drawing2DCanvas plan symbol graphic overrides (#12672)', () => {
  it('applies override stroke colour in direct mode and preserves dark-theme ink for unmatched symbols', () => {
    const strokes = strokedColors({ sheetEnabled: false, dark: true });
    assert.deepEqual(strokes, ['#cc0000', '#c0caf5']);
  });

  it('applies override stroke colour in sheet mode and preserves black ink for unmatched symbols', () => {
    const strokes = strokedColors({ sheetEnabled: true });
    const tail = strokes.slice(-2);
    assert.deepEqual(tail, ['#cc0000', '#000000']);
  });

  it('resolves element properties for planSymbols without cutPolygons on live canvas (#12672)', async () => {
    const bytes = new TextEncoder().encode(FIRE_DOOR_IFC);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    useViewerStore.getState().setIfcDataStore(store);
    const fireDoorEngine = new GraphicOverrideEngine([{
      id: 'fire-door', name: 'Fire Door', enabled: true, priority: 20,
      criteria: andCriteria(ifcTypeCriterion(['IfcDoor']), propertyCriterion('FireRating', 'exists')),
      style: { strokeColor: '#cc0000' },
    }]);
    const strokes = strokedColors({ sheetEnabled: false, dark: false, overrideEngine: fireDoorEngine });
    assert.deepEqual(strokes, ['#cc0000', '#1f2335']);
  });

  it('preserves lineWeight overrides on replacement symbols in both direct and sheet mode (#12672)', () => {
    const thickDoors = new GraphicOverrideEngine([{
      id: 'thick-doors', name: 'Thick doors', enabled: true, priority: 10,
      criteria: { type: 'ifcType', ifcTypes: ['IfcDoor'] },
      style: { strokeColor: '#cc0000', lineWeight: 2 },
    }]);
    const direct = strokedCalls({ sheetEnabled: false, dark: false, overrideEngine: thickDoors });
    assert.equal(direct.length, 2);
    assert.equal(direct[0].color, '#cc0000');
    assert.ok(Math.abs(direct[0].lineWidth - 2 / 10) < 1e-9, `direct door lineWidth expected 0.2, got ${direct[0].lineWidth}`);
    assert.ok(Math.abs(direct[1].lineWidth - 0.25 / 10) < 1e-9, `direct window lineWidth expected 0.025, got ${direct[1].lineWidth}`);

    const sheet = strokedCalls({ sheetEnabled: true, overrideEngine: thickDoors }).slice(-2);
    assert.equal(sheet[0].color, '#cc0000');
    assert.equal(sheet[1].color, '#000000');
    assert.ok(sheet[0].lineWidth > sheet[1].lineWidth * 2, `sheet door lineWidth (${sheet[0].lineWidth}) must honor lineWeight: 2 over default 0.25 (${sheet[1].lineWidth})`);
  });
});
