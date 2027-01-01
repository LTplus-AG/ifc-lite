/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16107: when a wall is simplified, its openings are already cut into the new
 * shape. They must not cut it again, and a window must still find its wall.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { DemeshSession } from './demesh-session.js';
import { applySimplifiedGeometry, type ApplySimplifiedGeometryOptions } from './demesh-writer.js';
import { StepExporter } from './step-exporter.js';

const WALL = 10, OPENING = 20, VOID = 30, FILL = 31, WINDOW = 40, WALL_B = 50, OPENING_B = 60, VOID_B = 70;
const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;

/** Wall #10 with opening #20, filled by window #40. Wall #50 has opening #60, which shares the shape of #20 and nothing refers to. */
function model(schema: typeof SCHEMAS[number] = 'IFC4'): string {
  const predefined = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('openings.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema === 'IFC4X3' ? 'IFC4X3_ADD2' : schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#3),#2);
#2=IFCUNITASSIGNMENT((#4));
#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCAXIS2PLACEMENT3D(#6,$,$);
#8=IFCDIRECTION((0.,0.,1.));
#10=IFCWALL('0wall10000000000000000',$,'Wall',$,$,#11,#14,$${predefined});
#11=IFCLOCALPLACEMENT($,#7);
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));
#15=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#16));
#16=IFCEXTRUDEDAREASOLID(#17,#7,#8,3.);
#17=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.25);
#20=IFCOPENINGELEMENT('0open10000000000000000',$,'Opening',$,$,#21,#24,$${predefined});
#21=IFCLOCALPLACEMENT(#11,#22);
#22=IFCAXIS2PLACEMENT3D(#23,$,$);
#23=IFCCARTESIANPOINT((0.5,0.,1.));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#25=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#26));
#26=IFCEXTRUDEDAREASOLID(#27,#7,#8,1.5);
#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.4);
#30=IFCRELVOIDSELEMENT('0void10000000000000000',$,$,$,#10,#20);
#31=IFCRELFILLSELEMENT('0fill10000000000000000',$,$,$,#20,#40);
#40=IFCWINDOW('0wind10000000000000000',$,'Window',$,$,#41,#44,$,1.5,0.8${schema === 'IFC2X3' ? '' : ',$,$,$'});
#41=IFCLOCALPLACEMENT(#21,#7);
#44=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));
#45=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#46));
#46=IFCEXTRUDEDAREASOLID(#47,#7,#8,1.5);
#47=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.1);
#50=IFCWALL('0wall20000000000000000',$,'Wall B',$,$,#51,#54,$${predefined});
#51=IFCLOCALPLACEMENT($,#52);
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#53=IFCCARTESIANPOINT((0.,10.,0.));
#54=IFCPRODUCTDEFINITIONSHAPE($,$,(#55));
#55=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#56));
#56=IFCEXTRUDEDAREASOLID(#17,#7,#8,2.9);
#60=IFCOPENINGELEMENT('0open20000000000000000',$,'Opening B',$,$,#61,#24,$${predefined});
#61=IFCLOCALPLACEMENT(#51,#22);
#70=IFCRELVOIDSELEMENT('0void20000000000000000',$,$,$,#50,#60);
#80=IFCPROPERTYSINGLEVALUE('Mark',$,IFCLABEL('W1'),$);
#81=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_OpeningElementCommon',$,(#80));
#82=IFCRELDEFINESBYPROPERTIES('0rdef00000000000000000',$,$,$,(#20),#81);
#83=IFCQUANTITYLENGTH('Depth',$,$,0.25${schema === 'IFC2X3' ? '' : ',$'});
#84=IFCELEMENTQUANTITY('0quan00000000000000000',$,'Qto_OpeningElementBaseQuantities',$,$,(#83));
#85=IFCRELDEFINESBYPROPERTIES('0rdef10000000000000000',$,$,$,(#20),#84);
#86=IFCMATERIAL('Air'${schema === 'IFC2X3' ? '' : ',$,$'});
#87=IFCRELASSOCIATESMATERIAL('0rmat00000000000000000',$,$,$,(#20),#86);
#88=IFCTYPEPRODUCT('0type00000000000000000',$,'Round hole',$,$,$,$,$);
#89=IFCRELDEFINESBYTYPE('0rtyp00000000000000000',$,$,$,(#20),#88);
ENDSEC;
END-ISO-10303-21;
`;
}

const lines = (text: string): Map<number, string> =>
  new Map([...text.matchAll(/^#(\d+)\s*=\s*(.*);\r?$/gm)].map((m) => [Number(m[1]), m[2]]));

const refs = (line: string): number[] => [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

const TETRA = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] };

async function simplify(
  ids: readonly number[],
  { text = model(), edit, options }: {
    text?: string; edit?: (editor: StoreEditor) => void; options?: ApplySimplifiedGeometryOptions;
  } = {},
) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'openings');
  const editor = new StoreEditor(store, view);
  edit?.(editor);
  const report = applySimplifiedGeometry(
    store, editor, ids.map((expressId) => ({ expressId, ...TETRA, color: [expressId / 100, 0, 0, 1] })), options,
  );
  const out = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  const after = lines(out);
  const used = new Set([...after.values()].flatMap(refs));
  expect([...used].filter((id) => !after.has(id)), 'dangling references').toEqual([]);
  expect([...after].filter(([id, line]) => !used.has(id) && /^IFC(SURFACESTYLE|COLOURRGB|TRIANGULATED|CARTESIANPOINTLIST|PRODUCTDEFINITIONSHAPE)/.test(line)), 'leftovers').toEqual([]);
  return { report, after, before: lines(text) };
}

const withoutShape = (line: string | undefined) => line?.replace('#24', '$');

describe('#16107 openings of simplified walls', () => {
  it.each(SCHEMAS)('%s: everything simplified: no opening cuts again and the window keeps its wall', async (schema) => {
    const { report, after } = await simplify([WALL, OPENING, WINDOW, WALL_B, OPENING_B], { text: model(schema) });
    expect(report.warnings).toEqual([]);
    expect(refs(after.get(VOID)!)).toEqual([WALL, OPENING]);
    expect(refs(after.get(FILL)!)).toEqual([OPENING, WINDOW]);
    // IfcProduct.Representation is the seventh value.
    expect(after.get(OPENING)).toMatch(/^IFCOPENINGELEMENT\('0open10000000000000000',\$,'Opening',\$,\$,#21,\$,\$/);
    for (const id of [24, 25, 26, 27, OPENING_B, VOID_B]) expect(after.has(id), `#${id}`).toBe(false);
    expect(report.replaced).toEqual([WALL, WINDOW, WALL_B]);
    expect(report.skipped).toEqual([OPENING, OPENING_B].map((expressId) => ({ expressId, reason: 'opening-already-cut' })));
    // Opening #20 without a shape, opening #60 and its relationship removed.
    expect(report.strippedOpeningCount).toBe(3);
  });

  it('keeps property sets, quantities, material and type of an opening without a shape', async () => {
    const { after, before } = await simplify([WALL, OPENING]);
    for (let id = 80; id <= 89; id++) expect(after.get(id), `#${id}`).toBe(before.get(id));
  });

  it('only the wall: its opening loses the shape, the neighbour that shares it keeps it', async () => {
    const { report, after, before } = await simplify([WALL]);
    expect(after.get(OPENING)).toBe(withoutShape(before.get(OPENING)));
    expect(after.get(VOID)).toBe(before.get(VOID));
    for (const id of [24, 25, 26, 27, WINDOW, WALL_B, OPENING_B, VOID_B]) expect(after.get(id), `#${id}`).toBe(before.get(id));
    expect(report).toMatchObject({ replaced: [WALL], skipped: [], warnings: [], strippedOpeningCount: 1 });
  });

  it('only the opening: it still cuts, with its simplified shape', async () => {
    const { report, after, before } = await simplify([OPENING]);
    const shape = refs(after.get(OPENING)!)[1];
    expect(after.get(shape)).toMatch(/^IFCPRODUCTDEFINITIONSHAPE/);
    expect(before.has(shape)).toBe(false);
    for (const id of [WALL, VOID, FILL, WINDOW, OPENING_B]) expect(after.get(id), `#${id}`).toBe(before.get(id));
    expect(report).toMatchObject({ replaced: [OPENING], warnings: [], strippedOpeningCount: 0 });
  });

  it('only the window: wall and opening stay as they are', async () => {
    const { report, after, before } = await simplify([WINDOW]);
    for (const id of [WALL, OPENING, VOID, FILL, 24, 25, 26, 27]) expect(after.get(id), `#${id}`).toBe(before.get(id));
    expect(report).toMatchObject({ replaced: [WINDOW], warnings: [], strippedOpeningCount: 0 });
  });

  it('removes an opening nothing else refers to, with what was written for it', async () => {
    const { report, after } = await simplify([WALL_B, OPENING_B]);
    expect(after.has(OPENING_B) || after.has(VOID_B)).toBe(false);
    expect(report).toMatchObject({ replaced: [WALL_B], warnings: [], strippedOpeningCount: 2 });
  });

  it('keeps an opening that also cuts a wall that was not simplified', async () => {
    const text = model().replace('#70=', () => "#71=IFCRELVOIDSELEMENT('0void30000000000000000',$,$,$,#50,#20);\n#70=");
    const { after, before } = await simplify([WALL], { text });
    expect(after.get(OPENING)).toBe(before.get(OPENING));
    expect(after.has(VOID)).toBe(false);
    expect(after.get(71)).toBe(before.get(71));
  });

  it('a real pending edit of an opening still keeps its cut, with a warning', async () => {
    const { report, after } = await simplify([WALL, OPENING, WINDOW], {
      edit: (editor) => { editor.setPositionalAttribute(27, 3, 0.5); },
    });
    expect(report.warnings).toEqual([expect.stringContaining(`opening #${OPENING} has pending edits`)]);
    expect(refs(after.get(VOID)!)).toEqual([WALL, OPENING]);
    expect(refs(after.get(OPENING)!)).toHaveLength(2);
    expect(report.strippedOpeningCount).toBe(0);
  });

  it('leaves every opening alone with stripOpenings: false', async () => {
    const { report, after, before } = await simplify([WALL], { options: { stripOpenings: false } });
    expect(after.get(OPENING)).toBe(before.get(OPENING));
    expect(report.strippedOpeningCount).toBe(0);
  });
});

const available = existsSync(fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url)));
if (!available) console.warn('the engine case of demesh-openings tests needs the engine: pnpm build:wasm');

it.skipIf(!available)('#16107 the engine reads the walls back as they were simplified', async () => {
  // The site is moved: otherwise the engine gives no placement for a wall cut right through, and simplify skips it.
  const site = `#90=IFCSITE('0site00000000000000000',$,'Site',$,$,#91,$,$,.ELEMENT.,$,$,$,$,$);
#91=IFCLOCALPLACEMENT($,#92);
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#93=IFCCARTESIANPOINT((2600000.,1200000.,0.));
#94=IFCRELAGGREGATES('0ragg00000000000000000',$,$,$,#1,(#90));
`;
  const bytes = new TextEncoder().encode(model().replace('#10=', () => `${site}#10=`)
    .replace('#11=IFCLOCALPLACEMENT($,', () => '#11=IFCLOCALPLACEMENT(#91,')
    .replace('#51=IFCLOCALPLACEMENT($,', () => '#51=IFCLOCALPLACEMENT(#91,'));
  const session = new DemeshSession(bytes);
  const gp = new GeometryProcessor({ enableInstancing: false });
  try {
    await gp.init();
    const simplified = await session.simplify((await session.heaviest(100)).map((e) => e.expressId), 1);
    expect(simplified.skipped).toEqual([]);
    const { bytes: written, report } = await session.exportIfc();
    expect(report.warnings).toEqual([]);
    const { meshes } = await gp.process(written);
    const triangles = (id: number) => meshes.filter((m) => m.expressId === id).reduce((n, m) => n + m.indices.length / 3, 0);
    for (const id of [WALL, WINDOW, WALL_B]) {
      expect(triangles(id), `triangles of #${id}`).toBe(simplified.elements.find((e) => e.expressId === id)!.trisAfter);
    }
    expect(triangles(OPENING) + triangles(OPENING_B)).toBe(0);
  } finally {
    gp.dispose();
    session.destroy();
  }
});
