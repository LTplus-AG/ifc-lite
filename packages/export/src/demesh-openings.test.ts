/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16107: when a wall is simplified, its openings are already cut into the new
 * shape. They must not cut it again, and a window must still find its wall.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { DemeshSession, type DemeshSessionOptions } from './demesh-session.js';
import { applySimplifiedGeometry, type ApplySimplifiedGeometryOptions } from './demesh-writer.js';
import { measure, sameShape } from './demesh-reference.js';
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
    expect(report.skipped).toEqual([]);
    // Opening #20 without a shape is one record, opening #60 and its relationship are two.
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

  it.each<[string, number[]]>([
    ['wall, opening and window', [WALL, OPENING, WINDOW]],
    ['opening and wall', [OPENING, WALL]],
    ['only the opening', [OPENING]],
    ['only the wall', [WALL]],
  ])('writes the edited size of an opening, not its simplified shape: %s', async (_name, ids) => {
    const { report, after, before } = await simplify(ids, {
      edit: (editor) => { editor.setPositionalAttribute(27, 3, 0.5); },
    });
    // Opening -> shape -> representation -> extrusion -> the circle with the edited radius.
    for (const id of [OPENING, VOID, 24, 25, 26]) expect(after.get(id), `#${id}`).toBe(before.get(id));
    expect(after.get(27)).toBe('IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.5)');
    expect(report.replaced).toEqual(ids.filter((id) => id !== OPENING));
    expect(report.skipped).toEqual(ids.includes(OPENING) ? [{ expressId: OPENING, reason: 'invalid-geometry' }] : []);
    expect(report.warnings).toEqual([
      ...(ids.includes(OPENING) ? [expect.stringContaining(`Kept the edited shape of opening #${OPENING}`)] : []),
      ...(ids.includes(WALL) ? [expect.stringContaining(`opening #${OPENING} has pending edits`)] : []),
    ]);
    expect(report.strippedOpeningCount).toBe(0);
  });

  it.each(['IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE'])('treats %s as the opening it is', async (type) => {
    const text = model().replaceAll('IFCOPENINGELEMENT(', () => `${type}(`);
    for (const ids of [[WALL, OPENING], [OPENING]]) {
      const { report, after, before } = await simplify(ids, { text, edit: (editor) => { editor.setPositionalAttribute(27, 3, 0.5); } });
      for (const id of [OPENING, VOID, 24, 25, 26]) expect(after.get(id), `#${id}`).toBe(before.get(id));
      expect(after.get(27)).toBe('IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.5)');
      expect(report.skipped).toEqual([{ expressId: OPENING, reason: 'invalid-geometry' }]);
      expect(report.warnings[0]).toContain(`Kept the edited shape of opening #${OPENING}`);
    }
    expect((await simplify([WALL, OPENING, WALL_B, OPENING_B], { text })).report.strippedOpeningCount).toBe(3);
  });

  it('keeps the edited shape of an element that a new relationship makes an opening', async () => {
    const text = model().replace(/^#30=.*\n/m, '');
    const { report, after } = await simplify([OPENING], {
      text,
      edit: (editor) => {
        editor.setPositionalAttribute(27, 3, 0.5);
        editor.addEntity('IfcRelVoidsElement', ['0void90000000000000000', null, null, null, `#${WALL}`, `#${OPENING}`]);
      },
    });
    expect(after.get(OPENING)).toBe(lines(text).get(OPENING));
    expect(report.skipped).toEqual([{ expressId: OPENING, reason: 'invalid-geometry' }]);
  });

  it('says that a deleted opening stays deleted, not that its shape was kept', async () => {
    const { report, after } = await simplify([WALL_B, OPENING_B], {
      edit: (editor) => { editor.removeEntity(VOID_B); editor.removeEntity(OPENING_B); },
    });
    expect(after.has(OPENING_B) || after.has(VOID_B)).toBe(false);
    expect(report.replaced).toEqual([WALL_B]);
    expect(report.warnings).toEqual([`Opening #${OPENING_B} stays deleted; its simplified shape is not used.`]);
  });

  it('leaves every opening alone with stripOpenings: false', async () => {
    const { report, after, before } = await simplify([WALL], { options: { stripOpenings: false } });
    expect(after.get(OPENING)).toBe(before.get(OPENING));
    expect(report.strippedOpeningCount).toBe(0);
  });
});

const available = existsSync(fileURLToPath(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url)));
if (!available) console.warn('the engine case of demesh-openings tests needs the engine: pnpm build:wasm');

/** The model below a site, which has to be moved: otherwise the engine gives no placement for a wall cut right through. */
function onSite(x: number, text = model()): Uint8Array {
  return new TextEncoder().encode(text.replace('#10=', () => `#90=IFCSITE('0site00000000000000000',$,'Site',$,$,#91,$,$,.ELEMENT.,$,$,$,$,$);
#91=IFCLOCALPLACEMENT($,#92);
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#93=IFCCARTESIANPOINT((${x}.,0.,0.));
#94=IFCRELAGGREGATES('0ragg00000000000000000',$,$,$,#1,(#90));
#10=`)
    .replace('#11=IFCLOCALPLACEMENT($,', () => '#11=IFCLOCALPLACEMENT(#91,')
    .replace('#51=IFCLOCALPLACEMENT($,', () => '#51=IFCLOCALPLACEMENT(#91,'));
}

describe.skipIf(!available)('#16107 openings and the engine', () => {
  let gp: GeometryProcessor;
  let gross: GeometryProcessor;
  beforeAll(async () => {
    gp = new GeometryProcessor({ enableInstancing: false });
    gross = new GeometryProcessor({ enableInstancing: false, skipVoids: true });
    await gp.init();
    await gross.init();
  });
  afterAll(() => { gp?.dispose(); gross?.dispose(); });

  /** What the engine cuts and measures when it reads `bytes`, in cubic metres. */
  const volume = async (bytes: Uint8Array, id: number) => volumeOf((await gp.process(bytes)).meshes, id);

  function volumeOf(meshes: readonly MeshData[], id: number): number {
    let sum = 0;
    for (const { expressId, positions: p, indices } of meshes) {
      if (expressId !== id) continue;
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
          + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
      }
    }
    return Math.abs(sum) / 6;
  }

  async function run(bytes: Uint8Array, level: number, options: DemeshSessionOptions = {}, ids?: number[]) {
    const session = new DemeshSession(bytes, { geometryProcessor: gp, ...options });
    const { skipped, renderMeshes } = await session.simplify(ids ?? (await session.heaviest(100)).map((e) => e.expressId), level);
    return { skipped, renderMeshes, ...await session.exportIfc() };
  }
  const SOLID = 3;
  const sorted = (skipped: Array<{ expressId: number }>) => [...skipped].sort((a, b) => a.expressId - b.expressId);

  it.each([100, 2_600_000])('a cut wall keeps its hole once, site at x = %d', async (x) => {
    const source = onSite(x);
    const { skipped, renderMeshes, bytes, report } = await run(source, 1);
    expect(skipped).toEqual([]);
    expect(report).toMatchObject({ warnings: [], skipped: [], strippedOpeningCount: 3 });
    for (const id of [WALL, WALL_B]) expect(await volume(bytes, id)).toBeCloseTo(volumeOf(renderMeshes, id), 4);
    expect(await volume(bytes, WALL)).toBeLessThan(SOLID - 0.1);
    expect(await volume(bytes, OPENING)).toBe(0);
  });

  const asIs = (...ids: number[]) => ids.map((expressId) => ({ expressId, reason: 'invalid-geometry' }));
  const KEPT = `kept the original shape of 2 opening(s), because they cut an element that keeps its own: #${OPENING}, #${OPENING_B}`;

  it('leaves a wall alone whose mesh was loaded without its cuts', async () => {
    const source = onSite(100);
    const own = await run(source, 1, { geometryProcessor: gross });
    const { meshes, coordinateInfo } = await gross.process(source);
    const supplied = await run(source, 4, { meshes, coordinateInfo });
    for (const { skipped, bytes, report } of [own, supplied]) {
      expect(sorted(skipped)).toEqual(asIs(WALL, WALL_B));
      expect(report).toMatchObject({ replaced: [WINDOW], skipped: asIs(OPENING, OPENING_B), warnings: [KEPT], strippedOpeningCount: 0 });
      expect(await volume(bytes, WALL)).toBeCloseTo(await volume(source, WALL), 5);
    }
  });

  it.each<[string, string]>([
    ['a slot that only reaches the face', "#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,#28,0.8,0.125);\n#28=IFCAXIS2PLACEMENT2D(#29,$);\n#29=IFCCARTESIANPOINT((0.,0.0625));"],
    ['a hole inside the wall', '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.1);'],
    ['a notch at the end of the wall', "#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,#28,1.,1.);\n#28=IFCAXIS2PLACEMENT2D(#29,$);\n#29=IFCCARTESIANPOINT((1.95,0.));"],
  ])('tells a cut wall from an uncut one: %s', async (_name, profile) => {
    const source = onSite(100, model().replace('#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.4);', () => profile));
    expect((await run(source, 1)).skipped).toEqual([]);
    expect(sorted((await run(source, 1, { geometryProcessor: gross })).skipped)).toEqual(asIs(WALL, WALL_B));
  });

  const PROFILE = '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.4);';
  const AT = '#23=IFCCARTESIANPOINT((0.5,0.,1.));';
  // What lines through the opening do not see: the volume of the wall with and without its opening differs by this much.
  it.each<[string, Array<[string, string]>, number]>([
    ['two bodies that overlap in one opening: 450 litres', [
      [PROFILE, `#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.2,0.5);
#270=IFCEXTRUDEDAREASOLID(#271,#272,#8,1.5);
#271=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.2,0.44);
#272=IFCAXIS2PLACEMENT3D(#273,$,$);
#273=IFCCARTESIANPOINT((0.,0.04,0.));`],
      ["'SweptSolid',(#26));", "'SweptSolid',(#26,#270));"],
    ], 0.45],
    ['a round notch at a corner: 0.9 litres', [[AT, '#23=IFCCARTESIANPOINT((2.7,0.8,1.));'], [PROFILE, '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,1.);']], 0.000858],
    ['a recess 4.9 mm deep: 55 litres', [
      [AT, '#23=IFCCARTESIANPOINT((0.,0.2201,0.05));'], [PROFILE, '#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,3.9,0.2);'],
      ['#26=IFCEXTRUDEDAREASOLID(#27,#7,#8,1.5);', '#26=IFCEXTRUDEDAREASOLID(#27,#7,#8,2.9);'],
    ], 0.055419],
  ])('compares supplied meshes with the cut of the engine: %s', async (_name, changes, lost) => {
    const source = onSite(100, changes.reduce((text, [from, to]) => text.replace(from, () => to), model()));
    const cut = await volume(source, WALL);
    expect(SOLID - cut).toBeCloseTo(lost, 5);
    const net = { ...await gp.process(source) };
    expect((await run(source, 1, net, [WALL, OPENING])).skipped).toEqual([]);
    // The processor that made them may skip every cut, so it is not asked. The last one meshes the file itself.
    const uncut = await gross.process(source);
    for (const options of [{ ...uncut, geometryProcessor: gross }, { ...uncut, geometryProcessor: gp }, { geometryProcessor: gross }]) {
      const { skipped, bytes, report } = await run(source, 1, options, [WALL, OPENING, WINDOW]);
      expect(skipped).toEqual(asIs(WALL));
      expect(report.skipped).toEqual(asIs(OPENING));
      expect(await volume(bytes, WALL)).toBeCloseTo(cut, 6);
    }
  });

  const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../rust/geometry/tests/fixtures/${name}.ifc`, import.meta.url)));
  const unproven = async (source: Uint8Array, id: number, options: DemeshSessionOptions) =>
    (await new DemeshSession(source, { geometryProcessor: gp, ...options }).simplify([id], 1)).skipped.some((s) => s.reason === 'invalid-geometry');

  it('compares in the engine frame of the supplied meshes, where the engine cuts a tube 4 micrometres differently', async () => {
    const source = fixture('issue_15465_hollow_tube');
    const meshes: MeshData[] = [];
    let coordinateInfo: DemeshSessionOptions['coordinateInfo'];
    for await (const event of gp.processAdaptive(source, { sizeThreshold: Infinity, sharedRtcOffset: { x: 337.123, y: -211.77, z: 3.3 } })) {
      if (event.type === 'batch') meshes.push(...event.meshes);
      if (event.type === 'complete') coordinateInfo = event.coordinateInfo;
    }
    expect(await unproven(source, 50, { meshes, coordinateInfo })).toBe(false);
  });

  it('allows no more for an element whose parts lie 5,000 km apart', async () => {
    const source = fixture('issue_6446_mapped_source_frames');
    expect(await unproven(source, 80, await gp.process(source))).toBe(false);
    // The missing holes have 208 litres.
    expect(await unproven(source, 80, await gross.process(source))).toBe(true);
  });

  it('compares at the detail of the processor passed with the meshes', async () => {
    const coarse = new GeometryProcessor({ tessellationQuality: 'lowest' });
    await coarse.init();
    const source = onSite(100);
    const { meshes, coordinateInfo } = await coarse.process(source);
    expect((await run(source, 1, { meshes, coordinateInfo, geometryProcessor: coarse })).skipped).toEqual([]);
    expect(sorted((await run(source, 1, { meshes, coordinateInfo, geometryProcessor: gp })).skipped)).toEqual(asIs(WALL, WALL_B));
    coarse.dispose();
  });

  it('compares volume and surface each on its own', async () => {
    const [wall] = (await gp.process(onSite(100))).meshes.filter((m) => m.expressId === WALL);
    const same = (mesh: MeshData) => sameShape(measure([mesh]).get(WALL)!, measure([wall]).get(WALL)!);
    expect(same({ ...wall, origin: [1, 2, 3] })).toBe(true);
    // Turned inside out it has the same surface. One face twice, once each way, adds surface but no volume.
    expect(same({ ...wall, indices: wall.indices.slice().reverse() })).toBe(false);
    const [a, b, c] = wall.indices;
    expect(same({ ...wall, indices: new Uint32Array([...wall.indices, a, b, c, a, c, b]) })).toBe(false);
  });

  it('knows its own cut when the bodies of an opening overlap', async () => {
    const second = "'SweptSolid',(#26,#270));\n#270=IFCEXTRUDEDAREASOLID(#271,#7,#8,1.4);\n#271=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.6,0.44);";
    const text = model().replace("'SweptSolid',(#26));", () => second);
    const source = onSite(100, text.replace(PROFILE, () => '#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.2,0.5);'));
    const { skipped, bytes } = await run(source, 1);
    expect(skipped).toEqual([]);
    expect(await volume(bytes, WALL)).toBeCloseTo(await volume(source, WALL), 4);
    // The engine reports a failed cut for this one. Whether it is simplified or not, the wall must not change.
    const round = onSite(100, text);
    expect(await volume((await run(round, 1)).bytes, WALL)).toBeCloseTo(await volume(round, WALL), 4);
  });

  it('accepts the meshes of a load in a frame shared with other models, which rounds differently', async () => {
    const source = onSite(2_600_000);
    const own = (await gp.process(source)).coordinateInfo.wasmRtcOffset!;
    const sharedRtcOffset = { x: own.x + 337.123, y: own.y - 211.77, z: own.z + 3.3 };
    const meshes: MeshData[] = [];
    for await (const event of gp.processAdaptive(source, { sizeThreshold: Infinity, sharedRtcOffset })) if (event.type === 'batch') meshes.push(...event.meshes);
    const { skipped, bytes } = await run(source, 1, { meshes, coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, wasmRtcOffset: sharedRtcOffset } });
    expect(skipped).toEqual([]);
    expect(await volume(bytes, WALL)).toBeLessThan(SOLID - 0.1);
  });

  it.each([70, 900, 9000])('meshes that hold world coordinates in f32 prove a cut when they are fine enough: %d m out', async (x) => {
    const zero = { x: 0, y: 0, z: 0 };
    const flat = async (processor: GeometryProcessor, bytes: Uint8Array) => {
      const { meshes, coordinateInfo } = await processor.process(bytes);
      const { x: dx, y: dy, z: dz } = totalYupOffset(coordinateInfo);
      return {
        coordinateInfo: { originShift: zero, wasmRtcOffset: zero },
        meshes: meshes.map(({ origin: [ox, oy, oz] = [0, 0, 0], ...m }) => ({ ...m, positions: m.positions.map((v, i) => v + [ox + dx, oy + dy, oz + dz][i % 3]) })),
      };
    };
    const source = onSite(x);
    if (x < 1000) {
      const { skipped, bytes, renderMeshes } = await run(source, 1, await flat(gp, source));
      expect(skipped).toEqual([]);
      expect(await volume(bytes, WALL)).toBeCloseTo(volumeOf(renderMeshes, WALL), 2);
    }
    // However coarse they are, a missing cut of 0.9 litres is noticed.
    const notch = onSite(x, model().replace(AT, () => '#23=IFCCARTESIANPOINT((2.7,0.8,1.));').replace(PROFILE, () => '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,1.);'));
    expect(sorted((await run(notch, 1, await flat(gross, notch))).skipped)).toEqual(asIs(WALL, WALL_B));
  });

  it.each([[[WALL], [OPENING]], [[OPENING], [WALL]], [[OPENING, WALL]]])(
    'keeps the opening of a wall that stays as it is, in any order: %j', async (...calls) => {
      const source = onSite(0);
      const session = new DemeshSession(source, { geometryProcessor: gp });
      for (const ids of calls) await session.simplify([...ids, WINDOW], 1);
      const { bytes, report } = await session.exportIfc();
      expect(await volume(bytes, WALL)).toBe(await volume(source, WALL));
      expect(report).toMatchObject({ replaced: [WINDOW], skipped: asIs(OPENING), warnings: [expect.stringContaining(`keeps its own: #${OPENING}`)] });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(session.getSimplifiedGeometry().map((el) => el.expressId)).toEqual([WINDOW]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`keeps its own: #${OPENING}`));
      warn.mockRestore();
    });

  it('a bounding box is solid, cut or not', async () => {
    for (const geometryProcessor of [gp, gross]) {
      const { skipped, bytes } = await run(onSite(100), 5, { geometryProcessor });
      expect(skipped).toEqual([]);
      expect(await volume(bytes, WALL)).toBeCloseTo(SOLID, 4);
    }
  });

  it.each<[number, boolean]>([[100, true], [2_600_000, true], [100, false]])('loads the file once for all checks, site at x = %d, whole frame stated: %s', async (x, stated) => {
    const source = onSite(x);
    for (const [processor, skipped] of [[gp, []], [gross, [{ expressId: WALL, reason: 'invalid-geometry' }]]] as const) {
      const { meshes, coordinateInfo } = await processor.process(source);
      const session = new DemeshSession(source, {
        geometryProcessor: gp, meshes: meshes.filter((m) => m.expressId === WALL || m.expressId === WINDOW), coordinateInfo: stated ? coordinateInfo : {},
      });
      const load = vi.spyOn(GeometryProcessor.prototype, 'processAdaptive');
      for (const level of [1, 2, 3]) expect((await session.simplify([WALL, WINDOW], level)).skipped).toEqual(skipped);
      expect(load).toHaveBeenCalledTimes(1);
      load.mockRestore();
    }
  });

  it('does not simplify the opening of a wall that is skipped for another reason', async () => {
    const source = onSite(0);
    const { skipped, bytes, report } = await run(source, 1);
    expect(sorted(skipped)).toEqual([{ expressId: WALL, reason: 'missing-placement' }, { expressId: WALL_B, reason: 'missing-placement' }]);
    expect(report).toMatchObject({ skipped: asIs(OPENING, OPENING_B), warnings: [KEPT] });
    expect(await volume(bytes, WALL)).toBe(await volume(source, WALL));
  });

  it('simplifies its own output again', async () => {
    const first = await run(onSite(100), 1);
    const second = await run(first.bytes, 2);
    expect(second.skipped).toEqual([]);
    expect([...second.report.replaced].sort()).toEqual([WALL, WINDOW, WALL_B]);
  });
});
