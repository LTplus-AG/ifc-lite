/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #16107: when a wall is simplified, its openings are already cut into the new
 * shape. They must not cut it again, and a window must still find its wall.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { cutFailure as checkOpenings } from './demesh-cuts.js';
import { placesOf } from './demesh-frame.js';
import { DemeshSession, type DemeshSessionOptions } from './demesh-session.js';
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
const cutFailure = (host: MeshData[], opening: MeshData[]) => checkOpenings(host, [opening]);
const isCut = (host: MeshData[], opening: MeshData[]) => cutFailure(host, opening) === null;

describe('convex opening solids (#16107)', () => {
  function brick(x: number, y: number, width: number, height: number, depth: number): number[] {
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [
      x + (i & 1) * width, y + ((i >> 1) & 1) * height, (i < 4 ? -0.5 : 0.5) * depth,
    ]);
    return [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4,
      2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5].flatMap((i) => corners[i]);
  }
  const mesh = (positions: number[]): MeshData => ({
    expressId: OPENING, positions: Float32Array.from(positions), normals: new Float32Array(positions.length),
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i), color: [1, 1, 1, 1],
  });

  it('checks both solids of one opening, even in a single mesh with duplicated corners (#16107)', () => {
    // The small hole sits below and to the left of the window.
    const large = brick(1.9, 1, 1.2, 1.5, 0.5);
    const small = brick(0.6, 0.45, 0.1, 0.1, 0.5);
    const wall = [mesh(brick(0, 0, 1.5, 3, 0.25))];
    expect(isCut(wall, [mesh(large)])).toBe(true);
    expect(isCut(wall, [mesh(large), mesh(small)])).toBe(false);
    expect(isCut(wall, [mesh([...large, ...small])])).toBe(false);
    expect(isCut(wall, [mesh([...large, ...brick(1.7, 0.45, 0.1, 0.1, 0.5)])])).toBe(true);
  });

  // Extrude a single six-corner L, including the step in both end faces.
  function stepped(): number[] {
    const xy = [[1, 0.6], [3.5, 0.6], [3.5, 0.7], [3.4, 0.7], [3.4, 3], [1, 3]];
    const p = [-0.25, 0.25].flatMap((z) => xy.map(([x, y]) => [x, y, z]));
    const top = [0, 1, 3, 1, 2, 3, 0, 3, 5, 3, 4, 5];
    const sides = xy.flatMap((_, i) => {
      const j = (i + 1) % xy.length;
      return [i, j, j + 6, i, j + 6, i + 6];
    });
    return [...top.map((i) => i + 6), ...top.reverse(), ...sides].flatMap((i) => p[i]);
  }

  it.each([
    { where: 'at a corner', y: 0.5, single: false },
    { where: 'beside a window', y: 0.6, single: false },
    { where: 'in a single L-shaped opening', y: 0.6, single: true },
  ])('detects a filled 100 mm step $where (#16107)', ({ y, single }) => {
    const main = brick(1, 0.6, 2.4, 2.4, 0.5);
    const step = brick(3.4, y, 0.1, 0.1, 0.5);
    const frame = [brick(0, 0, 1, 3.6, 0.25), brick(1, 0, 2.4, 0.6, 0.25), brick(1, 3, 2.4, 0.6, 0.25)];
    const filled = [...frame, brick(3.4, 0, 2.6, 3.6, 0.25)].map(mesh);
    const cut = [...frame, brick(3.5, 0, 2.5, 3.6, 0.25), brick(3.4, 0, 0.1, y, 0.25),
      brick(3.4, y + 0.1, 0.1, 3.5 - y, 0.25)].map(mesh);
    const openings = single ? [[mesh(stepped())]] : [[mesh(main), mesh(step)], [mesh([...main, ...step])]];
    for (const opening of openings) {
      expect(cutFailure(filled, opening)).toBe(single ? 'not convex' : 'face inside');
      expect(cutFailure(cut, opening)).toBe(single ? 'not convex' : null);
    }
  });

  function roundHole(sides = 32): number[] {
    const point = (i: number, z: number) => [3.45 + 0.05 * Math.cos(i * 2 * Math.PI / sides), 0.6 + 0.05 * Math.sin(i * 2 * Math.PI / sides), z];
    const triangles: number[] = [];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const a = point(i, -0.25), b = point(j, -0.25), c = point(j, 0.25), d = point(i, 0.25);
      triangles.push(...a, ...b, ...c, ...a, ...c, ...d, 3.45, 0.6, -0.25, ...b, ...a, 3.45, 0.6, 0.25, ...d, ...c);
    }
    return triangles;
  }

  it('finds the filled 100 mm circular hole sharing an edge with a cut window', () => {
    const main = brick(1, 0.6, 2.4, 2.4, 0.5);
    const circle = roundHole();
    const frame = [brick(0, 0, 1, 3.6, 0.25), brick(1, 0, 2.4, 0.6, 0.25), brick(1, 3, 2.4, 0.6, 0.25)];
    const filled = [...frame, brick(3.4, 0, 2.6, 3.6, 0.25)].map(mesh);
    const free = [...frame, brick(3.5, 0, 2.5, 3.6, 0.25)].map(mesh);
    expect(cutFailure(filled, [mesh(main)])).toBeNull();
    for (const opening of [[mesh(main), mesh(circle)], [mesh([...main, ...circle])]]) {
      expect(cutFailure(filled, opening)).toBe('face inside');
      expect(cutFailure(free, opening)).toBeNull();
    }
  });

  it('keeps the host for an L with a finely subdivided step, even if it is cut', () => {
    // Subdivide each edge of the 100 mm step so the vertex coordinates
    // in both directions are less than 10 mm apart, on one closed mesh.
    const triangles = stepped();
    const split: number[] = [];
    for (let start = 0; start < triangles.length; start += 9) {
      const face = [0, 3, 6].map((i) => triangles.slice(start + i, start + i + 3));
      const mid = [0, 1, 2].map((i) => (face[0][i] + face[1][i] + face[2][i]) / 3);
      for (let k = 0; k < 3; k++) {
        const a = face[k], b = face[(k + 1) % 3];
        const count = a[0] >= 3.4 && b[0] >= 3.4 && a[1] <= 0.7 && b[1] <= 0.7 ? 11 : 1;
        const along = (i: number) => a.map((v, axis) => v + (b[axis] - v) * i / count);
        for (let i = 0; i < count; i++) split.push(...along(i), ...along(i + 1), ...mid);
      }
    }
    expect(split.length).toBeGreaterThan(triangles.length);
    for (const x of [3.4, 3.5]) {
      expect(cutFailure([mesh(brick(x, 0, 2, 3.6, 0.25))], [mesh(split)])).toBe('not convex');
    }
  });

  it('clips a 9 mm slot at 45 degrees even when only the side of the slot is filled', () => {
    function turned(points: number[]): MeshData {
      const result: number[] = [];
      for (let i = 0; i < points.length; i += 3) {
        const x = points[i], y = points[i + 1];
        result.push((x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2, points[i + 2]);
      }
      return mesh(result);
    }
    const slot = [turned(brick(0, 0, 0.009, 0.4, 0.5))];
    expect(cutFailure([turned(brick(0.006, -1, 1, 2, 0.25))], slot)).toBe('face inside');
    expect(cutFailure([turned(brick(0.009, -1, 1, 2, 0.25))], slot)).toBeNull();
  });

  it('adds all host colours before deciding containment and refuses an open host', () => {
    const host = brick(-1, -1, 2, 2, 2);
    const small = [mesh(brick(-0.1, -0.1, 0.2, 0.2, 0.2))];
    const red = mesh(host.slice(0, 54)), blue = mesh(host.slice(54));
    red.color = [1, 0, 0, 1];
    blue.color = [0, 0, 1, 1];
    expect(cutFailure([red, blue], small)).toBe('filled');
    expect(cutFailure([red], small)).toBe('host open');
    expect(cutFailure([red, blue], [mesh(brick(2, 2, 1, 1, 1))])).toBeNull();
    const cavity = mesh(brick(-0.5, -0.5, 1, 1, 1));
    cavity.indices.reverse();
    expect(cutFailure([red, blue, cavity], small)).toBeNull();
  });

  it('stops before a finely subdivided solid can exhaust the work budget', () => {
    const away = mesh(brick(8, 0, 1, 1, 1));
    expect(cutFailure([away], [mesh(roundHole(900))])).toBe('complexity limit');
  });

  it('prepares the host once, even when only the last opening is blocked', () => {
    const original = mesh(brick(-1, -1, 2, 2, 2));
    let reads = 0;
    const host = { ...original, get positions() { reads++; return original.positions; } };
    const clear = [mesh(brick(3, 3, 1, 1, 1))];
    const blocked = [mesh(brick(-0.2, -0.2, 0.4, 0.4, 0.4))];
    expect(checkOpenings([host], [clear, clear, blocked])).toBe('filled');
    expect(reads).toBe(1);
    expect(checkOpenings([], [])).toBeNull(); // no cutter has a shape
  });

  it('charges the whole host for large openings, even in separate records', () => {
    const host = [mesh(brick(8, 0, 1, 1, 1))];
    const round = mesh(roundHole(800));
    expect(cutFailure(host, [round])).toBeNull();
    const other = { ...round, origin: [1, 0, 0] as [number, number, number] };
    expect(checkOpenings(host, [[round], [other]])).toBe('complexity limit');
    expect(cutFailure(host, [round, other])).toBe('complexity limit');
  });

  it('tells a 1 mm sheet from a 1.1 mm cutter with either winding', () => {
    const away = [mesh(brick(8, 0, 1, 1, 1))];
    const host = mesh(brick(-1, -1, 3, 3, 3));
    const thin = mesh(brick(0, 0, 0.001, 1, 1)), solid = mesh(brick(0, 0, 0.0011, 1, 1));
    for (let pass = 0; pass < 2; pass++) {
      expect(cutFailure(away, [thin])).toBe('too thin');
      expect(cutFailure(away, [solid])).toBeNull();
      expect(cutFailure([host], [solid])).toBe('filled');
      for (const part of [host, thin, solid]) part.indices.reverse();
    }
  });

  it('rejects missing faces, nonmatching seams and repeated or face-sharing bodies', () => {
    const box = brick(0, 0, 1, 1, 1), whole = mesh(box), host = [mesh(brick(4, 4, 1, 1, 1))];
    const drift = mesh(box);
    drift.positions[0] += 1e-6;
    const broken = mesh(box);
    broken.positions[0] = NaN;
    for (const parts of [[], [mesh([])], [drift], [whole, whole], [whole, mesh(brick(1, 0, 1, 1, 1))]]) {
      expect(cutFailure(host, parts)).toBe('open');
    }
    // Split only one side of an edge. The opposite face has no matching midpoint.
    const a = box.slice(0, 3), b = box.slice(3, 6), c = box.slice(6, 9);
    const mid = a.map((v, i) => (v + b[i]) / 2);
    const junction = mesh([...a, ...mid, ...c, ...mid, ...b, ...c, ...box.slice(9)]);
    expect(cutFailure(host, [junction])).toBe('open');
    for (const parts of [[], [broken], [drift], [junction]]) expect(cutFailure(parts, [whole])).toBe('host open');
  });

  it('detects a 4.9 mm recess lost over 3.9 by 2.9 metres', () => {
    const recess = mesh(brick(-1.95, 0.1201, 3.9, 0.2, 2.9));
    expect(cutFailure([mesh(brick(-2, -0.125, 4, 0.25, 3))], [recess])).toBe('face inside');
  });

  it('keeps a valid cone even with hundreds of vertices on the base', () => {
    const cone: number[] = [];
    const p = (i: number) => [Math.cos(i % 256 * Math.PI / 128), Math.sin(i % 256 * Math.PI / 128), 0];
    for (let i = 0; i < 256; i++) cone.push(...p(i), ...p(i + 1), 0, 0, 0.15, ...p(i + 1), ...p(i), 0, 0, 0);
    expect(cutFailure([mesh(brick(4, 4, 1, 1, 1))], [mesh(cone)])).toBeNull();
  });

  it.skipIf(!available)('reports every reason before simplification and lists only the first 20 IDs', async () => {
    // Feed actual triangle data through the session. No simplification should be attempted.
    const ids = Array.from({ length: 21 }, (_, i) => 1000 + i);
    const rows = ids.map((id) => [
      `#${id}=IFCWALL('w${id}',$,$,$,$,#11,#14,$,$);`,
      `#${id + 100}=IFCOPENINGELEMENT('o${id}',$,$,$,$,#21,#24,$,$);`,
      `#${id + 200}=IFCRELVOIDSELEMENT('v${id}',$,$,$,#${id},#${id + 100});`,
    ].join('\n')).join('\n');
    const source = onSite(100, model().replace('ENDSEC;\nEND-ISO', () => rows + '\nENDSEC;\nEND-ISO'));
    const outer = brick(-1, -1, 3, 3, 3), inside = brick(0, 0, 1, 1, 1);
    const shapes = [stepped(), brick(0, 0, 0.0005, 1, 1), inside, brick(1.5, 0, 1, 1, 1), inside, roundHole(900)];
    const meshes = ids.flatMap((id, i) => [
      { ...mesh(i === 4 ? outer.slice(9) : outer), expressId: id },
      { ...mesh(shapes[i] ?? inside.slice(9)), expressId: id + 100 },
    ]);
    using processor = new GeometryProcessor({ enableInstancing: false });
    await processor.init();
    vi.spyOn(processor, 'processAdaptive').mockImplementation(async function* () {
      yield { type: 'batch' as const, meshes, totalSoFar: meshes.length };
    });
    const session = new DemeshSession(source, { geometryProcessor: processor });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await session.simplify(ids, NaN);
      expect(result.skipped).toEqual(ids.map((expressId) => ({ expressId, reason: 'invalid-geometry' })));
      expect(result.elements).toEqual([]);
      const reasons = 'not convex 1, too thin 1, filled 1, face inside 1, host open 1, complexity limit 1, open 15';
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(
        `before simplification (${reasons}): ${ids.slice(0, 20).map((id) => '#' + id).join(', ')}, ...`,
      ));
    } finally {
      warn.mockRestore();
      session.destroy();
    }
  });


  it('never takes the host frame from a malformed or impossibly distant opening', () => {
    const host = [mesh(brick(-1, -1, 2, 2, 2))];
    const clear = [mesh(brick(4, 4, 1, 1, 1))];
    const badIndex = mesh(brick(2, 2, 1, 1, 1));
    badIndex.indices[0] = badIndex.positions.length / 3;
    const far = mesh(brick(2, 2, 1, 1, 1));
    far.positions[0] = 1e30;
    for (const bad of [badIndex, far]) {
      expect(checkOpenings(host, [[bad], clear])).toBe('open');
      expect(checkOpenings(host, [clear, [bad]])).toBe('open');
      expect(checkOpenings(host, [clear])).toBeNull();
    }
  });

  it('keeps the host for an open, invalid or too thin cutter', () => {
    const host = [mesh(brick(4, 4, 1, 1, 1))];
    const box = brick(0, 0, 1, 1, 1);
    expect(cutFailure(host, [mesh(box.slice(9))])).toBe('open');
    expect(cutFailure(host, [mesh([...box, 1, 2, 3])])).toBe('open');
    expect(cutFailure(host, [mesh([NaN, ...box.slice(1)])])).toBe('open');
    expect(cutFailure(host, [mesh(brick(0, 0, 0.0005, 1, 1))])).toBe('too thin');
  });
});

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
    const source = onSite(x, SQUARE);
    const { skipped, renderMeshes, bytes, report } = await run(source, 1);
    expect(skipped).toEqual([]);
    expect(report).toMatchObject({ warnings: [], skipped: [], strippedOpeningCount: 3 });
    for (const id of [WALL, WALL_B]) expect(await volume(bytes, id)).toBeCloseTo(volumeOf(renderMeshes, id), 4);
    expect(await volume(bytes, WALL)).toBeLessThan(SOLID - 0.1);
    expect(await volume(bytes, OPENING)).toBe(0);
  });

  const asIs = (...ids: number[]) => ids.map((expressId) => ({ expressId, reason: 'invalid-geometry' }));
  const KEPT = `kept the original shape of 2 opening(s), because they cut an element that keeps its own: #${OPENING}, #${OPENING_B}`;

  // A failed cut of the engine leaves the wall as `skipVoids` does.
  it.each<[string, string]>([
    ['a slot that only reaches the face', "#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,#28,0.8,0.125);\n#28=IFCAXIS2PLACEMENT2D(#29,$);\n#29=IFCCARTESIANPOINT((0.,0.0625));"],
    ['a hole inside the wall', '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.1);'],
    ['a notch at the end of the wall', "#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,#28,1.,1.);\n#28=IFCAXIS2PLACEMENT2D(#29,$);\n#29=IFCCARTESIANPOINT((1.95,0.));"],
  ])('tells a cut wall from an uncut one: %s', async (_name, profile) => {
    const source = onSite(100, model().replace('#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.4);', () => profile));
    for (const [processor, answer] of [[gp, true], [gross, false]] as const) {
      const { meshes } = await processor.process(source);
      expect(isCut(meshes.filter((m) => m.expressId === WALL), meshes.filter((m) => m.expressId === OPENING))).toBe(answer);
    }
  });

  const PROFILE = '#27=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.4);';
  const AT = '#23=IFCCARTESIANPOINT((0.5,0.,1.));';
  it('retains the host and its L-shaped cutter before simplification', async () => {
    const profile = `#27=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#270);
#270=IFCPOLYLINE((#271,#272,#273,#274,#275,#276,#271));
#271=IFCCARTESIANPOINT((-0.5,-0.3));
#272=IFCCARTESIANPOINT((0.5,-0.3));
#273=IFCCARTESIANPOINT((0.5,0.3));
#274=IFCCARTESIANPOINT((0.,0.3));
#275=IFCCARTESIANPOINT((0.,0.2));
#276=IFCCARTESIANPOINT((-0.5,0.2));`;
    const source = onSite(100, model().replace(PROFILE, () => profile));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await run(source, 1, {}, [WALL, WINDOW]);
      expect(result.skipped).toEqual(asIs(WALL));
      expect(result.report.strippedOpeningCount).toBe(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('before simplification (not convex 1): #10'));
    } finally {
      warn.mockRestore();
    }
  });

  // The volume of the wall with and without its opening differs by this much.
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
  ])('simplifies the wall of the file when the supplied one is not cut: %s', async (_name, changes, lost) => {
    const source = onSite(100, changes.reduce((text, [from, to]) => text.replace(from, () => to), model()));
    const cut = await volume(source, WALL);
    expect(SOLID - cut).toBeCloseTo(lost, 5);
    const own = await volume((await run(source, 1)).bytes, WALL);
    expect(own).toBeCloseTo(cut, 3);
    // The processor that made the meshes may skip every cut, so it is not asked. The last one meshes the file itself.
    const uncut = await gross.process(source);
    if (lost === 0.055419) {
      expect(cutFailure(uncut.meshes.filter((m) => m.expressId === WALL),
        uncut.meshes.filter((m) => m.expressId === OPENING))).toBe('face inside');
      const fourth = await run(source, 4, {}, [WALL, WINDOW]);
      if (fourth.skipped.some((entry) => entry.expressId === WALL)) {
        expect(fourth.report.strippedOpeningCount).toBe(0);
        expect(await volume(fourth.bytes, WALL)).toBeCloseTo(cut, 5);
      } else {
        expect(fourth.report.replaced).toContain(WALL);
        expect(await volume(fourth.bytes, WALL)).toBeLessThan(SOLID - 0.04);
      }
    }
    for (const options of [{ ...uncut, geometryProcessor: gross }, { ...uncut, geometryProcessor: gp }, { geometryProcessor: gross }]) {
      const { skipped, bytes, report } = await run(source, 1, options, [WALL, OPENING, WINDOW]);
      expect(skipped).toEqual([]);
      expect(report).toMatchObject({ skipped: [], warnings: [] });
      expect(await volume(bytes, WALL)).toBeCloseTo(own, 6);
    }
  });

  /** An opening that is a box, and the walls with the same volume, surface and bounds that do not fit it. */
  const box = (at: string, x: number, z: number) => model()
    .replace(AT, () => `#23=IFCCARTESIANPOINT((${at}));`).replace(PROFILE, () => `#27=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${x},0.5);`)
    .replace('#26=IFCEXTRUDEDAREASOLID(#27,#7,#8,1.5);', () => `#26=IFCEXTRUDEDAREASOLID(#27,#7,#8,${z});`);
  /** The round hole of the model gets fewer corners, which fills its rim. This one stays as it is. */
  const SQUARE = box('0.5,0.,1.', 1.2, 1.5);
  const TWO = box('-1.,0.,1.', 0.6, 0.8).replace("'SweptSolid',(#26));", () => `'SweptSolid',(#26,#270));
#270=IFCEXTRUDEDAREASOLID(#27,#272,#8,0.8);
#272=IFCAXIS2PLACEMENT3D(#273,$,$);
#273=IFCCARTESIANPOINT((2.,0.,0.));`);
  it.each<[string, string, string, number]>([
    ['a wall from before its window moved by 1 m', box('0.5,0.,1.', 1.2, 1.5), box('-0.5,0.,1.', 1.2, 1.5), 2.55],
    ['one opening of the same size as the two in the file', TWO, box('0.,0.,0.3', 0.4, 2.4), 2.76],
  ])('simplifies the wall of the file, not %s', async (_name, inFile, inMemory, size) => {
    const source = onSite(100, inFile);
    const file = await gp.process(source);
    const other = (await gp.process(onSite(100, inMemory))).meshes.filter((m) => m.expressId === WALL);
    for (const meshes of [file.meshes, other]) expect(volumeOf(meshes, WALL)).toBeCloseTo(size, 5);
    const meshes = [...file.meshes.filter((m) => m.expressId !== WALL), ...other];
    const { skipped, bytes, renderMeshes } = await run(source, 1, { meshes, coordinateInfo: file.coordinateInfo }, [WALL, OPENING, WINDOW]);
    expect(skipped).toEqual([]);
    const hole = (meshes: readonly MeshData[]) => [...new Set(meshes.filter((m) => m.expressId === WALL)
      .flatMap((m) => [...m.positions].filter((_, i) => i % 3 === 0).map((x) => (x + (m.origin?.[0] ?? 0)).toFixed(4))))].sort();
    const right = hole(file.meshes);
    expect(hole(other)).not.toEqual(right);
    expect(hole((await gp.process(bytes)).meshes)).toEqual(right);
    expect(hole(renderMeshes)).toEqual(right);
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

  // An export leaves an opening that a window refers to without a shape. The wall already has its hole.
  it.each<[string, (bytes: Uint8Array) => Uint8Array]>([
    ['', (bytes) => bytes],
    [', next to one with a shape', (bytes) => new TextEncoder().encode(new TextDecoder().decode(bytes).replace('ENDSEC;\nEND-ISO', () => `#9001=IFCOPENINGELEMENT('0open30000000000000000',$,'New',$,$,#9002,#9005,$,$);
#9002=IFCLOCALPLACEMENT(#11,#9003);
#9003=IFCAXIS2PLACEMENT3D(#9004,$,$);
#9004=IFCCARTESIANPOINT((-1.,0.,1.));
#9005=IFCPRODUCTDEFINITIONSHAPE($,$,(#9006));
#9006=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#9007));
#9007=IFCEXTRUDEDAREASOLID(#9008,#7,#8,1.);
#9008=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);
#9009=IFCRELVOIDSELEMENT('0void30000000000000000',$,$,$,#10,#9001);
ENDSEC;\nEND-ISO`))],
  ])('keeps the hole of an opening without a shape when the supplied meshes never had it%s', async (_name, change) => {
    const uncut = await gross.process(onSite(100, box('0.5,0.,1.', 1.2, 1.5)));
    const { bytes, report } = await run(onSite(100, box('0.5,0.,1.', 1.2, 1.5)), 1, uncut, [WALL, OPENING, WINDOW]);
    expect(report).toMatchObject({ skipped: [], strippedOpeningCount: 1 });
    const source = change(bytes);
    expect(await volume(source, WALL)).toBeCloseTo(source === bytes ? 2.55 : 2.55 - 0.125, 4);
    const own = await run(source, 1, {}, [WALL]);
    const second = await run(source, 1, uncut, [WALL]);
    expect(second.skipped).toEqual([]);
    expect(await volume(second.bytes, WALL)).toBeCloseTo(await volume(own.bytes, WALL), 4);
    if (source === bytes) expect(await volume(second.bytes, WALL)).toBeCloseTo(2.55, 4);
  });

  const SECOND = 9001, KNOB = 9010;
  /** A wall with two windows at one height. The simplifier closes the second one to save triangles. */
  const TWIN = SQUARE.replace('ENDSEC;\nEND-ISO', () => `#9001=IFCOPENINGELEMENT('0open30000000000000000',$,'Second',$,$,#9002,#9005,$,$);
#9002=IFCLOCALPLACEMENT(#11,#9003);
#9003=IFCAXIS2PLACEMENT3D(#9004,$,$);
#9004=IFCCARTESIANPOINT((-1.3,0.,1.));
#9005=IFCPRODUCTDEFINITIONSHAPE($,$,(#9006));
#9006=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#9007));
#9007=IFCEXTRUDEDAREASOLID(#9008,#7,#8,1.);
#9008=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.5,0.5);
#9009=IFCRELVOIDSELEMENT('0void30000000000000000',$,$,$,#10,#9001);
ENDSEC;\nEND-ISO`);
  /** With a round knob on top, whose triangles go first: level 1 keeps both windows. */
  const withKnob = (text: string) => text.replace("'SweptSolid',(#16));", () => `'SweptSolid',(#16,#${KNOB}));
#${KNOB}=IFCEXTRUDEDAREASOLID(#9013,#9011,#8,0.1);
#9011=IFCAXIS2PLACEMENT3D(#9012,$,$);
#9012=IFCCARTESIANPOINT((-1.5,0.,3.));
#9013=IFCCIRCLEPROFILEDEF(.AREA.,$,$,0.1);`);
  const inMillimetres = (bytes: Uint8Array) => new TextEncoder().encode(new TextDecoder().decode(bytes)
    .replace('.LENGTHUNIT.,$', () => '.LENGTHUNIT.,.MILLI.')
    .replace(/^#\d+=IFC(CARTESIANPOINT|EXTRUDEDAREASOLID|RECTANGLEPROFILEDEF|CIRCLEPROFILEDEF)\(.*$/gm, (line) =>
      line.replace(/(?<=[(,])-?\d+\.\d*/g, (v) => (Number(v) * 1000).toFixed(3))));

  const DISCONNECTED = SQUARE.replace("'SweptSolid',(#26));", () => `'SweptSolid',(#26,#270));
#270=IFCEXTRUDEDAREASOLID(#271,#272,#8,0.1);
#271=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.1,0.5);
#272=IFCAXIS2PLACEMENT3D(#273,$,$);
#273=IFCCARTESIANPOINT((-1.85,0.,-0.55));`);

  it('accepts both disconnected holes before simplification and rounds 4.6 to box level', async () => {
    const source = onSite(100, DISCONNECTED);
    const { meshes } = await gp.process(source);
    expect(isCut(meshes.filter((m) => m.expressId === WALL), meshes.filter((m) => m.expressId === OPENING))).toBe(true);
    const session = new DemeshSession(source, { geometryProcessor: gp });
    const result = await session.simplify([WALL], 4.6);
    expect(result.skipped).toEqual([]);
    expect(session.levelOf(WALL)).toBe(5);
    session.destroy();
  });

  // Look through wall #10 perpendicular to its broad face. Measure from the
  // bottom left in the Y-up mesh, independently of the session's cut tests.
  function wallCovers(meshes: readonly MeshData[], across: number, up: number): boolean {
    const wall = meshes.filter((m) => m.expressId === WALL);
    const edge = (k: number) => Math.min(...wall.map(({ positions, indices, origin }) =>
      indices.reduce((min, i) => Math.min(min, positions[3 * i + k]), Infinity) + (origin?.[k] ?? 0)));
    const x = edge(0) + across, y = edge(1) + up;
    for (const { positions, indices, origin } of wall) {
      for (let i = 0; i < indices.length; i += 3) {
        const side = [0, 1, 2].map((j) => {
          const a = 3 * indices[i + j], b = 3 * indices[i + (j + 1) % 3];
          return (positions[b] - positions[a]) * (y - (origin?.[1] ?? 0) - positions[a + 1])
            - (positions[b + 1] - positions[a + 1]) * (x - (origin?.[0] ?? 0) - positions[a]);
        });
        if (side.every((v) => v > 0) || side.every((v) => v < 0)) return true;
      }
    }
    return false;
  }

  it.each<[string, Uint8Array]>([
    ['metres', onSite(100, DISCONNECTED)],
    ['distant millimetres', inMillimetres(onSite(2_600_000, DISCONNECTED))],
  ])('keeps the small hole of a two-body opening in %s (#16107)', async (_name, source) => {
    const { meshes, coordinateInfo } = await gp.process(source);
    expect(volumeOf(meshes, WALL)).toBeCloseTo(2.5475, 4);
    for (const options of [{}, { meshes, coordinateInfo }]) {
      const { skipped, bytes, report } = await run(source, 1, options, [WALL, OPENING, WINDOW]);
      expect(skipped).toEqual(asIs(WALL));
      expect(report.strippedOpeningCount).toBe(0);
      const readback = (await gp.process(bytes)).meshes;
      expect(wallCovers(readback, 0.657, 0.513)).toBe(false);
      expect(wallCovers(readback, 0.807, 0.513)).toBe(true);
      expect(volumeOf(readback, WALL)).toBeCloseTo(2.5475, 4);
    }
  });

  it.each<[string, Uint8Array]>([
    ['near the origin', onSite(100, TWIN)], ['2,600 km out', onSite(2_600_000, TWIN)], ['in millimetres', inMillimetres(onSite(2_600, TWIN))],
  ])('leaves a wall alone when fewer triangles would close a window: %s', async (_name, source) => {
    const before = await volume(source, WALL);
    expect(before).toBeCloseTo(2.425, 3);
    const { meshes, coordinateInfo } = await gross.process(source);
    const by = [337.123, -3.3, 211.77];
    const moved = meshes.map(({ origin = [0, 0, 0], ...m }) => ({ ...m, origin: origin.map((v, i) => v - by[i]) as [number, number, number] }));
    const shift = coordinateInfo.originShift;
    const supplied = { meshes: moved, coordinateInfo: { ...coordinateInfo, originShift: { x: shift.x + by[0], y: shift.y + by[1], z: shift.z + by[2] } } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const options of [{}, supplied]) for (const level of [1, 2, 3, 4]) {
      warn.mockClear();
      const { skipped, renderMeshes, bytes, report } = await run(source, level, options, [WALL, OPENING, SECOND, WINDOW]);
      expect(skipped).toEqual(asIs(WALL));
      const messages = warn.mock.calls.flat().filter((text) => String(text).includes('verified after simplification'));
      expect(messages).toEqual([expect.stringMatching(/1 element\(s\) in the shape they have.*\((face inside|filled|host open) 1\): #10$/)]);
      expect(renderMeshes.map((m) => m.expressId)).not.toContain(WALL);
      // Its openings were simplified in the same call. They stay with it.
      expect(report).toMatchObject({ replaced: [WINDOW], skipped: asIs(OPENING, SECOND), strippedOpeningCount: 0 });
      expect(await volume(bytes, WALL)).toBe(before);
    }
    warn.mockRestore();
    // Level 5 is a box without holes.
    const solid = await run(source, 5, supplied, [WALL]);
    expect(solid.skipped).toEqual([]);
    expect(await volume(solid.bytes, WALL)).toBeCloseTo(SOLID, 3);
  });

  it('leaves a wall alone when fewer corners would fill the rim of a round hole', async () => {
    const source = onSite(100);
    for (const level of [1, 2, 3, 4]) expect((await run(source, level, {}, [WALL, WINDOW])).skipped).toEqual(asIs(WALL));
  });

  it('keeps the level an element has when the next one would close a window', async () => {
    const source = onSite(100, withKnob(TWIN));
    const session = new DemeshSession(source, { geometryProcessor: gp });
    const first = await session.simplify([WALL, WALL_B]);
    expect(first.skipped).toEqual([]);
    const { bytes } = await session.exportIfc();
    expect(await volume(bytes, WALL)).toBeCloseTo(await volume(source, WALL), 3);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const second = await session.simplify([WALL, WALL_B]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`1 element\\(s\\) in the shape they have.*: #${WALL}$`)));
    warn.mockRestore();
    expect(second.skipped).toEqual(asIs(WALL));
    expect(second.elements.map((el) => [el.expressId, el.level])).toEqual([[WALL_B, 2]]);
    expect(second.renderMeshes.map((m) => m.expressId)).toEqual([WALL_B]);
    expect([WALL, WALL_B].map((id) => session.levelOf(id))).toEqual([1, 2]);
    const wall = session.getSimplifiedGeometry().find((el) => el.expressId === WALL)!;
    expect(wall.indices.length / 3).toBe(first.elements.find((el) => el.expressId === WALL)!.trisAfter);
    const again = await session.exportIfc();
    expect([...again.report.replaced].sort()).toEqual([WALL, WALL_B]);
    expect(await volume(again.bytes, WALL)).toBe(await volume(bytes, WALL));
    expect(await volume(again.bytes, SECOND)).toBe(0);
  });

  it('returns the wall of the file in the frame of the supplied meshes, with its own numbers', async () => {
    const source = onSite(2_600_000, SQUARE);
    const { meshes, coordinateInfo } = await gross.process(source);
    const by = [337.123, -3.3, 211.77];
    const moved = meshes.map(({ origin = [0, 0, 0], ...m }) => ({ ...m, origin: origin.map((v, i) => v - by[i]) as [number, number, number] }));
    const session = new DemeshSession(source, {
      geometryProcessor: gp, meshes: moved, coordinateInfo: { ...coordinateInfo, originShift: { x: by[0], y: by[1], z: by[2] } },
    });
    const { elements, renderMeshes } = await session.simplify([WALL, WINDOW], 1);
    for (const id of [WALL, WINDOW]) {
      const here = placesOf(renderMeshes).get(id)!;
      placesOf(moved).get(id)!.forEach((v, i) => expect(here[i]).toBeCloseTo(v, 4));
    }
    const triangles = (of: readonly MeshData[]) => of.filter((m) => m.expressId === WALL).reduce((n, m) => n + m.indices.length / 3, 0);
    const cut = triangles((await gp.process(source)).meshes);
    expect(cut).toBeGreaterThan(triangles(moved));
    expect(elements.find((el) => el.expressId === WALL)?.trisBefore).toBe(cut);
  });

  it('uses the detail of the processor passed with the meshes, and leaves out what the caller left out', async () => {
    const coarse = new GeometryProcessor({ tessellationQuality: 'lowest' });
    await coarse.init();
    const source = onSite(100, withKnob(SQUARE));
    const { meshes, coordinateInfo } = await coarse.process(source);
    const session = new DemeshSession(source, { meshes: meshes.filter((m) => m.expressId !== WALL_B), coordinateInfo, geometryProcessor: coarse });
    const { elements, skipped } = await session.simplify([WALL, WALL_B], 1);
    expect(elements.map((el) => [el.expressId, el.trisBefore])).toEqual([[WALL, meshes.filter((m) => m.expressId === WALL).reduce((n, m) => n + m.indices.length / 3, 0)]]);
    expect(skipped).toEqual([{ expressId: WALL_B, reason: 'no-records' }]);
    coarse.dispose();
  });

  it('lets go of the supplied meshes when it is destroyed', async () => {
    const source = onSite(100);
    const { meshes, coordinateInfo } = await gp.process(source);
    const session = new DemeshSession(source, { meshes, coordinateInfo, geometryProcessor: gp });
    await session.simplify([WALL], 1);
    const holds = (value: unknown, seen = new Set<unknown>([gp, source])): boolean => {
      if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) return false;
      seen.add(value);
      if (value === meshes || (value instanceof Map && value.size > 0)) return true;
      return Object.values(value).some((v) => holds(v, seen));
    };
    expect(holds(session)).toBe(true);
    session.destroy();
    expect(holds(session)).toBe(false);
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

  it('answers as a new one when it is used again after destroy(), whenever that came', async () => {
    const source = onSite(100, SQUARE);
    const uncut = await gross.process(source);
    for (let ticks = 0; ticks < 20; ticks++) {
      const session = new DemeshSession(source, { ...uncut, geometryProcessor: gp });
      await session.simplify([WALL], 1);
      const pending = session.simplify([WALL_B], 1).catch(() => {
        // swallow-ok: destroy() intentionally rejects the superseded simplify() call
      });
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      session.destroy();
      await pending;
      expect((await session.simplify([WALL, WALL_B], 1)).skipped, `after ${ticks} ticks`).toEqual([]);
    }
  });

  it.each<[number, boolean]>([[100, true], [2_600_000, true], [100, false]])('loads the file once for all checks, site at x = %d, whole frame stated: %s', async (x, stated) => {
    const source = onSite(x, SQUARE);
    for (const processor of [gp, gross]) {
      const { meshes, coordinateInfo } = await processor.process(source);
      const session = new DemeshSession(source, {
        geometryProcessor: gp, meshes: meshes.filter((m) => m.expressId === WALL || m.expressId === WINDOW), coordinateInfo: stated ? coordinateInfo : {},
      });
      const load = vi.spyOn(GeometryProcessor.prototype, 'process');
      for (const level of [1, 2, 3]) expect((await session.simplify([WALL, WINDOW], level)).skipped).toEqual([]);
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
    const first = await run(onSite(100, SQUARE), 1);
    const second = await run(first.bytes, 2);
    expect(second.skipped).toEqual([]);
    expect([...second.report.replaced].sort()).toEqual([WALL, WINDOW, WALL_B]);
  });
});
