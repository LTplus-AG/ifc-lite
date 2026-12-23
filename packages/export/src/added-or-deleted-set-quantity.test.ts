/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deleting a quantity the session added (#14826) and writing one into a deleted
 * set of the file (#14827), read back from the saved file.
 */
import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const SET = 'Qto_Own', OTHER = 'Qto_Other';
const FILE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#8);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#2));
#20=IFCBEAM('0BeamGlobalId000000020',$,'Beam',$,$,$,$,$,$);
#30=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#50=IFCELEMENTQUANTITY('0QuantitySetGlobalId50',$,'${SET}',$,$,(#51,#52));
#51=IFCQUANTITYLENGTH('Length',$,#30,30.,$);
#52=IFCQUANTITYLENGTH('Height',$,$,4.,$);
#53=IFCELEMENTQUANTITY('0QuantitySetGlobalId53',$,'${OTHER}',$,$,(#54));
#54=IFCQUANTITYLENGTH('Depth',$,$,9.,$);
#57=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000057',$,$,$,(#20),#50);
#58=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000058',$,$,$,(#20),#53);
#60=IFCBEAMTYPE('0BeamTypeGlobalId00060',$,'Type',$,$,(#61,#64),$,$,$,.BEAM.);
#61=IFCELEMENTQUANTITY('0QuantitySetGlobalId61',$,'${SET}',$,$,(#62,#63));
#62=IFCQUANTITYLENGTH('Length',$,#30,30.,$);
#63=IFCQUANTITYLENGTH('Height',$,$,4.,$);
#64=IFCELEMENTQUANTITY('0QuantitySetGlobalId64',$,'${OTHER}',$,$,(#65));
#65=IFCQUANTITYLENGTH('Depth',$,$,9.,$);
ENDSEC;
END-ISO-10303-21;
`;
const parse = (bytes: Uint8Array): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });

describe.each([['an element', 20], ['a type object', 60]] as const)('%s', (_, id) => {
  const extract = (store: IfcDataStore) => id === 60 ? extractTypeEntityOwnQuantities(store, id) : extractQuantitiesOnDemand(store, id);
  async function open() {
    const store = await parse(new TextEncoder().encode(FILE));
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => extract(store));
    /** The value of each quantity by set, as saved; the view has to show the same. No quantity written here has a unit. */
    const saved = async () => {
      const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
      const sets = extract(await parse(content));
      const values = (list: typeof sets) => Object.fromEntries(list.map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));
      expect(values(view.getQuantitiesForEntity(id))).toEqual(values(sets));
      expect(sets.flatMap(set => set.quantities).filter(q => q.explicitUnit && q.value !== 30)).toEqual([]);
      return values(sets);
    };
    return { view, saved };
  }
  const OWN = { Length: 30, Height: 4 }, REST = { [OTHER]: { Depth: 9 } };

  it('a deleted quantity the session added is not saved, the others are unchanged, Undo and Redo work', async () => {
    const { view, saved } = await open();
    view.setQuantity(id, SET, 'Added', 1, QuantityType.Length);
    expect(await saved()).toEqual({ [SET]: { ...OWN, Added: 1 }, ...REST });
    const { setOverlay } = view.deleteQuantity(id, SET, 'Added')!;
    expect(await saved()).toEqual({ [SET]: OWN, ...REST });
    view.restoreSetOverlay(setOverlay!.before);
    expect(await saved()).toEqual({ [SET]: { ...OWN, Added: 1 }, ...REST });
    view.restoreSetOverlay(setOverlay!.after);
    expect(await saved()).toEqual({ [SET]: OWN, ...REST });
  });

  it.each(['Added', 'Length'])('%s written into the deleted set is saved alone, without anything of the old set', async name => {
    const { view, saved } = await open();
    const deletion = view.deleteQuantitySet(id, SET);
    expect(await saved()).toEqual(REST);
    view.setQuantity(id, SET, name, 2, QuantityType.Length);
    expect(await saved()).toEqual({ [SET]: { [name]: 2 }, ...REST });
    view.removeQuantityMutation(id, SET, name);
    expect(await saved()).toEqual(REST);
    view.restoreSetOverlay(deletion.setOverlay!.before);
    expect(await saved()).toEqual({ [SET]: OWN, ...REST });
  });

  it('a set created again after its deletion replaces the old one', async () => {
    const { view, saved } = await open();
    view.deleteQuantitySet(id, SET);
    view.createQuantitySet(id, SET, [{ name: 'Length', value: 2, quantityType: QuantityType.Length }]);
    expect(await saved()).toEqual({ [SET]: { Length: 2 }, ...REST });
  });
});
