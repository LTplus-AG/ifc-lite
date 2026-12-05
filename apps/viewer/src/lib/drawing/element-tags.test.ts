/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { resolveElementTagLabel, resolveElementTagAnchor } from './element-tags.js';

const initial = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initial, true));
const tag = (entityId: number) => ({ id: `tag-${entityId}`, modelId: 'm', entityId,
  anchor: { x: 0, y: 0 }, offset: { x: 0.2, y: 0.3 }, template: 'auto' as const });

async function fixture() {
  const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCDOOR('0Door00000000000000010',$,'Entrance',$,$,$,$,$,2.1,0.9,$,$,$);
#11=IFCWINDOW('0Window000000000000011',$,'Window',$,$,$,$,'W-01',1.2,1.0,$,$,$);
#20=IFCSPACE('0Space0000000000000020',$,'Office',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYAREA('NetFloorArea',$,$,19.2,$);
#22=IFCELEMENTQUANTITY('0Quantity0000000000022',$,'Qto_SpaceBaseQuantities',$,$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000023',$,$,$,(#20),#22);
#30=IFCSPACE('0Space0000000000000030',$,'4',$,$,$,$,'Schlafzimmer',.ELEMENT.,.INTERNAL.,$);
#31=IFCSPACE('0Space0000000000000031',$,'Hall',$,$,$,$,'Hall',.ELEMENT.,.INTERNAL.,$);
#32=IFCSPACE('0Space0000000000000032',$,$,$,$,$,$,'Küche',.ELEMENT.,.INTERNAL.,$);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]) });
  return { store, view };
}

it('#9296 tags read door/window marks and space Name with net floor area', async () => {
  await fixture();
  assert.equal(resolveElementTagLabel(tag(10)), 'Entrance');
  assert.equal(resolveElementTagLabel(tag(11)), 'W-01');
  assert.equal(resolveElementTagLabel(tag(20)), 'Office · ≈ 19.2 m²');
});

it('#12582 a space tag shows number and room name, once when they are equal', async () => {
  await fixture();
  assert.equal(resolveElementTagLabel(tag(30)), '4 Schlafzimmer');
  assert.equal(resolveElementTagLabel(tag(31)), 'Hall');
  assert.equal(resolveElementTagLabel(tag(32)), 'Küche');
});

it('#9296 labels follow current property edits and deletion', async () => {
  const { view } = await fixture();
  view.setAttribute(10, 'Name', 'Renamed <door>');
  assert.equal(resolveElementTagLabel(tag(10)), 'Renamed <door>');
  view.setAttribute(10, 'Tag', 'D-01');
  assert.equal(resolveElementTagLabel(tag(10)), 'D-01');
  view.deleteEntity(10);
  assert.equal(resolveElementTagLabel(tag(10)), null);
});

it('#9296 anchors follow regenerated entity polygons and preserve the user offset', () => {
  const polygon = (x: number) => ({ polygon: { outer: [{x,y:0},{x:x+2,y:0},{x:x+2,y:2},{x,y:2}], holes: [] },
    entityId: 10, modelIndex: 0, ifcType: 'IfcDoor', isCut: true });
  // A drawing fragment suffices: the invariant depends only on its polygon collections.
  assert.deepEqual(resolveElementTagAnchor(tag(10), [polygon(0)], 10), { x: 1.2, y: 1.3 });
  assert.deepEqual(resolveElementTagAnchor(tag(10), [polygon(5)], 10), { x: 6.2, y: 1.3 });
});

it('#9296 drawing and sheet SVG downloads contain escaped, live entity tags', async () => {
  const { view } = await fixture();
  const { createElement, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { default: useDrawingExport } = await import('@/hooks/useDrawingExport.js');
  const { GraphicOverrideEngine } = await import('@ifc-lite/drawing-2d');
  useViewerStore.setState({ tagAnnotations2D: [tag(10), tag(20)] });
  view.setAttribute(10, 'Name', 'Entry <A>');
  const drawing: import('@ifc-lite/drawing-2d').Drawing2D = {
    config: { plane: { axis: 'z', position: 1, flipped: false }, projectionDepth: 10, includeHiddenLines: true, creaseAngle: 30, scale: 50 },
    lines: [], cutPolygons: [], projectionPolygons: [], bounds: { min: { x: 0, y: 0 }, max: { x: 5, y: 4 } },
    stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  };
  let sheetEnabled = false;
  const { createDefaultSheet } = await import('@/store/slices/sheetSlice.js');
  const activeSheet = createDefaultSheet();
  let save: (() => void) | undefined;
  function Harness() {
    save = useDrawingExport({ drawing, displayOptions: { showHiddenLines: true, scale: 50,
      showScanSection: false, scanSectionOpacity: 0, scanSectionIncludeInExport: false },
      sectionPlane: { axis: 'down', position: 1, flipped: false }, activePresetId: null,
      entityColorMap: new Map(), overridesEnabled: false, overrideEngine: new GraphicOverrideEngine(),
      measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
      sheetEnabled, activeSheet, dxfUnderlays: [], ifcDataStore: null,
      coordinateInfo: undefined, scanSection: { points: [] } }).handleExportSVG;
    return null;
  }
  const original = URL.createObjectURL;
  let blob: Blob | undefined;
  URL.createObjectURL = value => { if (value instanceof Blob) blob = value; return 'blob:tag-test'; };
  const node = document.createElement('div'); document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { save!(); });
    assert.ok(blob, 'the real download was emitted');
    const doc = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml');
    assert.equal(doc.querySelector('parsererror'), null);
    assert.match(doc.querySelector('#element-tags')?.textContent ?? '', /Entry <A>/);
    assert.match(doc.querySelector('#element-tags')?.textContent ?? '', /19\.2 m²/);
    view.setAttribute(10, 'Name', 'Renamed entry');
    await act(async () => { save!(); });
    assert.match(await blob.text(), /Renamed entry/);
    sheetEnabled = true;
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { save!(); });
    const sheet = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml');
    assert.equal(sheet.querySelector('parsererror'), null);
    assert.match(sheet.querySelector('#drawing-content #element-tags')?.textContent ?? '', /Renamed entry/);
    assert.match(sheet.querySelector('#element-tags')?.textContent ?? '', /19\.2 m²/);
  } finally {
    URL.createObjectURL = original;
    await act(async () => root.unmount()); node.remove();
  }
});

it('#9296 DXF exports real TEXT entities and scaled PDF writes the live labels', async () => {
  await fixture();
  const { exportToDXF, parseDxf, DEFAULT_SECTION_CONFIG } = await import('@ifc-lite/drawing-2d');
  const { elementTagsDxf, drawElementTagsPdf } = await import('./element-tag-export.js');
  const { resolvedElementTags } = await import('./element-tags.js');
  const { jsPDF } = await import('jspdf');
  useViewerStore.setState({ tagAnnotations2D: [tag(10), tag(20)] });
  const drawing: import('@ifc-lite/drawing-2d').Drawing2D = {
    config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'z', position: 1, flipped: false } }, lines: [], cutPolygons: [], projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 5, y: 4 } },
    stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  };
  const document = parseDxf(exportToDXF(drawing, { underlays: [elementTagsDxf(drawing, 0.175)] }));
  const texts = document.entities.filter(entity => entity.kind === 'text');
  assert.equal(texts.length, 2);
  assert.ok(texts.some(entity => entity.text === 'Entrance'));
  assert.ok(texts.some(entity => /Office.*19\.2/.test(entity.text)));
  // Each tag sits on its anchor, mapped like the drawing's own points, on a section and on a plan (#12563).
  const anchors = resolvedElementTags(drawing).map(t => t.position);
  for (const axis of ['z', 'y'] as const) {
    const onPlane = { ...drawing, config: { ...drawing.config, plane: { axis, position: 1, flipped: false } } };
    const entities = parseDxf(exportToDXF(onPlane, { underlays: [elementTagsDxf(onPlane, 0.175)],
      polylineLayers: [{ name: 'ANCHORS', color: '#000', closed: false, polylines: [anchors] }] })).entities;
    const at = entities.flatMap(e => e.kind === 'text' ? [[e.x, e.y]] : []);
    const want = entities.flatMap(e => e.kind === 'polyline' ? e.vertices.map(v => [v.x, v.y]) : []);
    assert.deepEqual(at, want, `tags on their anchors, plane ${axis}`);
  }
  const pdf = new jsPDF();
  drawElementTagsPdf(pdf, resolvedElementTags(drawing), (x, y) => ({ x: x*20+10, y: y*20+10 }));
  const output = pdf.output();
  assert.match(output, /Entrance/);
  assert.match(output, /19\.2/);
});

it('#9296 a space tag refreshes the edited net floor area', async () => {
  const { view } = await fixture();
  const { QuantityType } = await import('@ifc-lite/data');
  assert.equal(resolveElementTagLabel(tag(20)), 'Office · ≈ 19.2 m²');
  view.setQuantity(20, 'Qto_SpaceBaseQuantities', 'NetFloorArea', 21.5, QuantityType.Area);
  assert.equal(resolveElementTagLabel(tag(20)), 'Office · ≈ 21.5 m²');
});

it('#9296 the cut centroid wins over projection fragments of the same element', () => {
  const polygon = (x: number, isCut: boolean) => ({ polygon: { outer: [{x,y:0},{x:x+2,y:0},{x:x+2,y:2},{x,y:2}], holes: [] },
    entityId: 10, modelIndex: 0, ifcType: 'IfcDoor', isCut });
  assert.deepEqual(resolveElementTagAnchor(tag(10), [polygon(0,true), polygon(10,false)], 10), { x: 1.2, y: 1.3 });
});

/** Length in metres; AREAUNIT the conversion-based square foot (0.09290304 m²), as Revit-style exports declare it. */
const SQUARE_FOOT_UNITS = `#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCONVERSIONBASEDUNIT(#5,.AREAUNIT.,'square foot',#6);
#5=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#6=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#7);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`;

/** A space whose NetFloorArea is authored in the model's own units (the value is NOT pre-converted to SI). */
async function unitFixture(units: string, area: string, unitsRef = '#2', quantityUnit = '$') {
  const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,${unitsRef});
${units}
#20=IFCSPACE('0Space0000000000000020',$,'Office',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYAREA('NetFloorArea',$,${quantityUnit},${area},$);
#22=IFCELEMENTQUANTITY('0Quantity0000000000022',$,'Qto_SpaceBaseQuantities',$,$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000023',$,$,$,(#20),#22);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]) });
}

const unitFixtureUndeclared = (area: string) => unitFixture('', area, '$');

it('#11456 a space tag omits project-unit area after UnitsInContext is cleared', async () => {
  await unitFixture(SQUARE_FOOT_UNITS, '1076.39');
  assert.match(resolveElementTagLabel(tag(20)) ?? '', /1076\.39 square foot/i);
  const view = useViewerStore.getState().mutationViews.get('m')!;
  view.setPositionalAttribute(1, 8, null);
  assert.equal(resolveElementTagLabel(tag(20)), 'Office');
});


it('space tag area carries the file\'s declared AREAUNIT, not a hard-coded m\u00b2', async () => {
  await unitFixture(SQUARE_FOOT_UNITS, '1076.39');
  const label = resolveElementTagLabel(tag(20));
  assert.ok(label && !label.endsWith(' m\u00b2'), `label must not claim m\u00b2 for a square-foot value: ${label}`);
  assert.match(label ?? '', /1076\.39 (sq ?ft|ft\u00b2|square foot)/i);
  useViewerStore.setState({ mutationViews: new Map() });
  assert.equal(resolveElementTagLabel(tag(20)), label);
});

it('space tag area keeps m\u00b2 in a millimetre-length model whose AREAUNIT is SI square metre', async () => {
  await unitFixture(`#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`, '12000000');
  // Control: the label follows AREAUNIT, not LENGTHUNIT.
  assert.equal(resolveElementTagLabel(tag(20)), 'Office · ≈ 12000000 m²');
});

it('space tag area keeps m\u00b2 when the project declares no unit assignment (IFC4 UnitsInContext is optional)', async () => {
  await unitFixtureUndeclared('12.5');
  assert.equal(resolveElementTagLabel(tag(20)), 'Office \u00b7 \u2248 12.5 m\u00b2');
  useViewerStore.setState({ mutationViews: new Map() });
  assert.equal(resolveElementTagLabel(tag(20)), 'Office \u00b7 \u2248 12.5 m\u00b2');
});

it('space tag area is omitted when the declared unit assignment is unreadable', async () => {
  await unitFixture(`#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCONVERSIONBASEDUNIT(#9,.AREAUNIT.,'broken',#9);
#9=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);`, '12.5');
  assert.equal(resolveElementTagLabel(tag(20)), 'Office');
  useViewerStore.setState({ mutationViews: new Map() });
  assert.equal(resolveElementTagLabel(tag(20)), 'Office');
});


it('#11456 space tag area follows the quantity\'s own Unit over the project AREAUNIT', async () => {
  // Project area unit is square metre; the quantity itself declares square foot.
  // Same square-foot unit #4, but the assignment lists the SI square metre #8 as AREAUNIT.
  await unitFixture(`${SQUARE_FOOT_UNITS.replace('(#3,#4)', '(#3,#8)')}
#8=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`, '1076.39', '#2', '#4');
  const label = resolveElementTagLabel(tag(20));
  assert.ok(label && !label.endsWith(' m\u00b2'), `label must follow the quantity's square-foot Unit: ${label}`);
  assert.match(label ?? '', /1076\.39 (sq ?ft|ft\u00b2|square foot)/i);
});

it('#11456 SVG, DXF and PDF exports print the square-foot space tag label', async () => {
  await unitFixture(SQUARE_FOOT_UNITS, '1076.39');
  const { exportToDXF, parseDxf, DEFAULT_SECTION_CONFIG } = await import('@ifc-lite/drawing-2d');
  const { elementTagsDxf, drawElementTagsPdf } = await import('./element-tag-export.js');
  const { resolvedElementTags, elementTagsSvg } = await import('./element-tags.js');
  const { jsPDF } = await import('jspdf');
  useViewerStore.setState({ tagAnnotations2D: [tag(20)] });
  const drawing: import('@ifc-lite/drawing-2d').Drawing2D = {
    config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'z', position: 1, flipped: false } }, lines: [], cutPolygons: [], projectionPolygons: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 5, y: 4 } },
    stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  };
  const label = resolveElementTagLabel(tag(20))!;
  const unit = label.slice(label.indexOf('1076.39') + '1076.39 '.length);
  assert.notEqual(unit, 'm\u00b2');
  const svg = elementTagsSvg(resolvedElementTags(drawing), (x, y) => ({ x, y }), 3.5);
  assert.ok(svg.includes(`1076.39 ${unit}</text>`), svg);
  const dxf = parseDxf(exportToDXF(drawing, { underlays: [elementTagsDxf(drawing, 0.175)] }));
  assert.ok(dxf.entities.some(entity => entity.kind === 'text' && entity.text.endsWith(`1076.39 ${unit}`)));
  const pdf = new jsPDF();
  drawElementTagsPdf(pdf, resolvedElementTags(drawing), (x, y) => ({ x: x*20+10, y: y*20+10 }));
  assert.ok(pdf.output().includes(`1076.39 ${unit}) Tj`), 'the PDF text run carries the same unit');
});

it('#12566 space tag reads NetFloorArea from an IFC2X3 BaseQuantities set', async () => {
  const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#20=IFCSPACE('0Space0000000000000020',$,'00.03',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYAREA('NetFloorArea',$,$,92.8,$);
#22=IFCELEMENTQUANTITY('0Quantity0000000000022',$,'BaseQuantities',$,$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000023',$,$,$,(#20),#22);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties, 'm');
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: store }), mutationViews: new Map([['m', view]]) });
  assert.equal(resolveElementTagLabel(tag(20)), '00.03 · ≈ 92.8 m²');
});
