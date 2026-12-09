/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12572: the sheet's title block prints the project, the date and a drawing
 * title that names the storey of a plan, in the exported SVG (the REAL
 * `useDrawingExport` hook) and through the shared resolver the preview calls.
 * A field the user typed (`manual`) is never replaced.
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
import { restoreSheet } from '@/store/slices/sheetSlice.validation';
import { parseIfcBytes } from '@/test/georef-check-fixture.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import useDrawingExport from './useDrawingExport.js';

const FIXTURES = new URL('../../../../packages/georef-check/fixtures/', import.meta.url);
const fixtureText = (name: string) => readFileSync(new URL(`${name}.ifc`, FIXTURES), 'utf8');

const STOREYS = [
  '#30=IFCCARTESIANPOINT((0.,0.,0.));',
  '#31=IFCAXIS2PLACEMENT3D(#30,$,$);',
  '#32=IFCLOCALPLACEMENT(#11,#31);',
  "#33=IFCBUILDINGSTOREY('0Storey0000000000001',$,'Erdgeschoss',$,$,#32,$,$,.ELEMENT.,0.);",
  '#34=IFCCARTESIANPOINT((0.,0.,3000.));',
  '#35=IFCAXIS2PLACEMENT3D(#34,$,$);',
  '#36=IFCLOCALPLACEMENT(#11,#35);',
  "#37=IFCBUILDINGSTOREY('0Storey0000000000002',$,'Obergeschoss',$,$,#36,$,$,.ELEMENT.,3000.);",
  "#38=IFCRELAGGREGATES('0GeorefCheckRelAgg0002',$,$,$,#12,(#33,#37));",
].join('\n');
// A 0..6 m model: 30% is 1.8 m (Erdgeschoss), 90% is 5.4 m (Obergeschoss).
const BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 6, z: 8 } };

async function seed(text: string): Promise<void> {
  const store = await parseIfcBytes(new TextEncoder().encode(text));
  const model = { ...fixtureModel('m'), ifcDataStore: store, geometryResult: { coordinateInfo: { shiftedBounds: BOUNDS } } };
  useViewerStore.setState({ ...fixtureModels(model as never), anchorModelIdOverride: null });
}
const withStoreys = (name: string) => fixtureText(name).replace('ENDSEC;\nEND-ISO', `${STOREYS}\nENDSEC;\nEND-ISO`);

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

function buildSheet(edit: (fields: DrawingSheet['titleBlock']['fields']) => void = () => {}): DrawingSheet {
  const paper = PAPER_SIZE_REGISTRY.A3_LANDSCAPE;
  const frame = { style: 'professional' as const, ...FRAME_PRESETS.professional };
  const titleBlock = { ...TITLE_BLOCK_PRESETS.standard, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null };
  edit(titleBlock.fields);
  return {
    id: 'sheet', name: 'Sheet', paper, frame, titleBlock,
    scaleBar: { ...DEFAULT_SCALE_BAR }, scale: { name: '1:50', factor: 50, useCase: 'test' },
    northArrow: { ...DEFAULT_NORTH_ARROW }, viewportBounds: calculateViewportBounds(paper, frame, titleBlock), revisions: [],
  };
}

type Handlers = ReturnType<typeof useDrawingExport>;
type Axis = 'down' | 'front';

function Harness({ axis, position, sheet, onReady }: { axis: Axis; position: number; sheet: DrawingSheet; onReady: (h: Handlers) => void }): null {
  const handlers = useDrawingExport({
    drawing,
    displayOptions: { showHiddenLines: true, scale: 50, showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
    sectionPlane: { axis, position, flipped: false },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
    sheetEnabled: true, activeSheet: sheet,
    dxfUnderlays: [], ifcDataStore: null, coordinateInfo: undefined, scanSection: { points: [] },
  });
  onReady(handlers);
  return null;
}

/** The exported sheet SVG. */
async function exportedSvg(axis: Axis, position: number, sheet: DrawingSheet): Promise<string> {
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
      root.render(<Harness axis={axis} position={position} sheet={sheet} onReady={(h) => { handlers = h; }} />);
    });
    let blob: Blob | null = null;
    await act(async () => {
      handlers!.handleExportSVG();
      blob = await file;
    });
    return await (blob as unknown as Blob).text();
  } finally {
    URL.createObjectURL = originalCreate;
    if (root) await act(async () => { (root as Root).unmount(); });
    container.remove();
  }
}


/** The text the SVG prints for the title block field labelled `label` (the value follows its label). */
function printed(svg: string, label: string): string {
  const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  const at = texts.indexOf(label);
  assert.ok(at >= 0, `label ${label} printed`);
  return texts[at + 1] ?? '';
}
const field = (sheet: DrawingSheet, id: string) => sheet.titleBlock.fields.find((f) => f.id === id)!;

describe('the sheet title block states the project, the date and the drawing (#12572)', () => {
  afterEach(() => { useViewerStore.setState({ models: new Map() }); });

  it('a plan sheet exports the project name, today and the storey', async () => {
    await seed(withStoreys('no-georef'));
    const svg = await exportedSvg('down', 30, buildSheet());
    assert.equal(printed(svg, 'Project'), 'no-georef');
    assert.equal(printed(svg, 'Date'), new Date().toLocaleDateString());
    assert.equal(printed(svg, 'Drawing Title'), 'Erdgeschoss');
    assert.ok(!/undefined|NaN|\[object/.test(svg));
  });

  it('the plan at the upper storey names that storey', async () => {
    await seed(withStoreys('no-georef'));
    assert.equal(printed(await exportedSvg('down', 90, buildSheet()), 'Drawing Title'), 'Obergeschoss');
  });

  it('switching the drawing to a section re-titles an auto title', async () => {
    await seed(withStoreys('no-georef'));
    const sheet = buildSheet();
    assert.equal(printed(await exportedSvg('down', 30, sheet), 'Drawing Title'), 'Erdgeschoss');
    assert.equal(printed(await exportedSvg('front', 50, sheet), 'Drawing Title'), 'Section');
  });

  it('a title the user typed survives a drawing change and the export', async () => {
    await seed(withStoreys('no-georef'));
    const sheet = buildSheet((fields) => { Object.assign(fields.find((f) => f.id === 'drawing-title')!, { value: 'Details', manual: true }); });
    assert.equal(printed(await exportedSvg('down', 30, sheet), 'Drawing Title'), 'Details');
    assert.equal(printed(await exportedSvg('front', 50, sheet), 'Drawing Title'), 'Details');
    assert.equal(field(sheet, 'drawing-title').value, 'Details');
  });

  it('typing through updateTitleBlockField marks the field manual, and the typed project wins', async () => {
    await seed(withStoreys('no-georef'));
    useViewerStore.setState({ activeSheet: buildSheet() });
    useViewerStore.getState().updateTitleBlockField('project-name', 'My Project');
    const sheet = useViewerStore.getState().activeSheet!;
    assert.equal(field(sheet, 'project-name').manual, true);
    assert.equal(printed(await exportedSvg('down', 30, sheet), 'Project'), 'My Project');
  });

  it('a model without a project name prints no "undefined"', async () => {
    await seed(withStoreys('no-georef').replace("'no-georef',$,$,$,$,(#3),#7", '$,$,$,$,$,(#3),#7'));
    const svg = await exportedSvg('down', 30, buildSheet());
    assert.equal(printed(svg, 'Project'), '');
    assert.ok(!/undefined|NaN|\[object/.test(svg));
  });

  it('a blank project Name falls back to the LongName', async () => {
    await seed(withStoreys('no-georef').replace("'no-georef',$,$,$,$,(#3),#7", "'   ',$,$,'Building A',$,(#3),#7"));
    assert.equal(printed(await exportedSvg('down', 30, buildSheet()), 'Project'), 'Building A');
  });

  it('a model without a project name clears an earlier auto name instead of keeping it', async () => {
    await seed(withStoreys('no-georef').replace("'no-georef',$,$,$,$,(#3),#7", '$,$,$,$,$,(#3),#7'));
    const sheet = buildSheet((fields) => { Object.assign(fields.find((f) => f.id === 'project-name')!, { value: 'Earlier Project', manual: false }); });
    assert.equal(printed(await exportedSvg('down', 30, sheet), 'Project'), '');
  });

  it('a plan with no storey in the model is titled Floor Plan', async () => {
    await seed(fixtureText('no-georef'));
    assert.equal(printed(await exportedSvg('down', 30, buildSheet()), 'Drawing Title'), 'Floor Plan');
  });

  it('a sheet saved before the flag, holding typed text, keeps it', async () => {
    await seed(withStoreys('no-georef'));
    const sheet = buildSheet((fields) => {
      const project = fields.find((f) => f.id === 'project-name')!;
      project.value = 'Legacy typed';
      delete project.manual;
    });
    assert.equal(printed(await exportedSvg('down', 30, sheet), 'Project'), 'Legacy typed');
  });

  it('keeps a legacy blank project on restore while new sheets still auto-fill', async () => {
    await seed(withStoreys('no-georef'));
    const saved = buildSheet((fields) => { delete fields.find((f) => f.id === 'project-name')!.manual; });
    const restored = restoreSheet(JSON.parse(JSON.stringify(saved)))!;
    assert.equal(field(restored, 'project-name').manual, true);
    assert.equal(printed(await exportedSvg('down', 30, restored), 'Project'), '');

    const fresh = restoreSheet(JSON.parse(JSON.stringify(buildSheet())))!;
    assert.equal(printed(await exportedSvg('down', 30, fresh), 'Project'), 'no-georef');
  });

  it('a sheet saved with the old default Drawing Title names the storey of a plan once restored', async () => {
    await seed(withStoreys('no-georef'));
    const saved = buildSheet((fields) => {
      const title = fields.find((f) => f.id === 'drawing-title')!;
      Object.assign(title, { value: 'Section', autoPopulate: false });
      delete title.manual;
      delete title.autoPopulateSource;
    });
    const restored = restoreSheet(JSON.parse(JSON.stringify(saved)))!;
    assert.equal(printed(await exportedSvg('down', 30, restored), 'Drawing Title'), 'Erdgeschoss');
    assert.equal(printed(await exportedSvg('front', 50, restored), 'Drawing Title'), 'Section');
    // Text that is not the old default is the user's and survives the restore.
    const typed = buildSheet((fields) => {
      const title = fields.find((f) => f.id === 'drawing-title')!;
      Object.assign(title, { value: 'Details', autoPopulate: false });
      delete title.manual;
      delete title.autoPopulateSource;
    });
    assert.equal(printed(await exportedSvg('down', 30, restoreSheet(JSON.parse(JSON.stringify(typed)))!), 'Drawing Title'), 'Details');
  });

  it('a hidden model\'s storeys do not title the cut', async () => {
    const visible = await parseIfcBytes(new TextEncoder().encode(withStoreys('no-georef')));
    const hiddenText = withStoreys('no-georef').replaceAll('Erdgeschoss', 'HiddenLow').replaceAll('Obergeschoss', 'HiddenHigh').replaceAll('3000', '4000');
    const hidden = await parseIfcBytes(new TextEncoder().encode(hiddenText));
    const visibleFrame = { geometryResult: { coordinateInfo: { shiftedBounds: BOUNDS } } };
    const hiddenBounds = { ...BOUNDS, max: { ...BOUNDS.max, y: 60 } };
    const hiddenFrame = { geometryResult: { coordinateInfo: { shiftedBounds: hiddenBounds } } };
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: visible, ...visibleFrame } as never, { ...fixtureModel('h'), ifcDataStore: hidden, visible: false, ...hiddenFrame } as never),
      anchorModelIdOverride: null,
    });
    // 85% of 0..6 m is 5.1 m: the hidden model's 4 m floor is nearest, the visible 3 m floor is the one on screen.
    assert.equal(printed(await exportedSvg('down', 85, buildSheet()), 'Drawing Title'), 'Obergeschoss');
    // 30% is 1.8 m in the visible model and would be 18 m if the hidden bounds entered the range.
    assert.equal(printed(await exportedSvg('down', 30, buildSheet()), 'Drawing Title'), 'Erdgeschoss');
  });
});
