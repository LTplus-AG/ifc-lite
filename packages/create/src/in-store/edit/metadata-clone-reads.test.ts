/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A copy reads the quantities of its source from the file twice, not once per step (#14881). */

import { expect, it } from 'vitest';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { cloneElementMetadata } from './metadata-clone.js';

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
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAAA',$,'Source',$,$,$,$,$,$);
#2=IFCWALL('1BBBBBBBBBBBBBBBBBBBBB',$,'First',$,$,$,$,$,$);
#3=IFCWALL('1CCCCCCCCCCCCCCCCCCCCC',$,'Second',$,$,$,$,$,$);
#10=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDDDD',$,'Qto_Edited',$,$,(#11,#12));
#11=IFCQUANTITYLENGTH('Length',$,$,3.,$);
#12=IFCQUANTITYCOUNT('Holes',$,$,2.,$);
#13=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEEEE',$,$,$,(#1),#10);
#20=IFCELEMENTQUANTITY('1FFFFFFFFFFFFFFFFFFFFF',$,'Qto_Deleted',$,$,(#21));
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#23=IFCRELDEFINESBYPROPERTIES('1GGGGGGGGGGGGGGGGGGGGG',$,$,$,(#1),#20);
#30=IFCELEMENTQUANTITY('1HHHHHHHHHHHHHHHHHHHHH',$,'Qto_Kept',$,$,(#31));
#31=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#33=IFCRELDEFINESBYPROPERTIES('1IIIIIIIIIIIIIIIIIIIII',$,$,$,(#1),#30);
ENDSEC;
END-ISO-10303-21;
`;

it.each([[[2]], [[2, 3]]])('copying the sets onto %j reads the source twice', async targets => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  let reads = 0;
  view.setQuantityExtractor(id => {
    if (id === 1) reads++;
    return extractQuantitiesOnDemand(store, id, view);
  });
  view.setQuantity(1, 'Qto_Edited', 'Holes', 7, QuantityType.Count);
  view.deleteQuantitySet(1, 'Qto_Deleted');
  reads = 0;
  cloneElementMetadata(store, view, editor, 1, targets);
  expect(reads).toBe(2);
  for (const target of targets) {
    // The edited set is copied with its edit and the deleted one stays away.
    const copied = view.getQuantitiesForEntity(target).find(set => set.name === 'Qto_Edited');
    expect(copied?.quantities.map(({ name, value }) => [name, value])).toEqual([['Length', 3], ['Holes', 7]]);
    expect(view.getQuantitiesForEntity(target).some(set => set.name === 'Qto_Deleted')).toBe(false);
    // The untouched one is shared through its own relationship.
    expect(view.getPositionalMutationsForEntity(33)?.get(4)).toEqual(expect.arrayContaining(targets.map(id => `#${id}`)));
  }
});
