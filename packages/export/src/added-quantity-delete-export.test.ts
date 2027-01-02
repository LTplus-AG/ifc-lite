/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14826: a quantity the session added to a quantity set of the file, then
 * deleted, is not written to the saved file. The other quantities of the set
 * are, for an element's set and for a set of a type.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const WALL = 1;
const WALL_TYPE = 2;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-23T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'Wall',$,$,$,$,$,$);
#2=IFCWALLTYPE('1AAAAAAAAAAAAAAAAAAAA2',$,'Type',$,$,(#40),$,$,$,.STANDARD.);
#4=IFCPROJECT('1CCCCCCCCCCCCCCCCCCCCC',$,'P',$,$,$,$,$,#5);
#5=IFCUNITASSIGNMENT((#6));
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#31=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD31',$,'Qto_Own',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1EEEEEEEEEEEEEEEEEEE32',$,$,$,(#1),#31);
#39=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#40=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD40',$,'Qto_Type',$,$,(#39));
#41=IFCRELDEFINESBYTYPE('1EEEEEEEEEEEEEEEEEEE41',$,$,$,(#1),#2);
ENDSEC;
END-ISO-10303-21;
`;

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  // a type reads its own sets (HasPropertySets), as the exporter's reader does
  view.setQuantityExtractor((id, live) => id === WALL_TYPE
    ? extractTypeEntityOwnQuantities(store, id, live) : extractQuantitiesOnDemand(store, id, live));
  return { store, view };
}

const quantities = (view: MutablePropertyView, id: number, setName: string): string[] =>
  view.getQuantitiesForEntity(id).find(set => set.name === setName)?.quantities.map(q => `${q.name}=${q.value}`) ?? [];

describe('#14826 a deleted quantity added in the session is not saved', () => {
  it.each([
    ['an element', WALL, 'Qto_Own', 'Length=4'],
    ['a type', WALL_TYPE, 'Qto_Type', 'Width=0.2'],
  ])('on a quantity set of %s', async (_label, id, setName, kept) => {
    const { store, view } = await open(SOURCE);
    expect(quantities(view, id, setName)).toEqual([kept]);
    view.setQuantity(id, setName, 'Added', 1, QuantityType.Length);
    expect(view.deleteQuantity(id, setName, 'Added')?.type).toBe('DELETE_QUANTITY');
    expect(quantities(view, id, setName)).toEqual([kept]);

    const saved = new TextDecoder().decode(
      new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content,
    );
    expect(saved).not.toContain("'Added'");
    const reopened = await open(saved);
    expect(quantities(reopened.view, id, setName)).toEqual([kept]);
  });
});
