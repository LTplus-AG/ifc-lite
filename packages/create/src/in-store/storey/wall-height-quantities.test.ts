/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A height change reads a quantity in its own unit: the file's only while the file's set is still there (#14883). */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { WALL_QTO, scaleWallQuantities } from './wall-height-quantities.js';

const WALL = 1, SET_ID = '1DDDDDDDDDDDDDDDDDDDDD';
// The project is in metres; the file states both gross values in centimetres.
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPROJECT('0PPPPPPPPPPPPPPPPPPPPP',$,'P',$,$,$,$,$,#56);
#56=IFCUNITASSIGNMENT((#57,#58,#59));
#57=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#58=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#59=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAAA',$,'Wall',$,$,$,$,$,$);
#31=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#32=IFCSIUNIT(*,.VOLUMEUNIT.,.CENTI.,.CUBIC_METRE.);
#10=IFCELEMENTQUANTITY('${SET_ID}',$,'${WALL_QTO}',$,$,(#11,#12,#13,#14,#15));
#11=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#12=IFCQUANTITYAREA('GrossSideArea',$,#31,300000.,$);
#13=IFCQUANTITYAREA('NetSideArea',$,$,25.,$);
#14=IFCQUANTITYVOLUME('GrossVolume',$,#32,6000000.,$);
#15=IFCQUANTITYVOLUME('NetVolume',$,$,5.,$);
#16=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEEEE',$,$,$,(#1),#10);
ENDSEC;
END-ISO-10303-21;
`;

async function open() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
  const values = () => Object.fromEntries(view.getQuantitiesForEntity(WALL).find(set => set.name === WALL_QTO)!.quantities.map(q => [q.name, q.value]));
  return { store, view, values };
}

const NEW_SET = [
  { name: 'Height', value: 3, quantityType: QuantityType.Length },
  { name: 'GrossSideArea', value: 30, quantityType: QuantityType.Area },
  { name: 'NetSideArea', value: 25, quantityType: QuantityType.Area },
  { name: 'GrossVolume', value: 6, quantityType: QuantityType.Volume },
  { name: 'NetVolume', value: 5, quantityType: QuantityType.Volume },
];

describe('a wall made twice as high (#14883)', () => {
  it.each([
    ['deleted by name', undefined],
    ['detached by its GlobalId', { globalId: SET_ID }],
  ])('reads a set written after the one in the file was %s in the units of the project', async (_how, options) => {
    const { store, view, values } = await open();
    view.deleteQuantitySet(WALL, WALL_QTO, options);
    view.createQuantitySet(WALL, WALL_QTO, NEW_SET);
    scaleWallQuantities(store, view, WALL, 2);
    expect(values()).toEqual({ Height: 6, GrossSideArea: 60, NetSideArea: 55, GrossVolume: 12, NetVolume: 11 });
  });

  it('keeps the unit of the file for a set whose values were only edited', async () => {
    const { store, view, values } = await open();
    view.setQuantity(WALL, WALL_QTO, 'GrossSideArea', 320000, QuantityType.Area);
    view.setQuantity(WALL, WALL_QTO, 'GrossVolume', 7000000, QuantityType.Volume);
    scaleWallQuantities(store, view, WALL, 2);
    // 32 m² and 7 m³ of gross are added to the net values.
    expect(values()).toEqual({ Height: 6, GrossSideArea: 640000, NetSideArea: 57, GrossVolume: 14000000, NetVolume: 12 });
  });

  it('reads a quantity deleted and written again in the unit the session shows for it', async () => {
    const { store, view, values } = await open();
    view.deleteQuantity(WALL, WALL_QTO, 'GrossSideArea');
    view.setQuantity(WALL, WALL_QTO, 'GrossSideArea', 300000, QuantityType.Area);
    const shown = view.getQuantitiesForEntity(WALL)[0].quantities.find(q => q.name === 'GrossSideArea') as { explicitUnitSiScale?: number };
    expect(shown.explicitUnitSiScale).toBeCloseTo(1e-4, 12);
    scaleWallQuantities(store, view, WALL, 2);
    expect(values()).toMatchObject({ GrossSideArea: 600000, NetSideArea: 55 });
  });

  it('keeps a removed unit removed after the set was created again in a view without a reader (#14735)', async () => {
    const { store } = await open();
    const view = new MutablePropertyView(null, 'm');
    // 30 is in the project's unit from here on, not in the square centimetres of the file.
    view.setQuantity(WALL, WALL_QTO, 'GrossSideArea', 30, QuantityType.Area, null);
    view.createQuantitySet(WALL, WALL_QTO, [{ name: 'GrossFootprintArea', value: 4, quantityType: QuantityType.Area }]);
    scaleWallQuantities(store, view, WALL, 2);
    const [set] = view.getQuantitiesForEntity(WALL, id => extractQuantitiesOnDemand(store, id));
    expect(Object.fromEntries(set.quantities.map(q => [q.name, q.value]))).toMatchObject({ GrossSideArea: 60, NetSideArea: 55, GrossFootprintArea: 4 });
  });
});
