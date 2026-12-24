/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14842: a quantity set renamed in the session and then edited is written once,
 * under its new name, with the new value and every quantity nobody touched.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;
const PSET = 11, QSET = 15;

/** Walls #1 and #2 (which has nothing); wall #1 with property set `P` (#11) and quantity set `Q` (#15). `extra` goes before the end. */
const model = (schema: Schema, extra = ''): string => {
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#2=IFCWALL('${guid(2)}',$,'W2',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'P',$,$,$,$,$,$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#11=IFCPROPERTYSET('${guid(PSET)}',$,'P',$,(#10,#9));
#13=IFCQUANTITYAREA('Untouched',$,$,3.${tag});
#14=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#15=IFCELEMENTQUANTITY('${guid(QSET)}',$,'Q',$,'method',(#14,#13));
#20=IFCRELDEFINESBYPROPERTIES('${guid(20)}',$,$,$,(#1),#15);
#21=IFCRELDEFINESBYPROPERTIES('${guid(21)}',$,$,$,(#1),#11);
${extra}ENDSEC;
END-ISO-10303-21;
`;
};

/** How the view reads the quantities of the file: with the session's names, from the file alone, or not at all. */
type Extractor = 'live' | 'file' | 'none';

async function open(text: string, extractor: Extractor = 'live') {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  if (extractor !== 'none') view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, extractor === 'live' ? live : undefined));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

const quantities = ({ view }: Session, id = 1): string[] => view.getQuantitiesForEntity(id)
  .map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort();
const properties = ({ view }: Session, id = 1): string[] => view.getForEntity(id)
  .map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort();

const setLength = ({ view }: Session, set: string, value: number, wall = 1) => view.setQuantity(wall, set, 'L', value, QuantityType.Length);

const setN = ({ view }: Session, set: string) => view.setProperty(1, set, 'N', 'new', PropertyValueType.Label);

describe.each(['live', 'file', 'none'] as const)('probe: an edit BEFORE the rename, extractor %s', extractor => {
  it('quantity', async () => {
    const s = await open(model('IFC4'), extractor);
    setLength(s, 'Q', 7);
    s.view.setAttribute(QSET, 'Name', 'R');
    if (extractor === 'live') expect.soft(quantities(s), 'session').toEqual(['R{L=7,Untouched=3}']);
    expect.soft(quantities(await open(save(s, 'IFC4'))), 'file').toEqual(['R{L=7,Untouched=3}']);
  });
  it('property', async () => {
    const s = await open(model('IFC4'), extractor);
    setN(s, 'P');
    s.view.setAttribute(PSET, 'Name', 'R');
    expect.soft(properties(s), 'session').toEqual(['R{Keep=kept,N=new}']);
    expect.soft(properties(await open(save(s, 'IFC4'))), 'file').toEqual(['R{Keep=kept,N=new}']);
  });
});
