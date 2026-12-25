/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 Step 1 export integration tests:
 * - Plain renames (once, twice, back) and property edit-after-rename export cleanly across IFC2X3, IFC4, IFC4X3.
 * - Editing a property or quantity set then renaming refuses before writing (exported file unchanged); undoing the edit then renaming succeeds.
 * - Journal import warning reaches `StepExporter.export().stats.warnings` with exact shared text.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore,
} from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, replayQuantityMutation, runWithoutRenameRefusal } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;

const model = (schema: Schema): string => {
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'Proj',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(11)}',$,'P','P desc',(#10,#9));
#12=IFCRELDEFINESBYPROPERTIES('${guid(12)}',$,$,$,(#1),#11);
#13=IFCQUANTITYLENGTH('W',$,$,3.${tag});
#14=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Q','Q desc','BaseQuantities',(#14,#13));
#16=IFCRELDEFINESBYPROPERTIES('${guid(16)}',$,$,$,(#1),#15);
#28=IFCPROPERTYSINGLEVALUE('M',$,IFCLABEL('m'),$);
#30=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('b'),$);
#31=IFCPROPERTYSET('${guid(31)}',$,'P2',$,(#30,#28));
#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#1),#31);
#50=IFCWALLTYPE('${guid(50)}',$,'T',$,$,(#51,#53),$,$,$,.STANDARD.);
#51=IFCPROPERTYSET('${guid(51)}',$,'P',$,(#10));
#53=IFCELEMENTQUANTITY('${guid(53)}',$,'Q',$,$,(#14));
ENDSEC;
END-ISO-10303-21;
`;
};

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(text).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live = view) =>
    id === 50 ? extractTypeEntityOwnQuantities(store, id, live) : extractQuantitiesOnDemand(store, id, live));
  return { store, view };
}

const save = ({ store, view }: Awaited<ReturnType<typeof open>>, schema: Schema) => {
  const res = new StepExporter(store, view).export({ schema, applyMutations: true, timeStamp: '2026-12-24T00:00:00' });
  return { text: new TextDecoder().decode(res.content), warnings: res.stats.warnings };
};

const readProps = (s: Awaited<ReturnType<typeof open>>, id = 1): string[] =>
  s.view.getForEntity(id).map(p => `${p.name}{${p.properties.map(x => `${x.name}=${String(x.value)}`).sort().join()}}`).sort();

const readQuants = (s: Awaited<ReturnType<typeof open>>, id = 1): string[] =>
  s.view.getQuantitiesForEntity(id).map(q => `${q.name}{${q.quantities.map(x => `${x.name}=${x.value}`).sort().join()}}`).sort();

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#15089 Step 1 export (%s)', schema => {
  it('warns when replay restores a deleted type-owned quantity set under its new name', async () => {
    const s = await open(model(schema));
    s.view.importMutations(JSON.stringify({ modelId: 'm', mutations: [
      { id: 'delete-type-q', type: 'DELETE_QUANTITY_SET', timestamp: 0, modelId: 'm', entityId: 50, psetName: 'Q' },
      { id: 'rename-type-q', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'm', entityId: 53, attributeName: 'Name', newValue: 'R' },
    ] }));
    const { text, warnings } = save(s, schema);
    expect(readQuants(await open(text), 50)).toEqual(['R{L=5}']);
    expect(warnings.filter(w => w.startsWith('Renamed set '))).toEqual([
      'Renamed set "Q" (#53) to "R", leaving a pending set deletion on #50 under "Q".',
    ]);
  });

  it.each(['quantity', 'property'] as const)('keeps the room notice when a deleted %s set is renamed', async kind => {
    const s = await open(model(schema));
    const [name, recordId] = kind === 'quantity' ? ['Q', 15] : ['P', 11];
    if (kind === 'quantity') s.view.deleteQuantitySet(1, name);
    else s.view.deletePropertySet(1, name);
    const notices: string[] = [];
    runWithoutRenameRefusal(s.view, () => s.view.setAttribute(recordId, 'Name', 'R'), messages => notices.push(...messages));
    const notice = `Renamed set "${name}" (#${recordId}) to "R", leaving a pending set deletion on #1 under "${name}".`;
    expect(notices).toEqual([notice]);
    const { text, warnings } = save(s, schema);
    const reopened = await open(text);
    if (kind === 'quantity') {
      expect(readQuants(s)).toEqual(['R{L=5,W=3}']);
      expect(readQuants(reopened)).toEqual([]);
      expect(warnings).not.toContain(notice);
    } else {
      expect(readProps(s)).toContain('R{Keep=kept,N=a}');
      expect(readProps(reopened)).toContain('R{Keep=kept,N=a}');
      expect(warnings).toContain(notice);
    }
  });

  it('keeps a recreated quantity set under its own name when the journal renames the deleted original', async () => {
    const s = await open(model(schema));
    s.view.importMutations(JSON.stringify({ modelId: 'm', mutations: [
      { id: 'delete-q', type: 'DELETE_QUANTITY_SET', timestamp: 0, modelId: 'm', entityId: 1, psetName: 'Q' },
      { id: 'create-q', type: 'CREATE_QUANTITY', timestamp: 0, modelId: 'm', entityId: 1, psetName: 'Q',
        newValue: [{ name: 'X', value: 7, quantityType: QuantityType.Length }] },
      { id: 'rename-q', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'm', entityId: 15, attributeName: 'Name', newValue: 'R' },
    ] }));
    const { text, warnings } = save(s, schema);
    expect(readQuants(await open(text))).toEqual(['Q{X=7}']);
    expect(warnings.filter(w => w.startsWith('Renamed set '))).toEqual([]);
  });

  it('plain renames (once, twice, back) and property edit-after-rename save cleanly', async () => {
    const s = await open(model(schema));
    s.view.setAttribute(11, 'Name', 'R1');
    s.view.setAttribute(11, 'Name', 'R2');
    s.view.setAttribute(15, 'Name', 'Q1');
    s.view.setAttribute(15, 'Name', 'Q2');
    let reopened = await open(save(s, schema).text);
    expect(readProps(reopened)).toEqual(['P2{M=m,N=b}', 'R2{Keep=kept,N=a}']);
    expect(readQuants(reopened)).toEqual(['Q2{L=5,W=3}']);

    // Rename back to original names
    s.view.setAttribute(11, 'Name', 'P');
    s.view.setAttribute(15, 'Name', 'Q');
    reopened = await open(save(s, schema).text);
    expect(readProps(reopened)).toEqual(['P2{M=m,N=b}', 'P{Keep=kept,N=a}']);
    expect(readQuants(reopened)).toEqual(['Q{L=5,W=3}']);

    // Property & quantity sets: rename then edit under the new name -> saves cleanly with a single renamed set.
    s.view.setAttribute(11, 'Name', 'R');
    s.view.setProperty(1, 'R', 'N', 'z', PropertyValueType.Label);
    s.view.setAttribute(15, 'Name', 'RQ');
    s.view.setQuantity(1, 'RQ', 'L', 7, QuantityType.Length);
    const out = save(s, schema).text;
    reopened = await open(out);
    expect(readProps(reopened)).toEqual(['P2{M=m,N=b}', 'R{Keep=kept,N=z}']);
    expect(readQuants(reopened)).toEqual(['RQ{L=7,W=3}']);
    expect(out.match(/IFCPROPERTYSET\([^)]*,'R',/g)?.length).toBe(1);
    expect(out.match(/IFCELEMENTQUANTITY\([^)]*,'RQ',/g)?.length).toBe(1);
  });

  it('refuses edit-then-rename for properties and quantities without altering export, then succeeds after undo', async () => {
    const s = await open(model(schema));
    s.view.setProperty(1, 'P', 'N', 'z', PropertyValueType.Label);
    const beforeP = save(s, schema).text;
    expect(() => s.view.setAttribute(11, 'Name', 'R')).toThrow(/#1/);
    expect(readProps(await open(save(s, schema).text))).toEqual(readProps(await open(beforeP)));

    s.view.removePropertyMutation(1, 'P', 'N');
    s.view.setAttribute(11, 'Name', 'R');
    expect(readProps(await open(save(s, schema).text))).toEqual(['P2{M=m,N=b}', 'R{Keep=kept,N=a}']);

    s.view.setQuantity(1, 'Q', 'L', 7, QuantityType.Length);
    expect(() => s.view.setAttribute(15, 'Name', 'RQ')).toThrow(/#1/);
    expect(readQuants(await open(save(s, schema).text))).toEqual(['Q{L=7,W=3}']);

    s.view.removeQuantityMutation(1, 'Q', 'L');
    s.view.setAttribute(15, 'Name', 'RQ');
    expect(readQuants(await open(save(s, schema).text))).toEqual(['RQ{L=5,W=3}']);
  });

  it('undoing occurrence and type-owned quantity edits via replayQuantityMutation unblocks rename and exports cleanly (#15089 x #15169)', async () => {
    const s = await open(model(schema));
    const mOcc = s.view.setQuantity(1, 'Q', 'L', 7, QuantityType.Length);
    expect(() => s.view.setAttribute(15, 'Name', 'RQ')).toThrow(/#1/);
    replayQuantityMutation(s.view, mOcc, 'undo', true);
    s.view.setAttribute(15, 'Name', 'RQ');

    const mType = s.view.setQuantity(50, 'Q', 'L', 9, QuantityType.Length);
    expect(() => s.view.setAttribute(53, 'Name', 'TQ')).toThrow(/#50/);
    replayQuantityMutation(s.view, mType, 'undo', true);
    s.view.setAttribute(53, 'Name', 'TQ');

    const exported = save(s, schema);
    expect(exported.warnings).toEqual([]);
    const reopened = await open(exported.text);
    expect(readQuants(reopened, 1)).toEqual(['RQ{L=5,W=3}']);
    expect(readQuants(reopened, 50)).toEqual(['TQ{L=5}']);
    const journal = JSON.parse(s.view.exportMutations()) as { mutations: Array<{ type: string; entityId: number }> };
    expect(journal.mutations.map(m => `${m.type}:${m.entityId}`)).toEqual([
      'UPDATE_ATTRIBUTE:15',
      'UPDATE_ATTRIBUTE:53',
    ]);
  });

  it('undone quantity row never leaks into a second set renamed to the old name on export (#15089 x #15169)', async () => {
    const tag = schema === 'IFC2X3' ? '' : ',$';
    const twoQsets = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'W1',$,$,$,$,$${tag});
#6=IFCPROJECT('${guid(6)}',$,'Proj',$,$,$,$,$,$);
#14=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#15=IFCELEMENTQUANTITY('${guid(15)}',$,'Qto_A',$,'BaseQuantities',(#14));
#16=IFCRELDEFINESBYPROPERTIES('${guid(16)}',$,$,$,(#1),#15);
#17=IFCQUANTITYLENGTH('W',$,$,3.${tag});
#18=IFCELEMENTQUANTITY('${guid(18)}',$,'Qto_B',$,'BaseQuantities',(#17));
#19=IFCRELDEFINESBYPROPERTIES('${guid(19)}',$,$,$,(#1),#18);
ENDSEC;
END-ISO-10303-21;
`;
    const s = await open(twoQsets);
    const edit = s.view.setQuantity(1, 'Qto_A', 'L', 7, QuantityType.Length);
    replayQuantityMutation(s.view, edit, 'undo', true);
    s.view.setAttribute(15, 'Name', 'Qto_C');
    s.view.setAttribute(18, 'Name', 'Qto_A');
    expect(readQuants(s, 1)).toEqual(['Qto_A{W=3}', 'Qto_C{L=5}']);

    const exported = save(s, schema);
    expect(exported.warnings).toEqual([]);
    const reopened = await open(exported.text);
    expect(readQuants(reopened, 1)).toEqual(['Qto_A{W=3}', 'Qto_C{L=5}']);
  });

  it('journal import emits shared warning into StepExporter stats.warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const s = await open(model(schema));
      s.view.importMutations(JSON.stringify({
        modelId: 'm',
        mutations: [
          { id: 'm1', type: 'UPDATE_PROPERTY', timestamp: 0, modelId: 'm', entityId: 1, psetName: 'P', propName: 'N', newValue: 'z', valueType: PropertyValueType.Label },
          { id: 'm2', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId: 'm', entityId: 11, attributeName: 'Name', newValue: 'R' },
        ],
      }));
      const { warnings } = save(s, schema);
      expect(warnings).toContain('Renamed set "P" (#11) to "R", leaving pending edits (N) on #1 under "P".');
    } finally {
      warnSpy.mockRestore();
    }
  });
});
