/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { houseText, ID } from '../../contract/house.js';
import { open } from '../index.js';
import { fileOf } from '../model.js';
import { detailsOf } from './details.js';

// #16136. A broken value must remain visible to edit() as unreadable.
it('keeps the record, links and readable values beside a dangling reference', async () => {
  const model = await open(new TextEncoder().encode(houseText()), { shapes: 'none' });
  const state = await fileOf(model).now();
  const row = await detailsOf(state, 21);
  expect(row.attributes.Name).toBe('Wall 2');
  expect(row.unread).toEqual(['Pset_WallCommon.FireRating']);
  expect(row.sets[0].values.FireRating.value).toBeNull();
  expect(row.record).toBe(21);
  expect(row.links).toContainEqual({ relation: 'IfcRelDefinesByType', ids: [ID.wallTypeTwin] });
  expect(await model.read(ID.wallBroken)).toEqual(row);
  expect((await model.read(ID.wall)).sets[0].values.FireRating).toEqual({ value: 'REI 60', text: 'REI 60', unit: null });
  await expect(model.read('absent')).rejects.toMatchObject({ code: 'not-found' });
});

it('reads materials in metres and classifications by exact system and code', async () => {
  const text = houseText().replace('.LENGTHUNIT.,$', '.LENGTHUNIT.,.MILLI.').replace('ENDSEC;\nEND-ISO', `#80=IFCMATERIAL('Plaster',$,$);
#81=IFCMATERIALLAYER(#80,15.,$,$,$,$,$);
#82=IFCMATERIALLAYERSET((#81),'Finish',$);
#83=IFCRELASSOCIATESMATERIAL('M',$,$,$,(#20),#82);
#84=IFCCLASSIFICATION($,$,$,'Trades',$,$,$);
#85=IFCCLASSIFICATIONREFERENCE($,'A3','Finish',#84,$,$);
#86=IFCRELASSOCIATESCLASSIFICATION('C',$,$,$,(#20),#85);
ENDSEC;\nEND-ISO`);
  const model = await open(new TextEncoder().encode(text), { shapes: 'none' });
  const row = await model.read(ID.wall);
  expect(row.materials).toEqual([{ name: 'Plaster', thickness: 0.015 }]);
  expect(row.classifications).toEqual([{ system: 'Trades', code: 'A3', name: 'Finish' }]);
});

it('accepts an upright placement despite rounding noise', async () => {
  const text = houseText().replace("'Upper',$,$,$,", "'Upper',$,$,#80,").replace('ENDSEC;\nEND-ISO', `#80=IFCLOCALPLACEMENT($,#81);
#81=IFCAXIS2PLACEMENT3D(#82,#83,$);
#82=IFCCARTESIANPOINT((0.,0.,3.));
#83=IFCDIRECTION((1.E-17,0.,1.));
ENDSEC;\nEND-ISO`);
  const model = await open(new TextEncoder().encode(text), { shapes: 'none' });
  expect((await model.storeys())[1].height).toBe(3);
});
