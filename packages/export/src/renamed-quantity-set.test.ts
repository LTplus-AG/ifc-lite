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
import { MutablePropertyView, runWithoutRenameRefusal, SetRenameConflictError, StoreEditor } from '@ifc-lite/mutations';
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

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#14842 a renamed quantity set in %s', schema => {
  describe.each(['live', 'file', 'none'] as const)('quantity extractor: %s', extractor => {
    it('an edit after the rename is written into the one set', async () => {
      const s = await open(model(schema), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      setLength(s, 'R', 7);
      const text = save(s, schema);
      expect(text.match(/=IFCELEMENTQUANTITY\(/g)).toHaveLength(1);
      expect(text).toContain(`IFCELEMENTQUANTITY('${guid(QSET)}'`);
      expect(text).toContain(`'R',$,'method',`);
      const file = await open(text);
      expect(quantities(file)).toEqual(['R{L=7,Untouched=3}']);
      expect(properties(file)).toEqual(['P{Keep=kept,N=a}']);
    });

    it('also when the name was set by position', async () => {
      const s = await open(model(schema), extractor);
      s.view.setPositionalAttribute(QSET, 2, 'R');
      setLength(s, 'R', 7);
      expect(quantities(await open(save(s, schema)))).toEqual(['R{L=7,Untouched=3}']);
    });

    it.each(['undone', 'taken back by hand'])('a rename that was %s before the edit', async how => {
      const s = await open(model(schema), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      if (how === 'undone') s.view.removeAttributeMutation(QSET, 'Name');
      else s.view.setAttribute(QSET, 'Name', 'Q');
      setLength(s, 'Q', 7);
      expect(quantities(await open(save(s, schema)))).toEqual(['Q{L=7,Untouched=3}']);
    });

    it('a new quantity joins the ones of the file', async () => {
      const s = await open(model(schema), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      s.view.setQuantity(1, 'R', 'New', 2, QuantityType.Count);
      expect(quantities(await open(save(s, schema)))).toEqual(['R{L=5,New=2,Untouched=3}']);
    });

    it('a set deleted under its new name is gone', async () => {
      const s = await open(model(schema), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      // Only a view that reads the session finds the set as `R`; the others get the deletion from one that does.
      const origin = extractor === 'live' ? s : await open(model(schema));
      if (origin !== s) origin.view.setAttribute(QSET, 'Name', 'R');
      const deletion = origin.view.deleteQuantitySet(1, 'R');
      if (origin !== s) s.view.applyMutations([deletion]);
      const file = await open(save(s, schema));
      expect(quantities(file)).toEqual([]);
      expect(properties(file)).toEqual(['P{Keep=kept,N=a}']);
    });

    it('a rename alone keeps the record of the file', async () => {
      const s = await open(model(schema), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      const text = save(s, schema);
      expect(text).toContain(`#15=IFCELEMENTQUANTITY('${guid(QSET)}',$,'R',$,'method',(#14,#13));`);
      expect(quantities(await open(text))).toEqual(['R{L=5,Untouched=3}']);
    });

    it('a second set that already has the new name stays a set of its own', async () => {
      const tag = schema === 'IFC2X3' ? '' : ',$';
      const other = `#16=IFCQUANTITYLENGTH('L',$,$,1.${tag});
#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q2',$,$,(#16));
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#17);
`;
      const s = await open(model(schema, other), extractor);
      s.view.setAttribute(QSET, 'Name', 'R');
      setLength(s, 'Q2', 7);
      expect(quantities(await open(save(s, schema)))).toEqual(['Q2{L=7}', 'R{L=5,Untouched=3}']);
    });
  });

  it('a set deleted under the old name, which a view of the file alone still gives, is gone', async () => {
    const s = await open(model(schema), 'file');
    s.view.setAttribute(QSET, 'Name', 'R');
    expect(quantities(s)).toEqual(['Q{L=5,Untouched=3}']);
    s.view.deleteQuantitySet(1, 'Q');
    expect(quantities(s)).toEqual([]);
    const file = await open(save(s, schema));
    expect(quantities(file)).toEqual([]);
    expect(properties(file)).toEqual(['P{Keep=kept,N=a}']);
  });

  it.each(['Name', 'position'])('a set deleted before its rename (by %s) stays deleted', async how => {
    const s = await open(model(schema));
    s.view.deleteQuantitySet(1, 'Q');
    const rename = () => how === 'Name' ? s.view.setAttribute(QSET, 'Name', 'R') : s.view.setPositionalAttribute(QSET, 2, 'R');
    expect(rename).toThrow(SetRenameConflictError);
    runWithoutRenameRefusal(s.view, rename);
    const text = save(s, schema);
    expect(quantities(await open(text))).toEqual([]);
    expect(text).not.toContain('IFCELEMENTQUANTITY');
  });

  it('a set renamed before another one of its old name is deleted stays', async () => {
    const other = `#17=IFCELEMENTQUANTITY('${guid(17)}',$,'Q2',$,$,(#16));
#16=IFCQUANTITYLENGTH('L',$,$,1.${schema === 'IFC2X3' ? '' : ',$'});
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#17);
`;
    const s = await open(model(schema, other));
    s.view.setAttribute(QSET, 'Name', 'R');
    s.view.setAttribute(17, 'Name', 'Q');
    s.view.deleteQuantitySet(1, 'Q');
    expect(quantities(await open(save(s, schema)))).toEqual(['R{L=5,Untouched=3}']);
  });

  it.each(['live', 'file', 'none'] as const)('a quantity deleted under the new name in another session is gone (extractor: %s)', async extractor => {
    const s = await open(model(schema), extractor);
    s.view.setAttribute(QSET, 'Name', 'R');
    const origin = await open(model(schema));
    origin.view.setAttribute(QSET, 'Name', 'R');
    const deletion = origin.view.deleteQuantity(1, 'R', 'L');
    expect(deletion).not.toBeNull();
    s.view.applyMutations([deletion!]);
    expect(quantities(await open(save(s, schema)))).toEqual(['R{Untouched=3}']);
  });

  it('a copy of the wall that shares the set keeps the untouched quantities', async () => {
    const s = await open(model(schema));
    const editor = new StoreEditor(s.store, s.view);
    const copy = editor.addEntity('IfcWall', [guid(500), null, 'Copy', null, null, null, null, null, ...(schema === 'IFC2X3' ? [] : [null])]).expressId;
    editor.addEntity('IfcRelDefinesByProperties', [guid(501), null, null, null, [`#${copy}`], `#${QSET}`]);
    s.view.setAttribute(QSET, 'Name', 'R');
    setLength(s, 'R', 7, copy);
    const file = await open(save(s, schema));
    expect(quantities(file, copy)).toEqual(['R{L=7,Untouched=3}']);
    expect(quantities(file)).toEqual(['R{L=5,Untouched=3}']);
  });

  it('a property set does the same', async () => {
    const s = await open(model(schema));
    s.view.setAttribute(PSET, 'Name', 'S');
    s.view.setProperty(1, 'S', 'N', 'x', PropertyValueType.Label);
    const file = await open(save(s, schema));
    expect(properties(file)).toEqual(['S{Keep=kept,N=x}']);
    expect(properties(file)).toEqual(properties(s));
    expect(quantities(file)).toEqual(['Q{L=5,Untouched=3}']);
  });
});
