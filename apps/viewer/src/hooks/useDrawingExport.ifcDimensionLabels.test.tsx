/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13078: an IfcAnnotation DIMENSION line exports with its length, in the project unit, in SVG and DXF.

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { GraphicOverrideEngine, parseDxf, DEFAULT_SECTION_CONFIG, type Drawing2D, type DrawingLine } from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import { createDrawingExport } from './useDrawingExport.js';
import { createExportDimensionGraphics } from './useExportDimensions.js';

/** Bonsai's IFC4 dimension (`ObjectType` DIMENSION) and a leader. */
async function parse(unit: '.MILLI.' | '$'): Promise<IfcDataStore> {
  const ifc = `ISO-10303-21;
HEADER; FILE_SCHEMA(('IFC4')); ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.);
#10=IFCANNOTATION('0Dim00000000000000001',$,'D1',$,'DIMENSION',$,$);
#11=IFCANNOTATION('0Ldr00000000000000001',$,'L1',$,'LEADER',$,$);
ENDSEC;
END-ISO-10303-21;`;
  return new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, { disableWorkerScan: true });
}

const annotationLine = (entityId: number, x1: number, y1: number, x2: number, y2: number): DrawingLine => ({
  line: { start: { x: x1, y: y1 }, end: { x: x2, y: y2 } },
  category: 'silhouette', visibility: 'visible', entityId, ifcType: 'IfcAnnotation', modelIndex: 0, depth: 0,
});

function drawing(lines: DrawingLine[]): Drawing2D {
  return {
    config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
    lines, cutPolygons: [], projectionPolygons: [],
    bounds: { min: { x: -1, y: -1 }, max: { x: 6, y: 3 } },
    stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: lines.length,
      polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  };
}

function exporter(store: IfcDataStore, lines: DrawingLine[], { showHiddenLines = true, modelCount = 0 } = {}) {
  const models = new Map(Array.from({ length: modelCount }, (_, i) => [`m${i}`, {}] as [string, never]));
  useViewerStore.setState({ models, dimensions2D: [], drawing2DPlane: { axis: 'down', position: 0, flipped: false } });
  return createDrawingExport({
    drawing: drawing(lines),
    displayOptions: { showHiddenLines, scale: 100, showScanSection: false, scanSectionOpacity: 1, scanSectionIncludeInExport: false },
    sectionPlane: { axis: 'down', position: 0, flipped: false },
    activePresetId: null, entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine([]),
    measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
    sheetEnabled: false, activeSheet: null, dxfUnderlays: [], ifcDataStore: store,
    coordinateInfo: { wasmRtcOffset: { x: 1000, y: 2000, z: 0 }, originShift: { x: 0, y: 0, z: 0 } } as never,
    scanSection: { points: [] },
  }, { t: ((key: string) => key) as never, dimensionGraphicsAt: createExportDimensionGraphics([]) });
}

async function svgTexts(store: IfcDataStore, lines: DrawingLine[]) {
  const svg = await exporter(store, lines).createSvgArtifact().blob.text();
  return [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(([, x, y, value]) => ({ x: Number(x), y: Number(y), value }));
}

async function dxfDimensionLayer(store: IfcDataStore, lines: DrawingLine[], options?: Parameters<typeof exporter>[2]) {
  const bytes = new Uint8Array(await exporter(store, lines, options).createDxfArtifact().blob.arrayBuffer());
  return parseDxf(new TextDecoder('windows-1252').decode(bytes)).entities.filter((e) => e.layer === 'IFC-DIMENSIONS');
}

const dimensionAndLeader = [annotationLine(10, 0, 0, 4.2624, 0), annotationLine(11, 0, 2, 1, 2)];

it('the SVG labels a DIMENSION line with its length in millimetres, at its midpoint, and not a leader (#13078)', async () => {
  const texts = await svgTexts(await parse('.MILLI.'), dimensionAndLeader);
  assert.deepEqual(texts.map((t) => t.value), ['4262']);
  assert.ok(Math.abs(texts[0].x - 2.1312) < 1e-3, `label x ${texts[0].x} is the midpoint`);
  assert.ok(Math.abs(texts[0].y) > 0.1, 'the label sits beside the line, not on it');
});

it('the DXF labels a DIMENSION line with TEXT only, at the same midpoint as the SVG (#13078)', async () => {
  const entities = await dxfDimensionLayer(await parse('.MILLI.'), dimensionAndLeader);
  assert.equal(entities.filter((e) => e.kind === 'line').length, 0, 'the line is the annotation\'s own, not redrawn');
  const labels = entities.filter((e) => e.kind === 'text');
  assert.equal(labels.length, 1);
  const [label] = labels;
  assert.ok(label.kind === 'text');
  assert.equal(label.text, '4262');
  assert.ok(Math.abs(label.x - 1002.1312) < 1e-3, `label x ${label.x} is the midpoint`);
});

it('the vector PDF writes the label as text (#13078)', async () => {
  const pdf = await (await exporter(await parse('.MILLI.'), dimensionAndLeader).createPdfArtifact(100)).blob.text();
  assert.match(pdf, /\(4262\) Tj/);
  assert.doesNotMatch(pdf, /\(1000\) Tj/);
});

it('the label is in the project length unit: metres print to the millimetre (#13078)', async () => {
  const texts = await svgTexts(await parse('$'), dimensionAndLeader);
  assert.deepEqual(texts.map((t) => t.value), ['4.262']);
});

it('a chained DIMENSION is labelled once per segment, a repeated segment once (#13078)', async () => {
  const store = await parse('.MILLI.');
  const entities = await dxfDimensionLayer(store, [annotationLine(10, 0, 0, 0, -1.5), annotationLine(10, 0, -1.5, 2, -1.5), annotationLine(10, 2, -1.5, 0, -1.5)]);
  const labels = entities.filter((e) => e.kind === 'text').map((e) => e.kind === 'text' ? e.text : '');
  assert.deepEqual(labels.sort(), ['1500', '2000']);
});

it('a drawing without DIMENSION annotations exports no dimension layer (#13078)', async () => {
  assert.equal((await dxfDimensionLayer(await parse('.MILLI.'), [annotationLine(11, 0, 2, 1, 2)])).length, 0);
  assert.deepEqual(await svgTexts(await parse('.MILLI.'), [annotationLine(11, 0, 2, 1, 2)]), []);
});

it('a DIMENSION line left out as hidden takes its label with it (#13078)', async () => {
  const hidden = { ...annotationLine(10, 0, 0, 4.2624, 0), visibility: 'hidden' as const };
  assert.equal((await dxfDimensionLayer(await parse('.MILLI.'), [hidden], { showHiddenLines: false })).length, 0);
  assert.equal((await dxfDimensionLayer(await parse('.MILLI.'), [hidden], { showHiddenLines: true })).length, 1);
});

it('with several models loaded, line ids are not resolved against one model\'s store (#13078)', async () => {
  assert.equal((await dxfDimensionLayer(await parse('.MILLI.'), dimensionAndLeader, { modelCount: 2 })).length, 0);
  assert.equal((await dxfDimensionLayer(await parse('.MILLI.'), dimensionAndLeader, { modelCount: 1 })).length, 1);
});

it('a server-parsed store is read from its ObjectType column, with no source bytes (#13078)', async () => {
  const parsed = await parse('.MILLI.');
  const server = { ...parsed, source: new Uint8Array(0), entities: { ...parsed.entities, getObjectType: (id: number) => (id === 10 ? 'DIMENSION' : '') } } as unknown as IfcDataStore;
  assert.deepEqual((await svgTexts(server, dimensionAndLeader)).map((t) => t.value), ['4262']);
});

it('exports dimension labels using the current ObjectType edit in both directions (PR #13115)', async () => {
  const store = await parse('.MILLI.');
  const view = new MutablePropertyView(null, 'legacy');
  const { mutationViews } = useViewerStore.getState();
  useViewerStore.setState({ mutationViews: new Map([['legacy', view]]) });
  try {
    assert.deepEqual((await svgTexts(store, dimensionAndLeader)).map((t) => t.value), ['4262']);
    view.setAttribute(11, 'ObjectType', 'DIMENSION');
    assert.deepEqual((await svgTexts(store, dimensionAndLeader)).map((t) => t.value), ['4262', '1000']);
    view.setAttribute(11, 'ObjectType', 'LEADER');
    view.setAttribute(10, 'ObjectType', 'LEADER');
    assert.deepEqual(await svgTexts(store, dimensionAndLeader), []);
  } finally {
    useViewerStore.setState({ mutationViews });
  }
});
