/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writing a quantity into a deleted set of the file (#14827), and deleting an
 * added one (#14826), read back from the saved file.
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
  async function open(text = FILE) {
    const store = await parse(new TextEncoder().encode(text));
    const view = new MutablePropertyView(null, 'm');
    view.setQuantityExtractor(() => extract(store));
    /** The value of each quantity by set, as saved; the view has to show the same. No quantity written here has a unit. */
    const read = async () => extract(await parse(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content));
    const values = (list: ReturnType<typeof extract>) => Object.fromEntries(list.map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));
    const saved = async () => {
      const sets = await read();
      expect(values(view.getQuantitiesForEntity(id))).toEqual(values(sets));
      expect(sets.flatMap(set => set.quantities).filter(q => q.explicitUnit && q.value !== 30)).toEqual([]);
      return values(sets);
    };
    /** As saved, where the view is known to show more. */
    const file = async () => values(await read());
    return { view, saved, file };
  }
  const OWN = { Length: 30, Height: 4 }, REST = { [OTHER]: { Depth: 9 } };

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

  it('a quantity added to a set is not deleted or saved twice through a set whose name its name continues', async () => {
    // `Q:Part` with `Net` and `Q` with `Part:Net` share one row, so `Q` shows a `Part:Net` that nobody entered (#14841).
    const PART = `${SET}:Part`, { view, file } = await open(FILE.replaceAll(OTHER, PART));
    view.setQuantity(id, PART, 'Net', 7, QuantityType.Length);
    const entered = { [SET]: OWN, [PART]: { Depth: 9, Net: 7 } };
    expect(await file()).toEqual(entered);
    const deletion = view.deleteQuantity(id, SET, 'Part:Net');
    expect(await file()).toEqual(entered);
    if (deletion?.setOverlay) view.restoreSetOverlay(deletion.setOverlay.before);
    expect(await file()).toEqual(entered);
  });
});
