/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { openModel } from '../headless.js';
import { collectDanglingReferences } from './validate-references.js';

const MULTI_STOREY_IFC = new TextEncoder().encode([
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('multi-storey.ifc','2026-12-20T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#4),#5);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#5=IFCUNITASSIGNMENT((#2));',
  '#3=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#3,$,$);',
  "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
  '#10=IFCLOCALPLACEMENT($,#6);',
  "#11=IFCSITE('0000000000000000000011',$,'Site',$,$,#10,$,$,.ELEMENT.,$,$,$,$,$);",
  "#12=IFCBUILDING('0000000000000000000012',$,'Bldg',$,$,#10,$,$,.ELEMENT.,$,$,$);",
  "#13=IFCBUILDINGSTOREY('0000000000000000000013',$,'Ground Floor',$,$,#10,$,$,.ELEMENT.,0.);",
  "#14=IFCBUILDINGSTOREY('0000000000000000000014',$,'Level 1',$,$,#10,$,$,.ELEMENT.,3.5);",
  "#15=IFCBUILDINGSTOREY('0000000000000000000015',$,'Roof',$,$,#10,$,$,.ELEMENT.,7.0);",
  "#20=IFCRELAGGREGATES('0000000000000000000020',$,$,$,#1,(#11));",
  "#21=IFCRELAGGREGATES('0000000000000000000021',$,$,$,#11,(#12));",
  "#22=IFCRELAGGREGATES('0000000000000000000022',$,$,$,#12,(#13,#14,#15));",
  "#70=IFCMATERIAL('SharedConcrete',$,'Concrete');",
  "#101=IFCWALL('0000000000000000000101',$,'Wall_G1',$,$,#10,$,$,.SOLIDWALL.);",
  "#102=IFCOPENINGELEMENT('0000000000000000000102',$,'Op_G1',$,$,#10,$,$,.OPENING.);",
  "#103=IFCDOOR('0000000000000000000103',$,'Door_G1',$,$,#10,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);",
  "#104=IFCWALL('0000000000000000000104',$,'Wall_G2',$,$,#10,$,$,.SOLIDWALL.);",
  "#105=IFCRELVOIDSELEMENT('0000000000000000000105',$,$,$,#101,#102);",
  "#106=IFCRELFILLSELEMENT('0000000000000000000106',$,$,$,#102,#103);",
  "#107=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);",
  "#108=IFCPROPERTYSET('0000000000000000000108',$,'Pset_WallCommon',$,(#107));",
  "#109=IFCRELDEFINESBYPROPERTIES('0000000000000000000109',$,$,$,(#101,#104),#108);",
  "#201=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000201',$,$,$,(#101,#103,#104),#13);",
  "#111=IFCWALL('0000000000000000000111',$,'Wall_L1',$,$,#10,$,$,.SOLIDWALL.);",
  "#112=IFCSLAB('0000000000000000000112',$,'Slab_L1',$,$,#10,$,$,.FLOOR.);",
  "#113=IFCSPACE('0000000000000000000113',$,'Room_101',$,$,#10,$,$,.ELEMENT.,.INTERNAL.,$);",
  "#202=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000202',$,$,$,(#111,#112),#14);",
  "#203=IFCRELAGGREGATES('0000000000000000000203',$,$,$,#14,(#113));",
  "#121=IFCROOF('0000000000000000000121',$,'Roof_Main',$,$,#10,$,$,.FLAT_ROOF.);",
  "#204=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000204',$,$,$,(#121),#15);",
  "#75=IFCRELASSOCIATESMATERIAL('0000000000000000000075',$,$,$,(#101,#111),#70);",
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n'));

describe('headless bim.export.ifc storey selection', () => {
  it('preserves hosted openings, void/fill relationships, spaces, materials, and property sets per storey', async () => {
    const session = await openModel(MULTI_STOREY_IFC, { modelId: 'm1', disableWorkerScan: true });
    try {
      const exportsByStorey = new Map<string, string>();
      for (const st of session.bim.storeys()) {
        const refs = [
          ...session.bim.contains(st.ref).map((e) => e.ref),
          ...session.bim.decomposes(st.ref).map((e) => e.ref),
        ];
        const out = session.bim.export.ifc(refs);
        exportsByStorey.set(st.name, typeof out === 'string' ? out : new TextDecoder().decode(out));
      }

      const gfText = exportsByStorey.get('Ground Floor')!;
      expect(gfText).toContain('#102=IFCOPENINGELEMENT');
      expect(gfText).toContain('#105=IFCRELVOIDSELEMENT');
      expect(gfText).toContain('#106=IFCRELFILLSELEMENT');
      expect(gfText).not.toContain('#111=IFCWALL');
      expect(gfText).not.toContain('#121=IFCROOF');

      const reopenedGf = await openModel(new TextEncoder().encode(gfText), { modelId: 'gf', disableWorkerScan: true });
      try {
        expect(collectDanglingReferences(reopenedGf.store)).toEqual([]);
        expect(reopenedGf.bim.query().byType('IfcOpeningElement').toArray().map((e) => e.ref.expressId)).toEqual([102]);
        expect(reopenedGf.bim.materials({ modelId: 'gf', expressId: 101 })?.name).toBe('SharedConcrete');
        expect(reopenedGf.bim.property({ modelId: 'gf', expressId: 101 }, 'Pset_WallCommon', 'FireRating')).toBe('2HR');
      } finally {
        reopenedGf.close();
      }

      const reopenedL1 = await openModel(new TextEncoder().encode(exportsByStorey.get('Level 1')!), { modelId: 'l1', disableWorkerScan: true });
      try {
        expect(collectDanglingReferences(reopenedL1.store)).toEqual([]);
        expect(reopenedL1.bim.query().byType('IfcSpace').toArray().map((e) => e.ref.expressId)).toEqual([113]);
        expect(reopenedL1.bim.query().byType('IfcOpeningElement').toArray()).toEqual([]);
        expect(reopenedL1.bim.materials({ modelId: 'l1', expressId: 111 })?.name).toBe('SharedConcrete');
      } finally {
        reopenedL1.close();
      }

      const reopenedRf = await openModel(new TextEncoder().encode(exportsByStorey.get('Roof')!), { modelId: 'rf', disableWorkerScan: true });
      try {
        expect(collectDanglingReferences(reopenedRf.store)).toEqual([]);
        expect(reopenedRf.bim.query().byType('IfcRoof').toArray().map((e) => e.ref.expressId)).toEqual([121]);
        expect(reopenedRf.bim.query().byType('IfcWall').toArray()).toEqual([]);
      } finally {
        reopenedRf.close();
      }
    } finally {
      session.close();
    }
  });
});
