/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { createSyntheticDataStore, parseModel, type IfcDataStore } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import type { EntityRef } from '../types.js';
import { HeadlessBackend, openModel, type HeadlessModelSession } from '../headless.js';
import { collectDanglingReferences } from './validate-references.js';

const HELLO_WALL = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);
const BUILDING_ARCH = new URL('../../../../apps/viewer/public/samples/building-architecture.ifc', import.meta.url);
const FZK_HAUS = new URL('../../../../tests/models/ara3d/AC20-FZK-Haus.ifc', import.meta.url);

const GEOREF_LV95 = {
  ProjectedCRS: { Name: 'EPSG:2056', GeodeticDatum: 'CH1903+', MapUnit: 'METRE' },
  MapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400 },
};
const GEOREF_UTM32 = {
  ProjectedCRS: { Name: 'EPSG:25832', GeodeticDatum: 'ETRS89', MapUnit: 'METRE' },
  MapConversion: { Eastings: 458000, Northings: 5439000, OrthogonalHeight: 110 },
};
const MUTATED_OPTS = [undefined, { includeMutations: true }] as const;

const asStep = (out: string | Uint8Array): string => (typeof out === 'string' ? out : new TextDecoder().decode(out));
const dataOf = (step: string): string => step.slice(step.indexOf('DATA;'));
const wallIds = (s: HeadlessModelSession): number[] =>
  s.bim.query().byType('IfcWall').toArray().map(e => e.ref.expressId).sort((a, b) => a - b);
const typeProp = (s: HeadlessModelSession, ref: EntityRef, psetName: string, propName: string): string | number | boolean | null =>
  s.bim.typeProperties(ref)?.properties.find(p => p.name === psetName)?.properties.find(p => p.name === propName)?.value ?? null;

async function withBackend(
  store: IfcDataStore,
  fileName: string,
  modelId: string,
  fn: (ctx: { backend: HeadlessBackend; bim: ReturnType<typeof createBimContext> }) => void | Promise<void>,
) {
  const backend = new HeadlessBackend(store, fileName, modelId);
  const bim = createBimContext({ backend });
  try { await fn({ backend, bim }); } finally { backend.dispose(); }
}

async function withSession(bytes: Uint8Array, modelId: string, fn: (s: HeadlessModelSession) => void | Promise<void>) {
  const s = await openModel(bytes, { modelId, disableWorkerScan: true });
  try { await fn(s); } finally { s.close(); }
}

async function withReopened(
  out: string | Uint8Array,
  check: (s: HeadlessModelSession, at: (expressId: number) => EntityRef) => void | Promise<void>,
): Promise<string> {
  const step = asStep(out);
  await withSession(new TextEncoder().encode(step), 'r', async s => {
    expect(collectDanglingReferences(s.store)).toEqual([]);
    await check(s, expressId => ({ modelId: 'r', expressId }));
  });
  return step;
}

function minimalStep(schema: 'IFC2X3' | 'IFC4', extra: string): Uint8Array {
  const oh = schema === 'IFC2X3' ? '#2' : '$';
  const ohRows = schema === 'IFC2X3'
    ? `#2=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,0);\n#3=IFCPERSONANDORGANIZATION(#31,#32,$);\n#31=IFCPERSON($,'Author',$,$,$,$,$,$);\n#32=IFCORGANIZATION($,'Org',$,$,$);\n#4=IFCAPPLICATION(#32,'1.0','Test','TEST');\n`
    : '';
  return new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');\nFILE_NAME('minimal.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_8',${oh},'Project',$,$,$,$,(#5),#91);\n${ohRows}#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);\n#6=IFCAXIS2PLACEMENT3D(#7,$,$);\n#7=IFCCARTESIANPOINT((0.,0.,0.));\n#8=IFCSITE('1Pbuu0tu59NfhrTsztVBK1',${oh},'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n#9=IFCRELAGGREGATES('2A_rel_proj_site_00001',${oh},$,$,#1,(#8));\n#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#91=IFCUNITASSIGNMENT((#90));\n${extra}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

describe('headless bim.export.ifc includeMutations option', () => {
  it('excludes all pending edit kinds under includeMutations:false, preserves originals, and keeps pending state intact', async () => {
    await withSession(readFileSync(HELLO_WALL), 'm', async ({ bim }) => {
      const baselineData = dataOf(asStep(bim.export.ifc()));
      const wall = bim.query().byType('IfcWall').toArray()[0];
      const windowEl = bim.query().byType('IfcWindow').toArray()[0];
      const storey = bim.store.listStoreyLevels('m')[0];
      const [origWalls, origWindows] = [bim.query().byType('IfcWall').count(), bim.query().byType('IfcWindow').count()];

      bim.mutate.setAttribute(wall.ref, 'Name', 'Pending Wall Name');
      bim.mutate.setAttribute(wall.ref, 'Description', 'Pending Wall Desc');
      bim.mutate.setProperty(wall.ref, 'Pset_WallCommon', 'FireRating', 'REI 120');
      bim.mutate.setProperty(wall.ref, 'Pset_PendingAudit', 'PendingMarker', 'SHOULD-NOT-LEAK');
      bim.store.setPositionalAttribute(wall.ref, 7, 'PENDING-TAG');
      const createdProxy = bim.store.addEntity('m', {
        type: 'IfcBuildingElementProxy',
        attributes: ['0000000000000000000001', null, 'Pending Proxy', null, null, null, null, null, null],
      });
      const createdWall = bim.store.addWall('m', storey.expressId, {
        Start: [0, 8, 0], End: [4, 8, 0], Thickness: 0.2, Height: 2.8, Name: 'Pending Added Wall',
      });
      bim.style.apply([wall.ref], '#cc2222', { name: 'PendingAlertRed' });
      expect(bim.store.removeEntity(windowEl.ref)).toBe(true);
      bim.georef.set({ ...GEOREF_LV95, rotationDegrees: 15 });
      bim.georef.setSite({ RefLatitude: 47.3769, RefLongitude: 8.5417, RefElevation: 408 });

      const unmutated = await withReopened(bim.export.ifc(undefined, { includeMutations: false }), (r, at) => {
        const rw = at(wall.ref.expressId);
        expect(r.bim.entity(rw)).toMatchObject({ name: wall.name, description: wall.description });
        expect(r.bim.attributes(rw).find(a => a.name === 'Tag')?.value ?? null).toBeNull();
        expect(r.bim.property(rw, 'Pset_WallCommon', 'FireRating')).toBeNull();
        expect(r.bim.property(rw, 'Pset_PendingAudit', 'PendingMarker')).toBeNull();
        expect(r.bim.query().byType('IfcWall').count()).toBe(origWalls);
        expect(r.bim.query().byType('IfcWindow').count()).toBe(origWindows);
        expect(r.bim.entity(at(windowEl.ref.expressId))).not.toBeNull();
        expect(r.bim.entity(at(createdProxy.expressId))).toBeNull();
        expect(r.bim.entity(at(createdWall.expressId))).toBeNull();
        expect(r.bim.georef.get()).toMatchObject({ hasGeoreference: false, ProjectedCRS: null, MapConversion: null, site: null });
      });
      expect(unmutated.slice(0, unmutated.indexOf('DATA;'))).not.toMatch(/Re-exported by ifc-lite, \d+ modification/);
      expect(dataOf(unmutated)).toBe(baselineData);
      for (const token of ['Pending Wall Name', 'PendingAlertRed', 'Pset_PendingAudit', 'EPSG:2056', 'IFCPROJECTEDCRS', '(47,22,36,']) {
        expect(unmutated).not.toContain(token);
      }

      // Pending live session state survives includeMutations:false intact.
      expect(bim.entity(wall.ref)?.name).toBe('Pending Wall Name');
      expect(bim.property(wall.ref, 'Pset_WallCommon', 'FireRating')).toBe('REI 120');
      expect(bim.query().byType('IfcWall').count()).toBe(origWalls + 1);
      expect(bim.query().byType('IfcWindow').count()).toBe(origWindows - 1);
      expect(bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:2056');

      for (const opts of MUTATED_OPTS) {
        const exported = await withReopened(bim.export.ifc(undefined, opts), (r, at) => {
          const rw = at(wall.ref.expressId);
          expect(r.bim.entity(rw)).toMatchObject({ name: 'Pending Wall Name', description: 'Pending Wall Desc' });
          expect(r.bim.attributes(rw).find(a => a.name === 'Tag')?.value).toBe('PENDING-TAG');
          expect(r.bim.property(rw, 'Pset_WallCommon', 'FireRating')).toBe('REI 120');
          expect(r.bim.property(rw, 'Pset_PendingAudit', 'PendingMarker')).toBe('SHOULD-NOT-LEAK');
          expect(r.bim.query().byType('IfcWall').count()).toBe(origWalls + 1);
          expect(r.bim.query().byType('IfcWindow').count()).toBe(origWindows - 1);
          expect(r.bim.entity(at(createdProxy.expressId))?.name).toBe('Pending Proxy');
          expect(r.bim.entity(at(createdWall.expressId))?.name).toBe('Pending Added Wall');
          expect(r.bim.georef.get()).toMatchObject({
            hasGeoreference: true,
            ProjectedCRS: { Name: 'EPSG:2056' },
            MapConversion: GEOREF_LV95.MapConversion,
          });
        });
        expect(exported).toContain('PendingAlertRed');
        expect(exported).toMatch(/#30=IFCSITE\([^;]*\(47,22,36,\d+\),\(8,32,30,\d+\),408\./);
      }
      expect(dataOf(asStep(bim.export.ifc(null, { includeMutations: false })))).toBe(baselineData);
    });
  });

  it('preserves existing properties, deleted properties, and existing IFC4 georeferencing across update, remove, and IFC2X3 conversion', async () => {
    await withSession(readFileSync(BUILDING_ARCH), 'arch', async ({ bim }) => {
      const wallRef = { modelId: 'arch', expressId: 262 };
      const origName = bim.entity(wallRef)!.name;
      const { Eastings: origE, Northings: origN } = bim.georef.get().MapConversion!;

      bim.mutate.setAttribute(wallRef, 'Name', 'Pending Outer Wall');
      bim.mutate.setProperty(wallRef, 'Pset_WallCommon', 'IsExternal', false);
      bim.mutate.deleteProperty(wallRef, 'Pset_WallCommon', 'LoadBearing');
      bim.georef.update({ MapConversion: { Eastings: 729100000, Northings: 9064000000 } });

      await withReopened(bim.export.ifc(undefined, { includeMutations: false }), (r, at) => {
        const rw = at(262);
        expect(r.bim.entity(rw)?.name).toBe(origName);
        expect(r.bim.property(rw, 'Pset_WallCommon', 'IsExternal')).toBe(true);
        expect(r.bim.property(rw, 'Pset_WallCommon', 'LoadBearing')).toBe(false);
        expect(r.bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:32760');
        expect(r.bim.georef.get().MapConversion?.Eastings).toBeCloseTo(origE, 3);
        expect(r.bim.georef.get().MapConversion?.Northings).toBeCloseTo(origN, 3);
      });

      const downgraded = asStep(bim.export.ifc(undefined, { schema: 'IFC2X3', includeMutations: false }));
      expect(downgraded).toContain("FILE_SCHEMA(('IFC2X3'))");
      expect(downgraded).not.toContain('Pending Outer Wall');

      await withReopened(bim.export.ifc(), (r, at) => {
        const rw = at(262);
        expect(r.bim.entity(rw)?.name).toBe('Pending Outer Wall');
        expect(r.bim.property(rw, 'Pset_WallCommon', 'IsExternal')).toBe(false);
        expect(r.bim.property(rw, 'Pset_WallCommon', 'LoadBearing')).toBeNull();
        expect(r.bim.georef.get().MapConversion).toMatchObject({ Eastings: 729100000, Northings: 9064000000 });
      });

      bim.georef.remove();
      await withReopened(bim.export.ifc(undefined, { includeMutations: false }), r => {
        expect(r.bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:32760');
        expect(r.bim.georef.get().MapConversion?.Eastings).toBeCloseTo(origE, 3);
      });
      await withReopened(bim.export.ifc(undefined, { includeMutations: true }), r => {
        expect(r.bim.georef.get().hasGeoreference).toBe(false);
      });
    });
  });

  it('excludes standalone IfcSite edits and IFC2X3 ePSet georeferencing under includeMutations:false', async () => {
    await withSession(readFileSync(HELLO_WALL), 'site', async ({ bim }) => {
      bim.georef.setSite({ RefLatitude: 47.3769, RefLongitude: 8.5417, RefElevation: 408 });
      await withReopened(bim.export.ifc(undefined, { includeMutations: false }), r => {
        expect(r.bim.georef.get()).toMatchObject({ hasGeoreference: false, site: null });
      });
      expect(bim.georef.get().site?.elevation).toBe(408);
      await withReopened(bim.export.ifc(), r => {
        expect(r.bim.georef.get()).toMatchObject({ source: 'IfcSite', site: { elevation: 408 } });
        expect(r.bim.georef.get().site?.latitude).toBeCloseTo(47.3769, 4);
      });
    });

    const ifc2x3Bytes = minimalStep('IFC2X3', [
      `#10=IFCWALL('3W_wall_orig_ifc2x3_01',#2,'Original IFC2X3 Wall',$,$,$,$,$);`,
      `#11=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 30'),$);`,
      `#12=IFCPROPERTYSET('2P_pset_wall_orig_0001',#2,'Pset_WallCommon',$,(#11));`,
      `#13=IFCRELDEFINESBYPROPERTIES('2R_rel_pset_orig_00001',#2,$,$,(#10),#12);`,
    ].join('\n'));
    await withSession(ifc2x3Bytes, 'm2x3', async ({ bim }) => {
      const ref = { modelId: 'm2x3', expressId: 10 };
      bim.mutate.setAttribute(ref, 'Name', 'Pending IFC2X3 Wall');
      bim.mutate.setProperty(ref, 'Pset_WallCommon', 'FireRating', 'REI 90');
      bim.georef.set(GEOREF_LV95);
      const origStep = await withReopened(bim.export.ifc(undefined, { includeMutations: false }), (r, at) => {
        expect(r.bim.entity(at(10))?.name).toBe('Original IFC2X3 Wall');
        expect(r.bim.property(at(10), 'Pset_WallCommon', 'FireRating')).toBe('REI 30');
        expect(r.bim.georef.get().hasGeoreference).toBe(false);
      });
      expect(origStep).not.toContain('ePSet_MapConversion');
      await withReopened(bim.export.ifc(), (r, at) => {
        expect(r.bim.entity(at(10))?.name).toBe('Pending IFC2X3 Wall');
        expect(r.bim.property(at(10), 'Pset_WallCommon', 'FireRating')).toBe('REI 90');
        expect(r.bim.georef.get()).toMatchObject({ ProjectedCRS: { Name: 'EPSG:2056' }, MapConversion: { Eastings: 2600000 } });
      });
    });
  });

  it('excludes pending quantities and entity retypes, avoids lazy overlay allocation on clean sessions, and preserves hasPendingChanges', async () => {
    const parsed = await parseModel(minimalStep('IFC4', [
      `#10=IFCWALL('3W_wall_qty_orig_00001',$,'Original Qty Wall','Original Desc',$,$,$,'ORIG-TAG',.STANDARD.);`,
      `#11=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);`,
      `#12=IFCPROPERTYSET('2P_pset_qty_orig_00001',$,'Pset_WallCommon',$,(#11));`,
      `#13=IFCRELDEFINESBYPROPERTIES('2R_rel_pset_qty_000001',$,$,$,(#10),#12);`,
      `#14=IFCQUANTITYLENGTH('Length',$,$,5.,$);`,
      `#15=IFCQUANTITYLENGTH('Width',$,$,0.25,$);`,
      `#16=IFCELEMENTQUANTITY('2Q_qto_wall_orig_00001',$,'BaseQuantities',$,$,(#14,#15));`,
      `#17=IFCRELDEFINESBYPROPERTIES('2R_rel_qto_orig_000001',$,$,$,(#10),#16);`,
    ].join('\n')), { disableWorkerScan: true });
    await withBackend(parsed.store, 'qty.ifc', 'qty', async ({ backend, bim }) => {
      const cleanData = dataOf(asStep(bim.export.ifc(undefined, { includeMutations: false })));
      expect(backend.getMutationView()).toBeNull();
      expect(backend.hasPendingChanges()).toBe(false);

      const view = backend.getOrCreateMutationView();
      view.setQuantity(10, 'BaseQuantities', 'Length', 9.5, QuantityType.Length);
      view.setQuantity(10, 'BaseQuantities', 'Height', 3.2, QuantityType.Length);
      view.deleteQuantity(10, 'BaseQuantities', 'Width');
      view.setEntityType(10, 'IfcBeam', 'BEAM');
      bim.mutate.setAttribute({ modelId: 'qty', expressId: 10 }, 'Name', 'Retyped Pending Beam');
      bim.mutate.setProperty({ modelId: 'qty', expressId: 10 }, 'Pset_WallCommon', 'FireRating', 'REI 120');
      bim.georef.set(GEOREF_UTM32);

      const unmutated = await withReopened(bim.export.ifc(undefined, { includeMutations: false }), (r, at) => {
        expect(r.bim.entity(at(10))).toMatchObject({ type: 'IfcWall', name: 'Original Qty Wall' });
        expect(r.bim.property(at(10), 'Pset_WallCommon', 'FireRating')).toBe('REI 60');
        expect(r.bim.quantity(at(10), 'BaseQuantities', 'Length')).toBe(5);
        expect(r.bim.quantity(at(10), 'BaseQuantities', 'Width')).toBe(0.25);
        expect(r.bim.quantity(at(10), 'BaseQuantities', 'Height')).toBeNull();
        expect(r.bim.georef.get().hasGeoreference).toBe(false);
      });
      expect(dataOf(unmutated)).toBe(cleanData);
      expect(backend.hasPendingChanges()).toBe(true);

      for (const opts of MUTATED_OPTS) {
        await withReopened(bim.export.ifc(undefined, opts), (r, at) => {
          expect(r.bim.entity(at(10))).toMatchObject({ type: 'IfcBeam', name: 'Retyped Pending Beam' });
          expect(r.bim.property(at(10), 'Pset_WallCommon', 'FireRating')).toBe('REI 120');
          expect(r.bim.quantity(at(10), 'BaseQuantities', 'Length')).toBe(9.5);
          expect(r.bim.quantity(at(10), 'BaseQuantities', 'Width')).toBeNull();
          expect(r.bim.quantity(at(10), 'BaseQuantities', 'Height')).toBe(3.2);
          expect(r.bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:25832');
        });
      }
    });
  });

  it('scopes isolated refs accurately for source, mixed source/new, new-only, and deleted source selections without silent full-model export', async () => {
    await withSession(readFileSync(BUILDING_ARCH), 'iso', async model => {
      const { bim } = model;
      const initialWalls = wallIds(model);
      expect(initialWalls.length).toBeGreaterThan(1);
      const [wallA, wallB, wallC] = [262, 291, 315].map(expressId => ({ modelId: 'iso', expressId }));
      expect(initialWalls).toEqual(expect.arrayContaining([wallA.expressId, wallB.expressId, wallC.expressId]));
      const [origAName, origBName] = [bim.entity(wallA)!.name, bim.entity(wallB)!.name];
      const storey = bim.store.listStoreyLevels('iso')[0];

      bim.mutate.setAttribute(wallA, 'Name', 'Pending Isolated Wall A');
      bim.mutate.setProperty(wallA, 'Pset_WallCommon', 'FireRating', 'REI 180');
      expect(bim.store.removeEntity(wallB)).toBe(true);
      const created = bim.store.addWall('iso', storey.expressId, {
        Start: [0, 20, 0], End: [4, 20, 0], Thickness: 0.2, Height: 2.8, Name: 'Pending New Wall',
      });

      expect(() => bim.export.ifc([], { includeMutations: false })).toThrow(/empty/i);
      expect(() => bim.export.ifc([], { includeMutations: true })).toThrow(/empty/i);

      const cases: Array<[EntityRef[], boolean, number[], Record<number, string>, Record<number, unknown>]> = [
        [[wallA], false, [wallA.expressId], { [wallA.expressId]: origAName }, { [wallA.expressId]: null }],
        [[wallA], true, [wallA.expressId], { [wallA.expressId]: 'Pending Isolated Wall A' }, { [wallA.expressId]: 'REI 180' }],
        [[wallA, created], false, [wallA.expressId], { [wallA.expressId]: origAName }, { [wallA.expressId]: null }],
        [[wallA, created], true, [wallA.expressId, created.expressId].sort((a, b) => a - b), { [wallA.expressId]: 'Pending Isolated Wall A', [created.expressId]: 'Pending New Wall' }, {}],
        [[created], false, [], {}, {}],
        [[created], true, [created.expressId], { [created.expressId]: 'Pending New Wall' }, {}],
        [[wallB], false, [wallB.expressId], { [wallB.expressId]: origBName }, {}],
        [[wallB], true, [], {}, {}],
      ];
      for (const [refs, includeMutations, expectedWalls, names, fireRatings] of cases) {
        await withReopened(bim.export.ifc(refs, { includeMutations }), (r, at) => {
          expect(wallIds(r)).toEqual(expectedWalls);
          expect(r.bim.entity(at(wallC.expressId))).toBeNull();
          if (expectedWalls.length === 0) expect(r.bim.query().byType('IfcElement').count()).toBe(0);
          for (const id of [wallA.expressId, wallB.expressId, created.expressId]) {
            if (!expectedWalls.includes(id)) expect(r.bim.entity(at(id))).toBeNull();
          }
          for (const [id, name] of Object.entries(names)) expect(r.bim.entity(at(Number(id)))?.name).toBe(name);
          for (const [id, rating] of Object.entries(fireRatings)) {
            expect(r.bim.property(at(Number(id)), 'Pset_WallCommon', 'FireRating')).toBe(rating);
          }
        });
      }
    });
  });

  it('preserves original shared IfcWallType HasPropertySets under includeMutations:false and edits/narrows them under includeMutations:true for a selected wall', async () => {
    const bytes = minimalStep('IFC4', [
      `#10=IFCBUILDINGSTOREY('2S_storey_type_0000001',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);`,
      `#11=IFCRELAGGREGATES('2A_rel_site_storey_001',$,$,$,#8,(#10));`,
      `#20=IFCWALL('3W_wall_selected_00001',$,'Selected Wall',$,$,$,$,$,.STANDARD.);`,
      `#21=IFCWALL('3W_wall_sibling_000002',$,'Unselected Sibling',$,$,$,$,$,.STANDARD.);`,
      `#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('2R_rel_contain_0000001',$,$,$,(#20,#21),#10);`,
      `#30=IFCWALLTYPE('3T_walltype_shared_001',$,'Shared Wall Type',$,$,(#31,#33),$,$,$,.STANDARD.);`,
      `#31=IFCPROPERTYSET('2P_type_pset_edit_0001',$,'Pset_WallTypeCommon',$,(#32));`,
      `#32=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);`,
      `#33=IFCPROPERTYSET('2P_type_pset_drop_0002',$,'Pset_TypeAudit',$,(#34));`,
      `#34=IFCPROPERTYSINGLEVALUE('AuditTag',$,IFCLABEL('ORIG-AUDIT'),$);`,
      `#35=IFCRELDEFINESBYTYPE('2R_rel_type_shared_001',$,$,$,(#20,#21),#30);`,
    ].join('\n'));
    await withSession(bytes, 'tp', async model => {
      const { bim } = model;
      const wallRef: EntityRef = { modelId: 'tp', expressId: 20 };
      const typeRef: EntityRef = { modelId: 'tp', expressId: 30 };
      const psetAuditRef: EntityRef = { modelId: 'tp', expressId: 33 };
      expect(wallIds(model)).toEqual([20, 21]);
      expect(typeProp(model, wallRef, 'Pset_WallTypeCommon', 'FireRating')).toBe('REI 60');
      expect(typeProp(model, wallRef, 'Pset_TypeAudit', 'AuditTag')).toBe('ORIG-AUDIT');

      const checkSelection = (includeMutations: boolean, rating: string, audit: string | null) =>
        withReopened(bim.export.ifc([wallRef], { includeMutations }), (r, at) => {
          expect(wallIds(r)).toEqual([20]);
          expect(r.bim.entity(at(21))).toBeNull();
          const type = r.bim.typeProperties(at(20));
          expect(type).toMatchObject({ typeId: 30, typeName: 'Shared Wall Type' });
          expect(type?.properties.map(p => p.name).sort()).toEqual(
            audit === null ? ['Pset_WallTypeCommon'] : ['Pset_TypeAudit', 'Pset_WallTypeCommon'],
          );
          expect(typeProp(r, at(20), 'Pset_WallTypeCommon', 'FireRating')).toBe(rating);
          expect(typeProp(r, at(20), 'Pset_TypeAudit', 'AuditTag')).toBe(audit);
        });

      // Deletion alone narrows the source type's HasPropertySets slot.
      expect(bim.store.removeEntity(psetAuditRef)).toBe(true);
      await checkSelection(false, 'REI 60', 'ORIG-AUDIT');
      const narrowedStep = await checkSelection(true, 'REI 60', null);
      expect(narrowedStep).toMatch(/^#30=IFCWALLTYPE\([^;]*,\(#31\),/m);
      expect(narrowedStep).not.toMatch(/^#(?:21|33|34)=/m);

      // Editing the survivor also rewrites the type. Source-only export must leave both edits pending.
      bim.mutate.setProperty(typeRef, 'Pset_WallTypeCommon', 'FireRating', 'REI 120', 'IfcLabel');
      const originalStep = await checkSelection(false, 'REI 60', 'ORIG-AUDIT');
      expect(originalStep).not.toContain('REI 120');
      expect(typeProp(model, wallRef, 'Pset_WallTypeCommon', 'FireRating')).toBe('REI 120');
      expect(typeProp(model, wallRef, 'Pset_TypeAudit', 'AuditTag')).toBeNull();

      const editedStep = await checkSelection(true, 'REI 120', null);
      expect(editedStep).toMatch(/^#30=IFCWALLTYPE\([^;]*,\(#\d+\),/m);
      expect(editedStep).not.toMatch(/^#(?:21|31|32|33|34)=/m);
      expect(editedStep).not.toContain('REI 60');
    });
  });

  it('honours includeMutations:false on a sourceless synthetic store without leaking overlay entities or dumping all overlays', async () => {
    const store = createSyntheticDataStore({
      schemaVersion: 'IFC4',
      fileSize: 0,
      entities: [{ expressId: 1, type: 'IfcWall', globalId: '0000000000000000000001', name: 'Synthetic Source Wall' }],
    });
    await withBackend(store, 'synthetic.ifc', 'syn', async ({ backend, bim }) => {
      const createdA = bim.store.addEntity('syn', {
        type: 'IfcWall', attributes: ['000000000000000000000A', null, 'Synth A', null, null, null, null, null, null],
      });
      const createdB = bim.store.addEntity('syn', {
        type: 'IfcWall', attributes: ['000000000000000000000B', null, 'Synth B', null, null, null, null, null, null],
      });
      bim.mutate.setAttribute(createdA, 'Name', 'Renamed Synth A');
      bim.mutate.setProperty(createdA, 'Pset_WallCommon', 'FireRating', 'REI 60');

      const unmutatedCases: Array<EntityRef[] | undefined> = [undefined, [createdA]];
      for (const refs of unmutatedCases) {
        const unmutated = await withReopened(bim.export.ifc(refs, { includeMutations: false }), r => {
          expect(wallIds(r)).toEqual([]);
          expect(r.store.entityCount).toBe(0);
        });
        expect(unmutated).not.toMatch(/Re-exported by ifc-lite, \d+ modification/);
        expect(unmutated).not.toContain('Renamed Synth A');
        expect(unmutated).not.toContain('Synth B');
      }
      expect(backend.hasPendingChanges()).toBe(true);

      await withReopened(bim.export.ifc([createdA], { includeMutations: true }), (r, at) => {
        expect(wallIds(r)).toEqual([createdA.expressId]);
        expect(r.bim.entity(at(createdA.expressId))?.name).toBe('Renamed Synth A');
        expect(r.bim.property(at(createdA.expressId), 'Pset_WallCommon', 'FireRating')).toBe('REI 60');
        expect(r.bim.entity(at(createdB.expressId))).toBeNull();
      });
      await withReopened(bim.export.ifc(), r => {
        expect(wallIds(r)).toEqual([createdA.expressId, createdB.expressId].sort((a, b) => a - b));
      });
    });
  });

  it.skipIf(!existsSync(FZK_HAUS))(
    'AC20-FZK-Haus.ifc wall #15042 (run `pnpm fixtures` when absent): includeMutations:false excludes pending Name, properties and georeferencing while preserving session state',
    async () => {
      await withSession(readFileSync(FZK_HAUS), 'fzk', async model => {
        const { bim } = model;
        const wallRef = { modelId: 'fzk', expressId: 15042 };
        expect(wallIds(model).length).toBeGreaterThan(1);
        expect(bim.entity(wallRef)).toMatchObject({ type: 'IfcWallStandardCase', name: 'Wand-Int-ERDG-4' });
        expect(bim.property(wallRef, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1.5);
        expect(bim.georef.get()).toMatchObject({ source: 'IfcSite', ProjectedCRS: null, MapConversion: null, site: { elevation: 110 } });

        bim.mutate.setAttribute(wallRef, 'Name', 'Pending Wall 15042');
        bim.mutate.setProperty(wallRef, 'Pset_WallCommon', 'ThermalTransmittance', 0.22, 'IfcThermalTransmittanceMeasure');
        bim.mutate.setProperty(wallRef, 'Pset_WallCommon', 'FireRating', 'REI 90');
        bim.georef.set(GEOREF_UTM32);

        const unmutated = await withReopened(bim.export.ifc(undefined, { includeMutations: false }), (r, at) => {
          const rw = at(15042);
          expect(r.bim.entity(rw)?.name).toBe('Wand-Int-ERDG-4');
          expect(r.bim.property(rw, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1.5);
          expect(r.bim.property(rw, 'Pset_WallCommon', 'FireRating')).toBeNull();
          expect(r.bim.georef.get()).toMatchObject({ source: 'IfcSite', ProjectedCRS: null, MapConversion: null, site: { elevation: 110 } });
        });
        for (const token of ['Pending Wall 15042', 'REI 90', 'EPSG:25832', 'IFCPROJECTEDCRS', 'IFCMAPCONVERSION']) {
          expect(unmutated).not.toContain(token);
        }

        await withReopened(bim.export.ifc([wallRef], { includeMutations: false }), (r, at) => {
          expect(wallIds(r)).toEqual([15042]);
          expect(r.bim.entity(at(15042))?.name).toBe('Wand-Int-ERDG-4');
          expect(r.bim.property(at(15042), 'Pset_WallCommon', 'ThermalTransmittance')).toBe(1.5);
          expect(r.bim.property(at(15042), 'Pset_WallCommon', 'FireRating')).toBeNull();
        });

        expect(bim.entity(wallRef)?.name).toBe('Pending Wall 15042');
        expect(bim.property(wallRef, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(0.22);
        expect(bim.property(wallRef, 'Pset_WallCommon', 'FireRating')).toBe('REI 90');
        expect(bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:25832');

        for (const opts of MUTATED_OPTS) {
          await withReopened(bim.export.ifc(undefined, opts), (r, at) => {
            const rw = at(15042);
            expect(r.bim.entity(rw)?.name).toBe('Pending Wall 15042');
            expect(r.bim.property(rw, 'Pset_WallCommon', 'ThermalTransmittance')).toBe(0.22);
            expect(r.bim.property(rw, 'Pset_WallCommon', 'FireRating')).toBe('REI 90');
            expect(r.bim.georef.get()).toMatchObject({ ProjectedCRS: { Name: 'EPSG:25832' }, MapConversion: { Eastings: 458000 } });
          });
        }
      });
    },
  );
});
