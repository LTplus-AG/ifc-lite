/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12571: the sheet's north arrow follows the model's TrueNorth. The REAL
 * `useDrawingExport` hook exports a plan sheet of a model whose
 * IfcGeometricRepresentationContext carries TrueNorth (0.766044, 0.642788)
 * (AC20-FZK-Haus' value), and the SVG's `title-block-north-arrow` must carry
 * `rotate(50...)`: clockwise from sheet-up.
 */

import '@/test/setup-dom.js';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  GraphicOverrideEngine,
  PAPER_SIZE_REGISTRY,
  FRAME_PRESETS,
  TITLE_BLOCK_PRESETS,
  DEFAULT_TITLE_BLOCK_FIELDS,
  DEFAULT_SCALE_BAR,
  DEFAULT_NORTH_ARROW,
  DEFAULT_SECTION_CONFIG,
  calculateViewportBounds,
  type Drawing2D,
  type DrawingSheet,
} from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { parseIfcBytes } from '@/test/georef-check-fixture.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import useDrawingExport from './useDrawingExport.js';

const FIXTURES = new URL('../../../../packages/georef-check/fixtures/', import.meta.url);
const fixtureText = (name: string) => readFileSync(new URL(`${name}.ifc`, FIXTURES), 'utf8');

const NORTH_LINE = /#3=IFCDIRECTION\(\([^)]*\)\);/;
const FZK_NORTH = '#3=IFCDIRECTION((0.766044,0.642788));';

async function seed(text: string): Promise<void> {
  const store = await parseIfcBytes(new TextEncoder().encode(text));
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), anchorModelIdOverride: null });
}

const drawing: Drawing2D = {
  config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 50 },
  lines: [{
    line: { start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
    category: 'projection', visibility: 'visible', entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0,
  }],
  cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 0, y: -1 }, max: { x: 4, y: 2 } },
  stats: {
    cutLineCount: 0, projectionLineCount: 1, hiddenLineCount: 0, silhouetteLineCount: 0,
    polygonCount: 0, totalTriangles: 0, processingTimeMs: 0,
  },
};

function buildSheet(northArrow = { ...DEFAULT_NORTH_ARROW }): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  return {
    id: 'sheet', name: 'Sheet', paper, frame, titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR }, scale: { name: '1:50', factor: 50, useCase: 'test' },
    northArrow, viewportBounds: calculateViewportBounds(paper, frame, titleBlock), revisions: [],
  };
}

type Handlers = ReturnType<typeof useDrawingExport>;
type Axis = 'down' | 'front';

function Harness({ axis, sheet, custom, onReady }: { axis: Axis; sheet: DrawingSheet; custom: boolean; onReady: (h: Handlers) => void }): null {
  const handlers = useDrawingExport({
    drawing,
    displayOptions: { showHiddenLines: true, scale: 50, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
    sectionPlane: { axis, position: 50, flipped: false, ...(custom ? { custom: { origin: [0, 0, 0] } } : {}) },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
    sheetEnabled: true, activeSheet: sheet,
    dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined, scanSection: { points: [] },
  });
  onReady(handlers);
  return null;
}

/** The `rotate(...)` of the exported sheet SVG's north arrow. */
async function exportedRotation(axis: Axis, sheet: DrawingSheet, custom = false): Promise<string> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  let handlers: Handlers | null = null;
  const originalCreate = URL.createObjectURL;
  let resolveBlob!: (blob: Blob) => void;
  const file = new Promise<Blob>((resolve) => { resolveBlob = resolve; });
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    if (obj instanceof Blob && obj.type === 'image/svg+xml') resolveBlob(obj);
    return originalCreate.call(URL, obj);
  };
  try {
    await act(async () => {
      root = createRoot(container);
      root.render(<Harness axis={axis} sheet={sheet} custom={custom} onReady={(h) => { handlers = h; }} />);
    });
    let blob: Blob | null = null;
    await act(async () => {
      handlers!.handleExportSVG();
      blob = await file;
    });
    const svg = await (blob as unknown as Blob).text();
    const group = svg.slice(svg.indexOf('id="title-block-north-arrow"'));
    return group.match(/rotate\(([^)]*)\)/)![1];
  } finally {
    URL.createObjectURL = originalCreate;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}

describe('the sheet north arrow follows the model TrueNorth (#12571)', () => {
  afterEach(() => {
    useViewerStore.setState({ models: new Map(), anchorModelIdOverride: null, modelPlacement: emptyPlacementState() });
  });

  it('exported plan SVG: TrueNorth (0.766044, 0.642788) prints rotate(50) clockwise', async () => {
    await seed(fixtureText('clean-lv95-rotated').replace(NORTH_LINE, FZK_NORTH));
    assert.equal(Number(await exportedRotation('down', buildSheet())).toFixed(1), '50.0');
  });

  it('exported plan SVG: a model without TrueNorth prints rotate(0)', async () => {
    await seed(fixtureText('no-georef'));
    assert.equal(await exportedRotation('down', buildSheet()), '0');
  });

  it('exported plan SVG: the anchor model heading rotates automatic north', async () => {
    await seed(fixtureText('clean-lv95-rotated').replace(NORTH_LINE, FZK_NORTH));
    const anchor = useViewerStore.getState().models.get('m')!;
    useViewerStore.setState({
      ...fixtureModels(fixtureModel('other'), anchor),
      anchorModelIdOverride: 'm',
      modelPlacement: {
        ...emptyPlacementState(),
        placements: new Map([['m', {
          translation: [10, 20, 30], rotation: { angle: Math.PI / 2, pivot: [4, 5, 6] }, locked: false,
        }]]),
      },
    });
    assert.equal(Number(await exportedRotation('down', buildSheet())).toFixed(1), '-40.0');
    assert.equal(await exportedRotation('down', buildSheet({ ...DEFAULT_NORTH_ARROW, rotationManual: true })), '0');
  });

  it('exported plan SVG: the context WorldCoordinateSystem does not turn it again', async () => {
    const text = fixtureText('clean-lv95-rotated')
      .replace(NORTH_LINE, FZK_NORTH)
      .replace('#2=IFCAXIS2PLACEMENT3D(#1,$,$);', '#2=IFCAXIS2PLACEMENT3D(#1,$,#900);\n#900=IFCDIRECTION((0.,1.,0.));');
    assert.ok(text.includes('#900='), 'the fixture edit applied');
    await seed(text);
    assert.equal(Number(await exportedRotation('down', buildSheet())).toFixed(1), '50.0');
  });

  it('exported section SVG keeps the stored arrow', async () => {
    await seed(fixtureText('clean-lv95-rotated').replace(NORTH_LINE, FZK_NORTH));
    assert.equal(await exportedRotation('front', buildSheet()), '0');
  });

  it('exported plan SVG: a rotation the user set is kept', async () => {
    await seed(fixtureText('clean-lv95-rotated').replace(NORTH_LINE, FZK_NORTH));
    assert.equal(await exportedRotation('down', buildSheet({ ...DEFAULT_NORTH_ARROW, rotation: 12, rotationManual: true })), '12');
  });

  it("exported custom-plane SVG: a custom cut that carries axis 'down' is a section and keeps the stored arrow", async () => {
    await seed(fixtureText('clean-lv95-rotated').replace(NORTH_LINE, FZK_NORTH));
    assert.equal(await exportedRotation('down', buildSheet(), true), '0');
  });
});
