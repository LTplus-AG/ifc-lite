/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '../context.js';
import { openModel } from '../headless.js';
import { HeadlessBackend } from './backend.js';

const FILE_WALL_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('global-id-override.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#3=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#4=IFCUNITASSIGNMENT((#1,#2,#3));
#5=IFCPROJECT('0000000000000000000000',$,'Project',$,$,$,$,$,#4);
#6=IFCBUILDING('000000000000000000000A',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#7=IFCBUILDINGSTOREY('000000000000000000000B',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#8=IFCRELAGGREGATES('000000000000000000000C',$,$,$,#5,(#6));
#9=IFCRELAGGREGATES('000000000000000000000D',$,$,$,#6,(#7));
#10=IFCWALL('0000000000000000000001',$,'Wall 1',$,$,$,$,$,.STANDARD.);
#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('000000000000000000000E',$,$,$,(#10),#7);
#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#21=IFCPROPERTYSET('000000000000000000000F',$,'Pset_WallCommon',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('000000000000000000000G',$,$,$,(#10),#21);
#30=IFCQUANTITYVOLUME('NetVolume',$,$,4.5,$);
#31=IFCELEMENTQUANTITY('000000000000000000000H',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('000000000000000000000I',$,$,$,(#10),#31);
#40=IFCMATERIAL('Concrete',$,'Structural');
ENDSEC;
END-ISO-10303-21;
`;

const TARGET_UNITS = {
  length: { symbol: 'm', siScale: 1 },
  area: { symbol: 'm2', siScale: 1 },
  volume: { symbol: 'm3', siScale: 1 },
};

describe('headless GlobalId override visibility (#15575)', () => {
  it('surfaces named GlobalId edits across entity(), query(), attributes(), JSON, and CSV exports', async () => {
    const model = await openModel(new TextEncoder().encode(FILE_WALL_IFC), { modelId: 'm', disableWorkerScan: true });
    try {
      const { bim } = model;
      const wallRef = { modelId: 'm', expressId: 10 };
      const newGlobalId = '0000000000000000000002';

      bim.mutate.setAttribute(wallRef, 'GlobalId', newGlobalId);

      expect(bim.attributes(wallRef).find(a => a.name === 'GlobalId')?.value).toBe(newGlobalId);
      expect(bim.entity(wallRef)?.globalId).toBe(newGlobalId);
      expect(bim.query().byType('IfcWall').toArray().map(e => e.globalId)).toEqual([newGlobalId]);
      expect(
        bim.query().byType('IfcWall').where('Pset_WallCommon', 'FireRating', '=', 'REI60').toArray().map(e => e.globalId),
      ).toEqual([newGlobalId]);
      expect(bim.export.json([wallRef], ['GlobalId', 'Name'])).toEqual([
        { GlobalId: newGlobalId, Name: 'Wall 1' },
      ]);
      expect(bim.export.csv([wallRef], { columns: ['GlobalId', 'Name'] })).toBe(
        `GlobalId,Name\n${newGlobalId},Wall 1`,
      );
      expect(
        bim.export.csv([wallRef], { columns: ['GlobalId', 'Qto_WallBaseQuantities.NetVolume'], targetUnits: TARGET_UNITS }),
      ).toBe(`GlobalId,Qto_WallBaseQuantities.NetVolume\n${newGlobalId},4.5`);

      const exported = bim.export.ifc();
      const reopened = await openModel(
        typeof exported === 'string' ? new TextEncoder().encode(exported) : exported,
        { modelId: 'reopened', disableWorkerScan: true },
      );
      try {
        expect(reopened.bim.query().byType('IfcWall').toArray().map(e => e.globalId)).toEqual([newGlobalId]);
      } finally {
        reopened.close();
      }
    } finally {
      model.close();
    }
  });

  it('preserves IFC GlobalIds containing $ and _ characters', async () => {
    const model = await openModel(new TextEncoder().encode(FILE_WALL_IFC), { modelId: 'm', disableWorkerScan: true });
    try {
      const { bim } = model;
      const wallRef = { modelId: 'm', expressId: 10 };
      const dollarGuid = '0YvCT2_$X3_xJG3rzD8L_8';

      bim.mutate.setAttribute(wallRef, 'GlobalId', dollarGuid);

      expect(bim.entity(wallRef)?.globalId).toBe(dollarGuid);
      expect(bim.query().byType('IfcWall').toArray()[0]?.globalId).toBe(dollarGuid);
      expect(bim.export.json([wallRef], ['GlobalId'])).toEqual([{ GlobalId: dollarGuid }]);
      expect(bim.export.csv([wallRef], { columns: ['GlobalId'] })).toBe(`GlobalId\n${dollarGuid}`);
    } finally {
      model.close();
    }
  });

  it('surfaces positional slot 0 GlobalId edits, unsets, and named/positional overwrite order', async () => {
    const model = await openModel(new TextEncoder().encode(FILE_WALL_IFC), { modelId: 'm', disableWorkerScan: true });
    try {
      const { bim } = model;
      const wallRef = { modelId: 'm', expressId: 10 };

      bim.store.setPositionalAttribute(wallRef, 0, '0000000000000000000003');
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000003');
      expect(bim.query().byType('IfcWall').toArray()[0]?.globalId).toBe('0000000000000000000003');
      expect(bim.export.json([wallRef], ['GlobalId'])).toEqual([{ GlobalId: '0000000000000000000003' }]);

      // STEP-quoted and literal-wrapped positional values unwrap to plain GlobalId text.
      bim.store.setPositionalAttribute(wallRef, 0, "'0000000000000000000004'");
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000004');
      bim.store.setPositionalAttribute(wallRef, 0, { literal: '0000000000000000000005' });
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000005');

      // Named edit overrides prior positional edit; subsequent positional edit overrides named.
      bim.mutate.setAttribute(wallRef, 'GlobalId', '0000000000000000000006');
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000006');
      bim.store.setPositionalAttribute(wallRef, 0, '0000000000000000000007');
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000007');

      // Clearing via positional '$' or named '$' clears GlobalId consistently.
      bim.store.setPositionalAttribute(wallRef, 0, '$');
      expect(bim.entity(wallRef)?.globalId).toBe('');
      expect(bim.query().byType('IfcWall').toArray()[0]?.globalId).toBe('');

      bim.mutate.setAttribute(wallRef, 'GlobalId', '0000000000000000000008');
      expect(bim.entity(wallRef)?.globalId).toBe('0000000000000000000008');
      bim.mutate.setAttribute(wallRef, 'GlobalId', '$');
      expect(bim.entity(wallRef)?.globalId).toBe('');
      expect(bim.attributes(wallRef).find(a => a.name === 'GlobalId')).toBeUndefined();
    } finally {
      model.close();
    }
  });

  it('drops GlobalId when retyped to a non-IfcRoot class and ignores slot 0 on non-IfcRoot entities', async () => {
    const store = await new IfcParser().parseColumnar(
      new TextEncoder().encode(FILE_WALL_IFC).buffer,
      { disableWorkerScan: true },
    );
    const backend = new HeadlessBackend(store, 'global-id-override.ifc', 'm');
    const bim = createBimContext({ backend });
    try {
      const wallRef = { modelId: 'm', expressId: 10 };
      const matRef = { modelId: 'm', expressId: 40 };

      // Direct HeadlessBackend.export surface also reads the effective GlobalId.
      bim.mutate.setAttribute(wallRef, 'GlobalId', '0000000000000000000009');
      expect(backend.export.json([wallRef], ['GlobalId'])).toEqual([{ GlobalId: '0000000000000000000009' }]);
      expect(backend.export.csv([wallRef], { columns: ['GlobalId'] })).toBe('GlobalId\n0000000000000000000009');

      // Retyping to non-IfcRoot IfcOrganization clears GlobalId even if edited earlier.
      expect(backend.ensureEditor().setEntityType(10, 'IfcOrganization')).toBe(true);
      expect(bim.entity(wallRef)?.globalId).toBe('');

      // Slot 0 of IfcMaterial is Name, not GlobalId.
      bim.store.setPositionalAttribute(matRef, 0, 'Steel');
      expect(bim.entity(matRef)?.name).toBe('Steel');
      expect(bim.entity(matRef)?.globalId).toBe('');
    } finally {
      backend.dispose();
    }
  });

  it('keeps overlay-created entity GlobalId edits and $ clears consistent across entity() and query()', async () => {
    const model = await openModel(new TextEncoder().encode(FILE_WALL_IFC), { modelId: 'm', disableWorkerScan: true });
    try {
      const { bim } = model;
      const created = bim.store.addEntity('m', {
        type: 'IfcWall',
        attributes: ['0000000000000000000010', null, 'Created Wall', null, null, null, null, null, null],
      });

      bim.mutate.setAttribute(created, 'GlobalId', '0000000000000000000011');
      expect(bim.entity(created)?.globalId).toBe('0000000000000000000011');
      expect(bim.query().byType('IfcWall').toArray().find(e => e.ref.expressId === created.expressId)?.globalId).toBe('0000000000000000000011');
      expect(bim.export.json([created], ['GlobalId'])).toEqual([{ GlobalId: '0000000000000000000011' }]);

      bim.mutate.setAttribute(created, 'GlobalId', '$');
      expect(bim.entity(created)?.globalId).toBe('');
      expect(bim.query().byType('IfcWall').toArray().find(e => e.ref.expressId === created.expressId)?.globalId).toBe('');
      expect(bim.attributes(created).find(a => a.name === 'GlobalId')).toBeUndefined();
    } finally {
      model.close();
    }
  });
});
