/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The readers of the file keep the edits of its quantities when a view without a reader creates the set again (#14735). */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractMaterialVolumes, readCurrentTypeQuantities } from './index.js';

const { Length, Volume } = QuantityType;
// The project is in metres. #1 and the type #10 state their volume in cubic centimetres, #2 has none, and the unit of #20 says no size.
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#50=IFCPROJECT('0ProjectGlobalId000050',$,'P',$,$,$,$,$,#51);
#51=IFCUNITASSIGNMENT((#52,#53));
#52=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#53=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#54=IFCSIUNIT(*,.VOLUMEUNIT.,.CENTI.,.CUBIC_METRE.);
#55=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#56=IFCCONTEXTDEPENDENTUNIT(#55,.VOLUMEUNIT.,'heap');
#1=IFCWALL('0WallGlobalId000000001',$,'Own unit',$,$,$,$,$,$);
#2=IFCWALL('0WallGlobalId000000002',$,'No value',$,$,$,$,$,$);
#3=IFCWALL('0WallGlobalId000000003',$,'Typed',$,$,$,$,$,$);
#4=IFCWALL('0WallGlobalId000000004',$,'Typed, unreadable unit',$,$,$,$,$,$);
#10=IFCWALLTYPE('0TypeGlobalId000000010',$,'T',$,$,(#41),$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0TypeGlobalId000000020',$,'U',$,$,(#42),$,$,$,.NOTDEFINED.);
#11=IFCRELDEFINESBYTYPE('0RelTypeGlobalId000011',$,$,$,(#3),#10);
#12=IFCRELDEFINESBYTYPE('0RelTypeGlobalId000012',$,$,$,(#4),#20);
#41=IFCELEMENTQUANTITY('0QuantSetGlobalId00041',$,'Q',$,$,(#61));
#42=IFCELEMENTQUANTITY('0QuantSetGlobalId00042',$,'Q',$,$,(#62));
#43=IFCELEMENTQUANTITY('0QuantSetGlobalId00043',$,'Q',$,$,(#63));
#44=IFCELEMENTQUANTITY('0QuantSetGlobalId00044',$,'Q',$,$,(#64));
#61=IFCQUANTITYVOLUME('NetVolume',$,#54,6000000.,$);
#62=IFCQUANTITYVOLUME('NetVolume',$,#56,3.,$);
#63=IFCQUANTITYVOLUME('NetVolume',$,#54,6000000.,$);
#64=IFCQUANTITYVOLUME('NetVolume',$,$,$,$);
#71=IFCRELDEFINESBYPROPERTIES('0RelQuantGlobalId00071',$,$,$,(#1),#43);
#72=IFCRELDEFINESBYPROPERTIES('0RelQuantGlobalId00072',$,$,$,(#2),#44);
#80=IFCMATERIAL('Concrete',$,$);
#81=IFCRELASSOCIATESMATERIAL('0RelMaterGlobalId00081',$,$,$,(#1,#2),#80);
ENDSEC;
END-ISO-10303-21;
`;

const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer, { disableWorkerScan: true });

const AGAIN: Array<[string, Parameters<MutablePropertyView['createQuantitySet']>[2]]> = [
  ['another member', [{ name: 'Length', value: 5, quantityType: Length }]],
  ['no member', []],
];

describe.each(AGAIN)('reading a file after its quantity set was created again with %s', (_with, members) => {
  /** A view without a reader: the volume of `id` is now 3, and `Q` was created again without it. */
  function edited(id: number, unit?: null): MutablePropertyView {
    const view = new MutablePropertyView(null, 'm');
    view.setQuantity(id, 'Q', 'NetVolume', 3, Volume, unit);
    view.createQuantitySet(id, 'Q', members);
    expect(view.hasQuantityBase()).toBe(false);
    return view;
  }

  it.each([
    ['its unit is removed', 3, 10],
    ['a unit that cannot be read is removed', 4, 20],
  ])('reads a type quantity when %s', async (_edit, wall, type) => {
    const read = readCurrentTypeQuantities(await parse(), wall, edited(type, null));
    expect(read).toMatchObject({ status: 'available', reason: null });
    const volume = read.value!.quantities.flatMap(({ quantities }) => quantities).find(({ name }) => name === 'NetVolume');
    expect(volume).toEqual({ name: 'NetVolume', type: Volume, value: 3 });
  });

  it('reads the volume of an element whose unit is removed', async () => {
    expect(extractMaterialVolumes(await parse(), 1, edited(1, null))).toMatchObject({ elementVolume: 3, volumeSource: 'NetVolume', complete: true });
  });

  it('reads a value given to a quantity that has none in the file', async () => {
    expect(extractMaterialVolumes(await parse(), 2, edited(2))).toMatchObject({ elementVolume: 3, volumeSource: 'NetVolume', complete: true });
  });
});
