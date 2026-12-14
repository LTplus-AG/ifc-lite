/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `addRelConnectsElementsToStore` over a real parsed store, because the
 * duplicate check reads source relationships through the effective
 * reverse-reference index, which a synthetic store cannot serve.
 *
 * Invariant under test: after the op, at most one live
 * `IfcRelConnectsElements` (or subtype) links any pair of elements.
 */

import { describe, expect, it } from 'vitest';
import { EntityExtractor, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, restoreOverlay, snapshotOverlay, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { addRelConnectsElementsToStore } from './rel-connects-elements.js';

const schemas = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
type Schema = typeof schemas[number];

function model(schema: Schema): string {
  const owner = schema === 'IFC2X3' ? '#2' : '$';
  const tail = (predefined: string) => (schema !== 'IFC2X3' ? `,.${predefined}.` : '');
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',${owner},'P',$,$,$,$,(#7),#9);
#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#3=IFCPERSONANDORGANIZATION(#10,#11,$);
#4=IFCAPPLICATION(#11,'1','App','App');
#10=IFCPERSON($,$,'Tester',$,$,$,$,$);
#11=IFCORGANIZATION($,'Org',$,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#9=IFCUNITASSIGNMENT((#91));
#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCLOCALPLACEMENT($,#6);
#100=IFCCOLUMN('guidA0000000000000000A',${owner},'Column',$,$,#20,$,$${tail('COLUMN')});
#101=IFCBEAM('guidB0000000000000000B',${owner},'Beam',$,$,#20,$,$${tail('BEAM')});
#102=IFCBEAM('guidC0000000000000000C',${owner},'Beam 2',$,$,#20,$,$${tail('BEAM')});
#103=IFCWALL('guidD0000000000000000D',${owner},'Wall',$,$,#20,$,$${tail('STANDARD')});
#104=IFCWALL('guidE0000000000000000E',${owner},'Wall 2',$,$,#20,$,$${tail('STANDARD')});
#200=IFCRELCONNECTSELEMENTS('0rel000000000000000000',${owner},'bolted',$,$,#100,#101);
#201=IFCRELCONNECTSPATHELEMENTS('0rel000000000000000001',${owner},$,$,$,#103,#104,(),(),.ATSTART.,.ATEND.);
ENDSEC;
END-ISO-10303-21;`;
}

async function setup(schema: Schema = 'IFC4', ownerHistoryId: number | null = null, anchorSchema: Schema | null = schema, source = model(schema)) {
  // null means the anchor names no schema at all.
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(source).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, 'm1');
  const editor = new StoreEditor(store, view);
  const anchor = { ownerHistoryId, schema: anchorSchema ?? undefined };
  const connect = (relating: number, related: number, text: { Name?: string; Description?: string } = {}) =>
    addRelConnectsElementsToStore(editor, store, anchor, { RelatingElement: relating, RelatedElement: related, ...text });
  const exported = (overlay = view) => new TextDecoder().decode(new StepExporter(store, overlay).export({ schema, applyMutations: true }).content);
  return { editor, store, connect, exported };
}

describe('addRelConnectsElementsToStore', () => {
  // #13357
  describe.each(schemas)('%s', schema => {
    const ownerHistoryId = schema === 'IFC2X3' ? 2 : null;
    const owner = ownerHistoryId ? '#2' : '\\$';

    it('enforces the schema’s IfcLabel width in Unicode characters', async () => {
      const { connect, exported } = await setup(schema, ownerHistoryId);
      const limit = '😀'.repeat(255);
      const long = limit + 'x';
      if (schema !== 'IFC2X3') {
        expect(() => connect(100, 102, { Name: long })).toThrow(/Name.*255/);
      }
      const Name = schema === 'IFC2X3' ? long : limit;
      const id = connect(100, 102, { Name, Description: long });
      const { store } = await setup(schema, ownerHistoryId, schema, exported());
      const ref = store.entityIndex.byId.get(id);
      expect(ref).toBeDefined();
      const entity = new EntityExtractor(store.source).extractEntity(ref!);
      expect(entity?.attributes.slice(2, 4)).toEqual([Name, long]);
    });

    it('writes a connection that the next export carries', async () => {
      const { connect, exported } = await setup(schema, ownerHistoryId);
      const relId = connect(100, 102, { Description: 'welded' });
      expect(exported()).toMatch(new RegExp(`^#${relId}=IFCRELCONNECTSELEMENTS\\('[^']{22}',${owner},\\$,'welded',\\$,#100,#102\\);$`, 'm'));
    });

    it('refuses a pair the source file already connects, in either direction', async () => {
      const { connect } = await setup(schema, ownerHistoryId);
      expect(() => connect(100, 101)).toThrow(/already connected by #200/);
      expect(() => connect(101, 100)).toThrow(/already connected by #200/);
    });

    it.each(['=/* edge */', ' /* edge */='])('detects a connection with STEP trivia at #200%s', async assignment => {
      const source = model(schema).replace('#200=', `#200${assignment}`);
      const { connect } = await setup(schema, ownerHistoryId, schema, source);
      expect(() => connect(101, 100)).toThrow(/already connected by #200/);
    });

    it('refuses a pair joined by a subtype (IfcRelConnectsPathElements)', async () => {
      const { connect } = await setup(schema, ownerHistoryId);
      expect(() => connect(104, 103)).toThrow(/already connected by #201/);
    });

    it('distinguishes IfcRelConnectsWithRealizingElements endpoints from the realizing element', async () => {
      const source = model(schema)
        .replace('#200=IFCRELCONNECTSELEMENTS', '#200=IFCRELCONNECTSWITHREALIZINGELEMENTS')
        .replace('#100,#101);', '#100,#101,(#102),$);');
      const { connect, exported } = await setup(schema, ownerHistoryId, schema, source);
      expect(() => connect(101, 100)).toThrow(/already connected by #200/);
      const id = connect(102, 100);
      expect(exported()).toMatch(new RegExp(`^#${id}=IFCRELCONNECTSELEMENTS.*,#102,#100[)];$`, 'm'));
    });

    it('refuses a second connection authored in the same session', async () => {
      const { connect } = await setup(schema, ownerHistoryId);
      const first = connect(101, 102);
      expect(() => connect(102, 101)).toThrow(new RegExp(`already connected by #${first}\\b`));
    });

    it('allows the pair again once the existing connection is deleted', async () => {
      const { editor, connect, exported } = await setup(schema, ownerHistoryId);
      editor.removeEntity(200);
      const relId = connect(101, 100);
      const text = exported();
      expect(text).not.toMatch(/^#200=/m);
      expect(text).toMatch(new RegExp(`^#${relId}=IFCRELCONNECTSELEMENTS\\(.*#101,#100\\);$`, 'm'));
    });
  });

  // #13357 adversarial review finding 2.
  it.each(['named', 'positional', 'created'])('refuses a duplicate with a padded %s reference', async kind => {
    const { editor, connect, exported } = await setup();
    const padded = ' #102 ';
    if (kind === 'named') editor.setAttribute(200, 'RelatedElement', padded);
    if (kind === 'positional') editor.setPositionalAttribute(200, 6, padded);
    if (kind === 'created') {
      editor.addEntity('IfcRelConnectsElements', ['0rel000000000000000002', null, null, null, null, '#100', padded]);
    }
    expect(exported()).toContain(',$,#100,#102);');
    expect(() => connect(100, 102)).toThrow(/already connected/);
    expect(() => connect(102, 100)).toThrow(/already connected/);
  });

  // #13357 adversarial review finding 3.
  it.each(['IFC4', 'IFC2X3'] as const)('refuses a foreign IFC4 store for an %s editor', async schema => {
    const { editor, exported } = await setup(schema);
    const other = await setup();
    expect(() => addRelConnectsElementsToStore(editor, other.store, { ownerHistoryId: null }, {
      RelatingElement: 100, RelatedElement: 102,
    })).toThrow(/store does not match/);
    expect(exported()).not.toContain(',$,#100,#102);');
  });

  it('refuses self-connections, non-elements and missing ids', async () => {
    const { connect } = await setup();
    expect(() => connect(100, 100)).toThrow(/cannot connect to itself/);
    expect(() => connect(100, 1)).toThrow(/not an IfcElement/);
    expect(() => connect(100, 9999)).toThrow(/not a live entity/);
  });

  it('refuses an IFC2X3 connection without the mandatory OwnerHistory', async () => {
    const { connect } = await setup('IFC2X3');
    expect(() => connect(100, 102)).toThrow(/OwnerHistory is mandatory/);
  });

  it('takes the schema from the store when the anchor names none, and refuses a mismatch', async () => {
    const unnamed = await setup('IFC2X3', null, null);
    expect(() => unnamed.connect(100, 102)).toThrow(/OwnerHistory is mandatory/);
    const mismatched = await setup('IFC2X3', 2, 'IFC4');
    expect(() => mismatched.connect(100, 102)).toThrow(/anchor schema IFC4 does not match the IFC2X3 store/);
  });

  // #13357 adversarial review finding 1.
  it('restores literal connection text from an overlay snapshot', async () => {
    const { editor, connect, exported } = await setup();
    connect(100, 102, { Name: '#42', Description: 'welded' });
    const options = { sourceContentHash: 'sha256:' + '0'.repeat(64) };
    const restored = new MutablePropertyView(null, 'm1');
    restoreOverlay(restored, snapshotOverlay(editor.getMutationView(), options), options);
    expect(exported(restored)).toContain(",'#42','welded',$,#100,#102);");
  });

  // #13357 review threads PRRT_kwDOQ3UF-87DbRtp, PRRT_kwDOQ3UF-87Dbpy7, PRRT_kwDOQ3UF-87Dcp8S.
  it('writes reference-like and unset-like text as literal labels', async () => {
    const { connect, exported } = await setup();
    connect(100, 102, { Name: '#42', Description: '$' });
    expect(exported()).toMatch(/IFCRELCONNECTSELEMENTS\('[^']+',\$,'#42','\$',\$,#100,#102\)/);
  });

  it('refuses an owner history that is deleted or not an IfcOwnerHistory', async () => {
    const deleted = await setup('IFC2X3', 2);
    deleted.editor.removeEntity(2);
    expect(() => deleted.connect(100, 102)).toThrow(/OwnerHistory #2 does not exist/);
    const project = await setup('IFC2X3', 1);
    expect(() => project.connect(100, 102)).toThrow(/OwnerHistory #1 must be an IfcOwnerHistory, got IFCPROJECT/i);
  });
});
