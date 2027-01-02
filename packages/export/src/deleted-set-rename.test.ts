/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15076: a set deleted in the session stays deleted after its record is renamed,
 * and a sibling set renamed to the deleted set's name stays with all its members,
 * in both the live session and the saved STEP file, with full undo support.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView, restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const guid = (id: number): string => `2${'B'.repeat(18)}${String(id).padStart(3, '0')}`;
const WALL = 1;
const P1 = 11;
const P2 = 12;
const Q1 = 15;
const Q2 = 17;

/** Wall #1 with property sets P (#11) and P2 (#12), and quantity sets Q (#15) and Q2 (#17).
 * Both pairs include a shared member name (`Shared` / `L`) to verify member-level deletes do not leak across records. */
const model = (schema: Schema): string => {
  const tag = schema === 'IFC2X3' ? '' : ',$';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('deleted-set-rename.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'Wall',$,$,$,$,$${tag});
#101=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('fromP'),$);
#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('oldP'),$);
#11=IFCPROPERTYSET('${guid(P1)}',$,'P',$,(#101,#102));
#103=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('fromP2'),$);
#104=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('keepP2'),$);
#12=IFCPROPERTYSET('${guid(P2)}',$,'P2',$,(#103,#104));
#21=IFCRELDEFINESBYPROPERTIES('${guid(21)}',$,$,$,(#1),#11);
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#12);
#111=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.${tag});
#15=IFCELEMENTQUANTITY('${guid(Q1)}',$,'Q',$,'m1',(#111,#112));
#113=IFCQUANTITYLENGTH('L',$,$,1.${tag});
#114=IFCQUANTITYLENGTH('W',$,$,7.${tag});
#17=IFCELEMENTQUANTITY('${guid(Q2)}',$,'Q2',$,'m2',(#113,#114));
#23=IFCRELDEFINESBYPROPERTIES('${guid(23)}',$,$,$,(#1),#15);
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#1),#17);
ENDSEC;
END-ISO-10303-21;
`;
};

async function open(text: string) {
  const store: IfcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));
  view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(store, id, live));
  return { store, view };
}
type Session = Awaited<ReturnType<typeof open>>;

const save = ({ store, view }: Session, schema: Schema): string =>
  new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);

const psets = ({ view }: Session, id = WALL): string[] => view.getForEntity(id)
  .map(set => `${set.name}{${set.properties.map(p => `${p.name}=${String(p.value)}`).sort().join()}}`).sort();

const qsets = ({ view }: Session, id = WALL): string[] => view.getQuantitiesForEntity(id)
  .map(set => `${set.name}{${set.quantities.map(q => `${q.name}=${q.value}`).sort().join()}}`).sort();

function renameRecord(view: MutablePropertyView, id: number, name: string, via: 'Name' | 'position') {
  if (via === 'Name') view.setAttribute(id, 'Name', name);
  else view.setPositionalAttribute(id, 2, name);
}

function undoRename(view: MutablePropertyView, id: number, via: 'Name' | 'position') {
  if (via === 'Name') view.removeAttributeMutation(id, 'Name');
  else view.removePositionalMutation(id, 2);
}

describe.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#15076 deleted set renamed afterwards in %s', schema => {
  describe.each(['Name', 'position'] as const)('renamed via %s', via => {
    it('a file-only reader binds deletion to the sibling still bearing the old name', async () => {
      const s = await open(model(schema).replace("'Q2'", "'Q'"));
      s.view.setQuantityExtractor(id => extractQuantitiesOnDemand(s.store, id));
      renameRecord(s.view, Q1, 'R', via);
      const deletion = s.view.deleteQuantitySet(WALL, 'Q');
      expect(deletion.setOverlay?.after.deletedRecordIds).toEqual([Q2]);
      expect(qsets(await open(save(s, schema)))).toEqual(['R{KeepQ=3,L=5}']);

      s.view.setQuantityExtractor((id, live) => extractQuantitiesOnDemand(s.store, id, live));
      expect(qsets(s)).toEqual(['R{KeepQ=3,L=5}']);
      s.view.restoreSetOverlay(deletion.setOverlay!.before);
      expect(qsets(s)).toEqual(['Q{L=1,W=7}', 'R{KeepQ=3,L=5}']);
    });

    it('row 1: delete P, rename P to R -> only P2 remains in session and file, with undo', async () => {
      const s = await open(model(schema));
      const del = s.view.deletePropertySet(WALL, 'P');
      renameRecord(s.view, P1, 'R', via);

      expect(psets(s)).toEqual(['P2{B=fromP2,Shared=keepP2}']);
      const exported = save(s, schema);
      expect(exported).not.toContain("'R'");
      expect(psets(await open(exported))).toEqual(['P2{B=fromP2,Shared=keepP2}']);

      undoRename(s.view, P1, via);
      expect(psets(s)).toEqual(['P2{B=fromP2,Shared=keepP2}']);
      expect(psets(await open(save(s, schema)))).toEqual(['P2{B=fromP2,Shared=keepP2}']);

      s.view.restoreSetOverlay(del.setOverlay!.before);
      expect(psets(s)).toEqual(['P2{B=fromP2,Shared=keepP2}', 'P{A=fromP,Shared=oldP}']);
      expect(psets(await open(save(s, schema)))).toEqual(['P2{B=fromP2,Shared=keepP2}', 'P{A=fromP,Shared=oldP}']);
    });

    it('row 2: delete Q, rename Q to R -> only Q2 remains in session and file, with undo', async () => {
      const s = await open(model(schema));
      const del = s.view.deleteQuantitySet(WALL, 'Q');
      renameRecord(s.view, Q1, 'R', via);

      expect(qsets(s)).toEqual(['Q2{L=1,W=7}']);
      const exported = save(s, schema);
      expect(exported).not.toContain("'R'");
      expect(qsets(await open(exported))).toEqual(['Q2{L=1,W=7}']);

      undoRename(s.view, Q1, via);
      expect(qsets(s)).toEqual(['Q2{L=1,W=7}']);
      expect(qsets(await open(save(s, schema)))).toEqual(['Q2{L=1,W=7}']);

      s.view.restoreSetOverlay(del.setOverlay!.before);
      expect(qsets(s)).toEqual(['Q2{L=1,W=7}', 'Q{KeepQ=3,L=5}']);
      expect(qsets(await open(save(s, schema)))).toEqual(['Q2{L=1,W=7}', 'Q{KeepQ=3,L=5}']);
    });

    it('row 3: delete P, rename P2 to P -> P has P2 members in session and file, with undo', async () => {
      const s = await open(model(schema));
      const del = s.view.deletePropertySet(WALL, 'P');
      renameRecord(s.view, P2, 'P', via);

      expect(psets(s)).toEqual(['P{B=fromP2,Shared=keepP2}']);
      const exported = save(s, schema);
      expect(exported).toContain(guid(P2));
      expect(exported).not.toContain(guid(P1));
      expect(psets(await open(exported))).toEqual(['P{B=fromP2,Shared=keepP2}']);

      undoRename(s.view, P2, via);
      expect(psets(s)).toEqual(['P2{B=fromP2,Shared=keepP2}']);
      expect(psets(await open(save(s, schema)))).toEqual(['P2{B=fromP2,Shared=keepP2}']);

      s.view.restoreSetOverlay(del.setOverlay!.before);
      expect(psets(s)).toEqual(['P2{B=fromP2,Shared=keepP2}', 'P{A=fromP,Shared=oldP}']);
      expect(psets(await open(save(s, schema)))).toEqual(['P2{B=fromP2,Shared=keepP2}', 'P{A=fromP,Shared=oldP}']);
    });

    it('row 4: delete Q, rename Q2 to Q -> Q has Q2 members in session and file, with undo', async () => {
      const s = await open(model(schema));
      const del = s.view.deleteQuantitySet(WALL, 'Q');
      renameRecord(s.view, Q2, 'Q', via);

      expect(qsets(s)).toEqual(['Q{L=1,W=7}']);
      const exported = save(s, schema);
      expect(exported).toContain(guid(Q2));
      expect(exported).not.toContain(guid(Q1));
      expect(qsets(await open(exported))).toEqual(['Q{L=1,W=7}']);

      undoRename(s.view, Q2, via);
      expect(qsets(s)).toEqual(['Q2{L=1,W=7}']);
      expect(qsets(await open(save(s, schema)))).toEqual(['Q2{L=1,W=7}']);

      s.view.restoreSetOverlay(del.setOverlay!.before);
      expect(qsets(s)).toEqual(['Q2{L=1,W=7}', 'Q{KeepQ=3,L=5}']);
      expect(qsets(await open(save(s, schema)))).toEqual(['Q2{L=1,W=7}', 'Q{KeepQ=3,L=5}']);
    });
  });

  it('editing and inserting members on a sibling set after it takes a deleted set name works in both source orders', async () => {
    const reversed = (s: Schema): string => {
      const tag = s === 'IFC2X3' ? '' : ',$';
      return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('deleted-set-rename-rev.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${s}'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(1)}',$,'Wall',$,$,$,$,$${tag});
#103=IFCPROPERTYSINGLEVALUE('B','native desc',IFCLABEL('fromP2'),$);
#104=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('keepP2'),$);
#105=IFCPROPERTYBOUNDEDVALUE('Bound','bounded desc',IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(2.),$${tag});
#12=IFCPROPERTYSET('${guid(P2)}',$,'P2',$,(#103,#104,#105));
#101=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('fromP'),$);
#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('oldP'),$);
#11=IFCPROPERTYSET('${guid(P1)}',$,'P',$,(#101,#102));
#22=IFCRELDEFINESBYPROPERTIES('${guid(22)}',$,$,$,(#1),#12);
#21=IFCRELDEFINESBYPROPERTIES('${guid(21)}',$,$,$,(#1),#11);
#113=IFCQUANTITYLENGTH('L',$,$,1.${tag});
#114=IFCQUANTITYLENGTH('W',$,$,7.${tag});
#17=IFCELEMENTQUANTITY('${guid(Q2)}',$,'Q2',$,'m2',(#113,#114));
#111=IFCQUANTITYLENGTH('L',$,$,5.${tag});
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.${tag});
#15=IFCELEMENTQUANTITY('${guid(Q1)}',$,'Q',$,'m1',(#111,#112));
#24=IFCRELDEFINESBYPROPERTIES('${guid(24)}',$,$,$,(#1),#17);
#23=IFCRELDEFINESBYPROPERTIES('${guid(23)}',$,$,$,(#1),#15);
ENDSEC;
END-ISO-10303-21;
`;
    };
    for (const src of [model(schema), reversed(schema)]) {
      const s = await open(src);
      s.view.deletePropertySet(WALL, 'P');
      s.view.setAttribute(P2, 'Name', 'P');
      s.view.setProperty(WALL, 'P', 'Shared', 'edited', PropertyValueType.Label);
      s.view.setProperty(WALL, 'P', 'Added', 'fresh', PropertyValueType.Label);

      s.view.deleteQuantitySet(WALL, 'Q');
      s.view.setAttribute(Q2, 'Name', 'Q');
      s.view.setQuantity(WALL, 'Q', 'L', 9, QuantityType.Length);
      s.view.setQuantity(WALL, 'Q', 'Added', 4, QuantityType.Length);

      expect(qsets(s)).toEqual(['Q{Added=4,L=9,W=7}']);
      const exported = save(s, schema);
      expect(exported).toContain(guid(P2));
      expect(exported).not.toContain(guid(P1));
      expect(exported).toContain(guid(Q2));
      expect(exported).not.toContain(guid(Q1));
      if (src.includes('IFCPROPERTYBOUNDEDVALUE')) {
        expect(exported).toContain("IFCPROPERTYSINGLEVALUE('B','native desc',IFCLABEL('fromP2'),$)");
        expect(exported).toContain("IFCPROPERTYBOUNDEDVALUE('Bound','bounded desc',IFCLENGTHMEASURE(10.),IFCLENGTHMEASURE(2.),$");
      }

      const file = await open(exported);
      expect(qsets(file)).toEqual(['Q{Added=4,L=9,W=7}']);
      const pProps = file.view.getForEntity(WALL).find(set => set.name === 'P')?.properties.map(p => `${p.name}=${String(p.value)}`).sort();
      expect(pProps).toContain('Added=fresh');
      expect(pProps).toContain('B=fromP2');
      expect(pProps).toContain('Shared=edited');
    }

    // True delete + recreate still drops deleted source members rather than reusing them.
    const recreate = await open(model(schema));
    recreate.view.deletePropertySet(WALL, 'P');
    recreate.view.setProperty(WALL, 'P', 'Fresh', 'only', PropertyValueType.Label);
    const recreatedFile = save(recreate, schema);
    expect(recreatedFile).not.toContain("IFCPROPERTYSINGLEVALUE('A'");
    expect(recreatedFile).not.toContain("IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('oldP')");
    expect(psets(await open(recreatedFile))).toEqual(['P2{B=fromP2,Shared=keepP2}', 'P{Fresh=only}']);
  });

  it('journal import and overlay snapshot preserve record-bound deletions across renames', async () => {
    const s = await open(model(schema));
    s.view.deletePropertySet(WALL, 'P');
    s.view.setAttribute(P2, 'Name', 'P');
    s.view.deleteQuantitySet(WALL, 'Q');
    s.view.setAttribute(Q1, 'Name', 'R');

    const replayed = await open(model(schema));
    replayed.view.importMutations(s.view.exportMutations());
    expect(psets(replayed)).toEqual(['P{B=fromP2,Shared=keepP2}']);
    expect(qsets(replayed)).toEqual(['Q2{L=1,W=7}']);
    const replayedFile = await open(save(replayed, schema));
    expect(psets(replayedFile)).toEqual(['P{B=fromP2,Shared=keepP2}']);
    expect(qsets(replayedFile)).toEqual(['Q2{L=1,W=7}']);

    const hash = `sha256:${'a'.repeat(64)}`;
    const snap = snapshotOverlay(s.view, { sourceContentHash: hash });
    const restored = await open(model(schema));
    restoreOverlay(restored.view, snap, { sourceContentHash: hash });
    expect(psets(restored)).toEqual(['P{B=fromP2,Shared=keepP2}']);
    expect(qsets(restored)).toEqual(['Q2{L=1,W=7}']);
  });
});

describe('#15076 live reattachment of another filled set after deletion (#15365)', () => {
  const filledOtherOwner = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('reattach-other.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1A00000000000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('1A00000000000000000010',$,'Wall',$,$,$,$,$,$);
#31=IFCPROPERTYSET('1A00000000000000000031',$,'P',$,(#33,#34));
#32=IFCRELDEFINESBYPROPERTIES('1A00000000000000000032',$,$,$,(#10),#31);
#33=IFCPROPERTYLISTVALUE('A',$,(IFCLABEL('x'),IFCLABEL('y')),$);
#34=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('c'),$);
#41=IFCPROPERTYSET('1A00000000000000000041',$,'P',$,(#43));
#42=IFCRELDEFINESBYPROPERTIES('1A00000000000000000042',$,$,$,(#60),#41);
#43=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('other'),$);
#60=IFCWALL('1A00000000000000000060',$,'Other wall',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

  it('keeps a relation created after deletion for another filled set without duplicating it', async () => {
    const s = await open(filledOtherOwner);
    s.view.setAttributeSource(s.store);
    s.view.setExpressIdWatermark(Math.max(...s.store.entityIndex.byId.keys()));
    s.view.deletePropertySet(10, 'P');
    const rel = s.view.createEntity('IfcRelDefinesByProperties', ['1A00000000000000000061', null, null, null, ['#10'], '#41']);

    const exported = save(s, 'IFC4');
    expect(exported).toContain(`#${rel.expressId}=IFCRELDEFINESBYPROPERTIES(`);
    expect(exported).toContain('#41=IFCPROPERTYSET(');
    expect(exported).toContain('#42=IFCRELDEFINESBYPROPERTIES(');
    expect(exported).not.toContain('#31=');
    expect(exported).not.toContain('#32=');
    expect(exported.match(/=IFCPROPERTYSET\(/g)).toHaveLength(1);

    const reopened = await open(exported);
    expect(psets(reopened, 10)).toEqual(['P{A=other}']);
    expect(psets(reopened, 60)).toEqual(['P{A=other}']);
  });

  it('applies a later property edit to a filled set reattached after deletion without duplicating the relation', async () => {
    const s = await open(filledOtherOwner);
    s.view.setAttributeSource(s.store);
    s.view.setExpressIdWatermark(Math.max(...s.store.entityIndex.byId.keys()));
    s.view.deletePropertySet(10, 'P');
    const rel = s.view.createEntity('IfcRelDefinesByProperties', ['1A00000000000000000061', null, null, null, ['#10'], '#41']);
    s.view.setProperty(10, 'P', 'B', 'b', PropertyValueType.Label);

    const exported = save(s, 'IFC4');
    expect(exported).not.toContain('#31=');
    expect(exported).not.toContain('#32=');
    expect(exported).not.toContain(`#${rel.expressId}=`);
    expect(exported).toContain('#41=IFCPROPERTYSET(');
    expect(exported).toContain('#42=IFCRELDEFINESBYPROPERTIES(');
    expect(exported).toContain("#43=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('other'),$);");
    expect(exported).toContain("IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);");
    expect(exported.match(/=IFCPROPERTYSET\(/g)).toHaveLength(2);

    const reopened = await open(exported);
    expect(psets(reopened, 10)).toEqual(['P{A=other,B=b}']);
    expect(psets(reopened, 60)).toEqual(['P{A=other}']);
  });
});
