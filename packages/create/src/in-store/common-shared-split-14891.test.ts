/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { expect, it } from 'vitest';
import { MODEL, open, type Session } from './__test__/room-relations.oracle.js';
import { splitElementInStore } from './element-split.js';

// A spans x = 20..24. B shares only the property set, not A's geometry.
const source = MODEL.replace('ENDSEC;\nEND-ISO-10303-21;', `#60=IFCCARTESIANPOINT((22.,21.5));
#61=IFCAXIS2PLACEMENT2D(#60,$);
#62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,4.,3.);
#63=IFCDIRECTION((0.,0.,1.));
#64=IFCEXTRUDEDAREASOLID(#62,#7,#63,3.);
#65=IFCSHAPEREPRESENTATION(#8,'Body','SweptSolid',(#64));
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#65));
#67=IFCLOCALPLACEMENT(#14,#7);
#70=IFCSPACE('0000000000000000000070',$,'A',$,$,#67,#66,$,.ELEMENT.,.INTERNAL.,$);
#71=IFCSPACE('0000000000000000000071',$,'B',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);
#72=IFCRELAGGREGATES('0000000000000000000072',$,$,$,#42,(#70,#71));
#80=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#81=IFCPROPERTYSINGLEVALUE('Clearance',$,IFCLENGTHMEASURE(450.),#80);
#82=IFCPROPERTYSET('0000000000000000000082',$,'Pset_SpaceCommon',$,(#81));
#83=IFCRELDEFINESBYPROPERTIES('0000000000000000000083',$,$,$,(#70,#71),#82);
ENDSEC;
END-ISO-10303-21;`);

function checkClearance({ view }: Session, id: number) {
  const entries = view.getForEntity(id).filter(set => set.name === 'Pset_SpaceCommon')
    .flatMap(set => set.properties).filter(property => property.name === 'Clearance');
  expect(entries, `Clearance on #${id}`).toMatchObject([{ value: 450, unit: 'mm', unitSiScale: .001 }]);
}

it('#14891 splits A with its explicit clearance unit and keeps B in the original common set', async () => {
  const session = await open(source);
  const relation = session.store.getEntity(83);
  expect(relation?.attributes[4]).toEqual([70, 71]);
  expect(relation?.attributes[5]).toBe(82);
  checkClearance(session, 70);
  checkClearance(session, 71);

  const { addedId } = splitElementInStore(session.store, session.editor, 70, {
    kind: 'slab', a: [22.5, 19], b: [22.5, 24],
  });
  const saved = await open(session.save());
  const original = saved.store.getEntity(83);
  expect(original?.type).toBe('IFCRELDEFINESBYPROPERTIES');
  expect(original?.attributes[4]).toContain(71);
  expect(original?.attributes[5]).toBe(82);
  expect(saved.store.getEntity(82)?.attributes[2]).toBe('Pset_SpaceCommon');
  checkClearance(saved, 71);
  expect([70, 71]).not.toContain(addedId);
  expect(saved.store.getEntity(addedId)?.type).toBe('IFCSPACE');
  checkClearance(saved, addedId);
  checkClearance(saved, 70);
  expect(original?.attributes[4]).not.toContain(addedId);
  const common = (id: number) => saved.view.getForEntity(id)
    .filter(set => set.name === 'Pset_SpaceCommon').flatMap(set => set.properties);
  expect(common(71).map(property => property.name)).toEqual(['Clearance']);
  for (const [id, area] of [[70, 7.5], [addedId, 4.5]] as const) {
    const quantities = extractQuantitiesOnDemand(saved.store, id)
      .filter(set => set.name === 'Qto_SpaceBaseQuantities').flatMap(set => set.quantities);
    for (const prefix of ['Gross', 'Net']) {
      expect(quantities.find(q => q.name === prefix + 'FloorArea')?.value).toBeCloseTo(area);
      if (id === addedId) expect(common(id).find(p => p.name === prefix + 'PlannedArea')?.value).toBeCloseTo(area);
    }
  }
});
