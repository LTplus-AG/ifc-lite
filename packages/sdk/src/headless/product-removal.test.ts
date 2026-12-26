/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { createHeadlessStoreAdapter } from './headless-backend-store.js';
import type { HeadlessBackendOptions } from './options.js';
// The helpers are not part of @ifc-lite/create's public surface; the test reads the store through them directly.
import { AnchorEntityReader } from '../../../create/src/in-store/resolve-anchor.js';
import { placementInAncestor, refId, type Frame3 } from '../../../create/src/in-store/host-geometry-frame.js';

/** Wall #20 (shape #30, placement #10 which wall #21's placement #22 is relative to) voided by opening #40 that door #60 fills. */
function model(schema: 'IFC4X3' | 'IFC4' | 'IFC2X3', options: { sharedMaterial?: boolean; sharedShape?: boolean; isolatedHost?: boolean; doorOnOpening?: boolean; otherAssociation?: boolean; rotated?: boolean } = {}): string {
  const related = options.sharedMaterial ? '(#20,#21)' : '(#20)';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('t.ifc','2026-12-03T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#2,$);
#10=IFCLOCALPLACEMENT(#3,#11);
#11=IFCAXIS2PLACEMENT3D(#12,${options.rotated ? '#13,#14' : '$,$'});
#12=IFCCARTESIANPOINT((${options.rotated ? '123456.789,-98765.4321,12.5' : '1.,0.,0.'}));
#13=IFCDIRECTION((0.,0.,1.));
#14=IFCDIRECTION((0.6,0.8,0.));
#20=IFCWALL('0000000000000000000020',$,'W20',$,$,#10,#30,$,$);
#21=IFCWALL('0000000000000000000021',$,'W21',$,$,#22,${options.sharedShape ? '#30' : '#36'},$,$);
#22=IFCLOCALPLACEMENT(${options.isolatedHost ? '#3' : '#10'},#2);
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#32));
#32=IFCEXTRUDEDAREASOLID($,#2,$,3.);
#36=IFCPRODUCTDEFINITIONSHAPE($,$,(#37));
#37=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#38));
#38=IFCEXTRUDEDAREASOLID($,#2,$,4.);
#40=IFCOPENINGELEMENT('0000000000000000000040',$,'O',$,$,#41,#43,$,$);
#41=IFCLOCALPLACEMENT(#10,${options.rotated ? '#46' : '#2'});
#46=IFCAXIS2PLACEMENT3D(#47,#13,#48);
#47=IFCCARTESIANPOINT((0.5,0.2,0.1));
#48=IFCDIRECTION((1.,1.,0.));
#49=IFCAXIS2PLACEMENT3D(#101,#102,#103);
#101=IFCCARTESIANPOINT((0.3,0.7,0.));
#102=IFCDIRECTION((0.,0.,1.));
#103=IFCDIRECTION((0.,1.,0.));
#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#44=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#45));
#45=IFCEXTRUDEDAREASOLID($,#2,$,1.);
#50=IFCRELVOIDSELEMENT('0000000000000000000050',$,$,$,#20,#40);
#60=IFCDOOR('0000000000000000000060',$,'D',$,$,#61,#63,$,$);
#61=IFCLOCALPLACEMENT(${options.doorOnOpening || options.rotated ? '#41' : '$'},${options.rotated ? '#49' : '#2'});
#63=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));
#64=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#65));
#65=IFCEXTRUDEDAREASOLID($,#2,$,2.);
#70=IFCRELFILLSELEMENT('0000000000000000000070',$,$,$,#40,#60);
#90=IFCWALL('0000000000000000000090',$,'W90',$,$,#91,#94,$,$);
#91=IFCLOCALPLACEMENT(#3,#92);
#92=IFCAXIS2PLACEMENT3D(#93,$,$);
#93=IFCCARTESIANPOINT((9.,0.,0.));
#94=IFCPRODUCTDEFINITIONSHAPE($,$,(#95));
#95=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#96));
#96=IFCEXTRUDEDAREASOLID($,#2,$,5.);
#80=IFCMATERIAL('Brick');
#81=IFCMATERIALLAYER(#80,0.2,$);
#82=IFCMATERIALLAYERSET((#81),$);
#83=IFCMATERIALLAYERSETUSAGE(#82,.AXIS2.,.POSITIVE.,0.);
#84=IFCRELASSOCIATESMATERIAL('0000000000000000000084',$,$,$,${related},#83);
${options.otherAssociation ? "#85=IFCRELASSOCIATESMATERIAL('0000000000000000000085',$,$,$,(#21),#83);\n" : ''}ENDSEC;
END-ISO-10303-21;
`;
}

const session = (schema: 'IFC4' | 'IFC2X3', options?: Parameters<typeof model>[1]) => open(model(schema, options), schema);

async function open(content: string, schema: 'IFC4X3' | 'IFC4' | 'IFC2X3') {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(content).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const exported = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true, timeStamp: '2026-12-03T00:00:00' }).content);
  const has = (id: number) => new RegExp(`^#${id}=`, 'm').test(exported());
  // Removal enters through the SDK store adapter's `removeEntity`, the path a script or the CLI takes.
  const adapter = createHeadlessStoreAdapter(store, 'm', () => editor, () => undefined, () => undefined, {} as HeadlessBackendOptions);
  const ids = () => new Set([...exported().matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const remove = (id: number): number[] => {
    const before = ids();
    adapter.removeEntity({ modelId: 'm', expressId: id });
    const after = ids();
    return [...before].filter(i => !after.has(i));
  };
  const undo = () => undoRecordedMutationOperations(view, 1, () => { throw new Error('Removal must record one compound'); });
  const related = (id: number) => [new AnchorEntityReader(store, view).entity(id)?.attributes[4]].flat().map(refId);
  return { store, view, editor, exported, has, ids, remove, undo, related };
}

describe.each(['IFC4', 'IFC2X3'] as const)('removing a product retires what only it used (#12372, %s)', schema => {
  it('retires its shape, representations and items, and its placement with the axis placement it owned', async () => {
    const s = await session(schema);
    const removed = s.remove(90);
    const owned = [90, 91, 92, 93, 94, 95, 96];
    for (const id of owned) expect(removed, `#${id}`).toContain(id);
    for (const id of owned) expect(s.has(id), `#${id} in export`).toBe(false);
    for (const id of [2, 3, 5, 20]) expect(s.has(id), `#${id} kept`).toBe(true);
  });

  it('keeps a placement another product is relative to (with its axis placement) and a shape another product shares', async () => {
    const s = await session(schema, { sharedShape: true });
    const removed = s.remove(20);
    expect(removed).not.toContain(10);
    expect(s.has(11)).toBe(true);
    expect(removed).not.toContain(30);
    expect(s.has(10)).toBe(true);
    expect(s.has(30)).toBe(true);
    expect(s.has(31)).toBe(true);
  });

  it('removes the opening that voided it with its own shape, placement and void relationship, and keeps the door it filled', async () => {
    const s = await session(schema);
    s.remove(20);
    for (const id of [40, 41, 43, 44, 45, 50, 70]) expect(s.has(id), `#${id}`).toBe(false);
    expect(s.has(60)).toBe(true);
    expect(s.has(61)).toBe(true);
    expect(s.has(63)).toBe(true);
    expect(s.exported()).not.toMatch(/IFCRELFILLSELEMENT|IFCRELVOIDSELEMENT/);
  });

  it('retires the host placement once the opening placement that was relative to it is gone', async () => {
    const s = await session(schema, { isolatedHost: true });
    expect(s.remove(20)).toEqual(expect.arrayContaining([10, 11, 12, 41]));
  });

  it('re-parents a filling door onto the opening placement\'s parent so the opening placement and the host placement retire', async () => {
    const s = await session(schema, { isolatedHost: true, doorOnOpening: true });
    const removed = s.remove(20);
    expect(removed).toEqual(expect.arrayContaining([40, 41, 10]));
    expect(s.has(60)).toBe(true);
    expect(s.has(61)).toBe(true);
  });

  it.each([[false, true], [true, true], [true, false]])('keeps the filling door\'s world frame when its opening goes (rotated: %s, host placement free: %s)', async (rotated, isolatedHost) => {
    const s = await session(schema, { isolatedHost, doorOnOpening: true, rotated });
    const world = () => placementInAncestor(new AnchorEntityReader(s.store, s.view), 61, null) as Frame3;
    const before = world();
    s.remove(20);
    const after = world();
    expect(after).not.toBeNull();
    const magnitude = 1 + Math.max(...before.o.map(Math.abs));
    for (const key of ['o', 'x', 'y', 'z'] as const) for (let i = 0; i < 3; i++) {
      expect(Math.abs(after[key][i] - before[key][i]), `${key}[${i}]`).toBeLessThan(1e-9 * magnitude);
    }
    expect(s.has(41)).toBe(false);
    expect(s.has(10)).toBe(!isolatedHost);
    if (rotated) expect(before.x[0]).not.toBeCloseTo(1, 3);
    s.undo();
    expect(world()).toEqual(before);
  });

  it('retires the axis placement a re-parented filling door replaced, and keeps a shared one', async () => {
    const own = await session(schema, { isolatedHost: true, doorOnOpening: true, rotated: true });
    const removed = own.remove(20);
    expect(removed).toEqual(expect.arrayContaining([49, 101, 102, 103]));
    for (const id of [49, 101, 102, 103]) expect(own.has(id)).toBe(false);
    own.undo();
    for (const id of [49, 101, 102, 103]) expect(own.has(id)).toBe(true);
    const shared = await session(schema, { isolatedHost: true, doorOnOpening: true });
    shared.remove(20);
    expect(shared.has(2)).toBe(true);
  });

  it('drops the void and fill relationships and takes the product out of a shared association', async () => {
    const s = await session(schema, { sharedMaterial: true });
    s.remove(20);
    expect([50, 70].map(id => s.view.isDeleted(id))).toEqual([true, true]);
    expect(s.related(84)).toEqual([21]);
  });

  it('keeps a usage another association still names when the product was the only object of its own', async () => {
    const s = await session(schema, { otherAssociation: true });
    s.remove(20);
    expect(s.view.isDeleted(84)).toBe(true);
    expect(s.view.isDeleted(83)).toBe(false);
    expect(s.has(85)).toBe(true);
  });

  it('retires the material usage and its association when the product was the only one associated', async () => {
    const s = await session(schema);
    s.remove(20);
    expect(s.has(84)).toBe(false);
    expect(s.has(83)).toBe(false);
    expect(s.has(82)).toBe(true);
    expect(s.has(80)).toBe(true);
  });

  it('keeps the usage and association, minus the product, when another product is still associated', async () => {
    const s = await session(schema, { sharedMaterial: true });
    const removed = s.remove(20);
    expect(removed).not.toContain(83);
    expect(removed).not.toContain(84);
    expect(s.exported()).toMatch(/^#84=IFCRELASSOCIATESMATERIAL\([^)]*,\(#21\),#83\);$/m);
    expect(s.has(83)).toBe(true);
  });

  it('restores every retired record on undo (export byte-identical)', async () => {
    const s = await session(schema);
    const before = s.exported();
    s.remove(20);
    expect(s.exported()).not.toBe(before);
    expect(s.undo()).toBeGreaterThan(0);
    expect(s.exported()).toBe(before);
  });

  it('takes the fill relationship with a deleted door and leaves the opening and its void', async () => {
    const s = await session(schema);
    const before = s.exported();
    const removed = s.remove(60);
    expect(removed).toContain(70);
    // The exporter already omits a relationship that names a deleted door, so the model state is the oracle.
    expect(s.view.isDeleted(70)).toBe(true);
    expect(s.has(70)).toBe(false);
    for (const id of [40, 50, 20]) expect(s.has(id), `#${id} kept`).toBe(true);
    expect(s.exported()).not.toMatch(/IFCRELFILLSELEMENT/);
    s.undo();
    expect(s.exported()).toBe(before);
  });

  it('removes a non-product record alone', async () => {
    const s = await session(schema);
    expect(s.remove(12)).toEqual([12]);
  });

  it('answers an empty list for a record that is already gone', async () => {
    const s = await session(schema);
    s.remove(20);
    expect(s.remove(20)).toEqual([]);
  });
});

/** The records of `model` plus what hangs on wall #20 besides its opening: projection #200 through #210, and surface features
 * #220 (placed at #221..#223, relative to the wall) and #224 (on the wall's own placement #10) through one relationship, #230.
 * `secondHost` also ties #220 to wall #90, and `nested` ties surface feature #240 to the projection. */
function hostedModel(options: { secondHost?: boolean; nested?: boolean } = {}, schema: 'IFC4X3' | 'IFC4' = 'IFC4X3'): string {
  const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;
  return model(schema).replace('ENDSEC;\nEND-ISO', `#200=IFCPROJECTIONELEMENT(${guid(200)},$,'P',$,$,#201,$,$,$);
#201=IFCLOCALPLACEMENT(#10,#202);
#202=IFCAXIS2PLACEMENT3D(#203,$,$);
#203=IFCCARTESIANPOINT((0.4,0.,0.));
#210=IFCRELPROJECTSELEMENT(${guid(210)},$,$,$,#20,#200);
#220=IFCSURFACEFEATURE(${guid(220)},$,'S1',$,$,#221,$,$,$);
#221=IFCLOCALPLACEMENT(#10,#222);
#222=IFCAXIS2PLACEMENT3D(#223,$,$);
#223=IFCCARTESIANPOINT((0.2,0.,0.));
#224=IFCSURFACEFEATURE(${guid(224)},$,'S2',$,$,#10,$,$,$);
#230=IFCRELADHERESTOELEMENT(${guid(230)},$,$,$,#20,(#220,#224));
${options.secondHost ? `#231=IFCRELADHERESTOELEMENT(${guid(231)},$,$,$,#90,(#220));\n` : ''}${options.nested ? `#240=IFCSURFACEFEATURE(${guid(240)},$,'S3',$,$,#241,$,$,$);
#241=IFCLOCALPLACEMENT(#201,#242);
#242=IFCAXIS2PLACEMENT3D(#243,$,$);
#243=IFCCARTESIANPOINT((0.1,0.,0.));
#250=IFCRELADHERESTOELEMENT(${guid(250)},$,$,$,#200,(#240));\n` : ''}ENDSEC;\nEND-ISO`);
}

describe('removing a product takes the features it hosts (#14626)', () => {
  const hosted = (options?: Parameters<typeof hostedModel>[0]) => open(hostedModel(options), 'IFC4X3');

  it('removes projections and every surface feature of the SET, with their placements and relationships', async () => {
    const s = await hosted();
    const removed = s.remove(20);
    for (const id of [40, 50, 200, 201, 202, 203, 210, 220, 221, 222, 223, 224, 230]) expect(removed, `#${id}`).toContain(id);
    expect(s.exported()).not.toMatch(/IFCPROJECTIONELEMENT|IFCSURFACEFEATURE|IFCRELPROJECTSELEMENT|IFCRELADHERESTOELEMENT/);
  });

  it('restores them all on undo (export byte-identical)', async () => {
    const s = await hosted({ nested: true });
    const before = s.exported();
    s.remove(20);
    s.undo();
    expect(s.exported()).toBe(before);
  });

  it('leaves a product that is relative to the placement a feature shares with the host', async () => {
    const s = await hosted();
    s.remove(20);
    // Wall #21 is relative to #10, which was also the placement of surface feature #224.
    expect(s.exported()).toMatch(/^#22=IFCLOCALPLACEMENT\(#10,#2\);$/m);
    expect(s.has(10)).toBe(true);
  });

  it('keeps a feature that another host still has, until that one goes too', async () => {
    const s = await hosted({ secondHost: true });
    s.remove(20);
    expect([220, 221, 231].map(s.has)).toEqual([true, true, true]);
    expect([224, 230].map(s.has)).toEqual([false, false]);
    s.remove(90);
    expect([220, 221, 231].map(s.has)).toEqual([false, false, false]);
  });

  it('takes a surface feature on a projection along, and leaves no record of its own', async () => {
    const s = await hosted({ nested: true });
    const before = s.ids();
    s.remove(20);
    for (const id of [200, 240, 241, 242, 243, 250]) expect(s.has(id), `#${id}`).toBe(false);
    expect([...s.ids()].filter(id => !before.has(id))).toEqual([]);
  });

  // Twin of `ifc4_without_the_adheres_relationship_keeps_the_features` in rust/export/src/plan/delete_tests.rs.
  it('keeps the surface features in an IFC4 file, whose schema has no such relationship', async () => {
    const s = await open(hostedModel({}, 'IFC4'), 'IFC4');
    const removed = s.remove(20);
    for (const id of [220, 221, 222, 223, 224]) expect(s.has(id), `#${id}`).toBe(true);
    expect(s.has(230), 'it names the deleted host').toBe(false);
    for (const id of [40, 50, 200, 210]) expect(removed, `#${id}`).toContain(id);
  });

  it('leaves the host and the other surface features when one is removed', async () => {
    const s = await hosted();
    s.remove(220);
    expect([20, 224].map(s.has)).toEqual([true, true]);
    expect(s.exported()).toMatch(/^#230=IFCRELADHERESTOELEMENT\(.*,#20,\(#224\)\);$/m);
  });
});

// Twin of `an_opening_goes_once_nothing_it_voids_is_left` in rust/export/src/plan/delete_tests.rs.
describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('removing only the relationship to the host (#14854, %s)', schema => {
  const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

  it('takes the opening that no other element has, and keeps the host and the door, in one undo step', async () => {
    const s = await open(model(schema, { doorOnOpening: true, rotated: true }), schema);
    const world = () => placementInAncestor(new AnchorEntityReader(s.store, s.view), 61, null) as Frame3;
    const before = s.exported(), frame = world();
    const removed = s.remove(50);
    expect(removed).toEqual(expect.arrayContaining([40, 41, 43, 44, 45, 46, 47, 48, 50, 70]));
    for (const id of [10, 11, 20, 21, 22, 30, 60, 61, 63]) expect(s.has(id), `#${id} kept`).toBe(true);
    for (const key of ['o', 'x', 'y', 'z'] as const) for (let i = 0; i < 3; i++) {
      expect(Math.abs(world()[key][i] - frame[key][i]), `${key}[${i}]`).toBeLessThan(1e-3);
    }
    expect(s.exported()).not.toMatch(/IFCOPENINGELEMENT|IFCRELVOIDSELEMENT|IFCRELFILLSELEMENT/);
    s.undo();
    expect(s.exported()).toBe(before);
  });

  it('keeps the opening while another element has it, whichever relationship goes first', async () => {
    const second = `#51=IFCRELVOIDSELEMENT(${guid(51)},$,$,$,#90,#40);\nENDSEC;\nEND-ISO`;
    for (const [first, last] of [[50, 51], [51, 50]]) {
      const s = await open(model(schema).replace('ENDSEC;\nEND-ISO', second), schema);
      expect(s.remove(first)).toEqual([first]);
      expect(s.has(40)).toBe(true);
      expect(s.remove(last)).toEqual(expect.arrayContaining([last, 40, 43]));
      expect([20, 90].map(s.has)).toEqual([true, true]);
    }
  });
});

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('a relationship that names a wall as the opening (#14854, %s)', schema => {
  const malformed = model(schema).replace('#50=IFCRELVOIDSELEMENT(\'0000000000000000000050\',$,$,$,#20,#40);', '#50=IFCRELVOIDSELEMENT(\'0000000000000000000050\',$,$,$,#20,#90);');

  it.each([['the relationship', 50], ['the host', 20]])('removing %s keeps that wall with its placement and shape', async (_, id) => {
    expect(malformed).toContain('#20,#90);');
    const s = await open(malformed, schema);
    const before = s.exported();
    const removed = s.remove(id);
    expect(removed).toContain(50);
    for (const kept of [90, 91, 92, 93, 94, 95, 96]) expect(s.has(kept), `#${kept} kept`).toBe(true);
    if (id === 50) expect(removed).toEqual([50]);
    s.undo();
    expect(s.exported()).toBe(before);
  });
});

describe('removing only the relationship of a projection or a surface feature (#14854)', () => {
  it('takes the projection with the surface feature on it', async () => {
    const s = await open(hostedModel({ nested: true }), 'IFC4X3');
    const removed = s.remove(210);
    expect([...removed].sort((a, b) => a - b)).toEqual([200, 201, 202, 203, 210, 240, 241, 242, 243, 250]);
  });

  it('takes the surface features of the SET that no other element has, and moves nothing placed on the host', async () => {
    const s = await open(hostedModel({ secondHost: true }), 'IFC4X3');
    // #224 is on the wall's own placement #10, which the opening, the projection and wall #21 are relative to.
    const relative = () => s.exported().match(/^#\d+=IFCLOCALPLACEMENT\(#10,.*$/gm);
    const before = relative();
    const known = s.ids();
    expect([...s.remove(230)].sort((a, b) => a - b)).toEqual([224, 230]);
    expect(relative()).toEqual(before);
    expect([...s.ids()].filter(id => !known.has(id))).toEqual([]);
    s.remove(231);
    expect([220, 221, 222, 223].map(s.has)).toEqual([false, false, false, false]);
  });

  it('removes the relationship alone in an IFC4 file, whose schema does not have it', async () => {
    const s = await open(hostedModel({}, 'IFC4'), 'IFC4');
    expect(s.remove(230)).toEqual([230]);
  });
});
