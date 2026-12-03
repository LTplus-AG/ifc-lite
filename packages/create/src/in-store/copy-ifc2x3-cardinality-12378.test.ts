/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12378: in IFC2X3 a shape belongs to one product (`ShapeOfProduct SET [1:1]`)
 * and a property set to one IfcRelDefinesByProperties (`PropertyDefinitionOf
 * SET [0:1]`). A copy therefore gets its own shape records and joins the
 * existing relationship. IFC4 allows both, so it keeps sharing.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { copyBatchInStore, copyToStoreysInStore } from './copy-batch.js';

const fixture = (schema: 'IFC2X3' | 'IFC4', styled = false) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#4);
#4=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#6=IFCAXIS2PLACEMENT3D(#7,$,$);
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCCARTESIANPOINT((0.,0.,3.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCLOCALPLACEMENT($,#6);
#14=IFCLOCALPLACEMENT(#10,#6);
#15=IFCLOCALPLACEMENT($,#9);
#11=IFCBUILDINGSTOREY('0000000000000000000011',$,'L0',$,$,#10,$,$,.ELEMENT.,0.);
#12=IFCBUILDINGSTOREY('0000000000000000000012',$,'L1',$,$,#15,$,$,.ELEMENT.,3.);
#13=IFCRELAGGREGATES('0000000000000000000013',$,$,$,#1,(#11,#12));
#20=IFCWALL('0000000000000000000020',$,'Wall',$,$,#14,#30,$${schema === 'IFC4' ? ',$' : ''});
#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000021',$,$,$,(#20),#11);
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31${styled ? ',#35' : ''}));
#31=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#32));
${styled ? "#35=IFCSTYLEDREPRESENTATION(#5,'Style','Material',(#36));\n#36=IFCSTYLEDITEM($,(#37),$);\n#37=IFCCOLOURRGB($,0.5,0.5,0.5);\n" : ''}#32=IFCEXTRUDEDAREASOLID(#33,#6,#34,3.);
#33=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);
#34=IFCDIRECTION((0.,0.,1.));
#40=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#41=IFCPROPERTYSET('0000000000000000000041',$,'Pset_A',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000042',$,$,$,(#20),#41);
#43=IFCPROPERTYSET('0000000000000000000043',$,'Pset_B',$,(#40));
#44=IFCRELDEFINESBYPROPERTIES('0000000000000000000044',$,$,$,(#20),#43);
ENDSEC;
END-ISO-10303-21;`;

const WALL = 20;
const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

async function session(schema: 'IFC2X3' | 'IFC4', styled = false) {
  const store: IfcDataStore = await parse(fixture(schema, styled));
  const view = new MutablePropertyView(null, 'm');
  const save = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true, timeStamp: '2026-01-01T00:00:00' }).content);
  return { store, view, save, editor: () => new StoreEditor(store, view) };
}
type Session = Awaited<ReturnType<typeof session>>;

const records = (text: string, type: string) => [...text.matchAll(new RegExp(`^#(\\d+)=${type}\\((.*)\\);$`, 'gm'))].map(m => ({ id: Number(m[1]), args: m[2] }));
const refs = (list: string) => [...list.matchAll(/#(\d+)/g)].map(m => Number(m[1]));

/** What the exported file says about each product's shape and each property set's relationships. */
function summary(text: string) {
  const shapes = records(text, 'IFCWALL').map(p => /,(#\d+),\$(?:,\$)?$/.exec(p.args)?.[1]);
  const byProperties = records(text, 'IFCRELDEFINESBYPROPERTIES').map(r => {
    const m = /^'[^']*',[^,]*,[^,]*,[^,]*,\(([^)]*)\),(#\d+)$/.exec(r.args)!;
    return { related: refs(m[1]).sort((a, b) => a - b), relating: m[2] };
  });
  return { shapes, byProperties, representations: records(text, 'IFCSHAPEREPRESENTATION'), productShapes: records(text, 'IFCPRODUCTDEFINITIONSHAPE') };
}

describe('copies in an IFC2X3 model (#12378)', () => {
  const copies: Array<[string, (s: Session) => number]> = [
    ['duplicate', s => copyBatchInStore(s.store, s.editor(), [WALL], [{ offset: [1, 0, 0] }], { duplicate: {} })[0].copyId],
    ['copy to a storey', s => copyToStoreysInStore(s.store, s.editor(), [WALL], [12])[0].copies[0].copyId],
  ];
  for (const [name, copy] of copies) {
    it(`${name}: the copy has its own shape and joins each existing property relationship`, async () => {
      const s = await session('IFC2X3');
      const copyId = copy(s);
      const out = summary(s.save());
      // Own IfcProductDefinitionShape and IfcShapeRepresentation, over the same geometry item.
      expect(out.productShapes).toHaveLength(2);
      expect(out.representations).toHaveLength(2);
      expect(new Set(out.shapes).size).toBe(2);
      expect(out.representations.map(r => r.args.match(/\(#(\d+)\)\)?$/)![1])).toEqual(['32', '32']);
      // One relationship per shared set, naming both products.
      expect(out.byProperties).toHaveLength(2);
      expect(out.byProperties.map(r => r.relating).sort()).toEqual(['#41', '#43']);
      for (const rel of out.byProperties) expect(rel.related).toEqual([WALL, copyId]);
    });
  }

  it('duplicate: a style representation in the shape is copied too, since IfcRepresentation sits in at most one shape (OfProductRepresentation SET [0:1])', async () => {
    const s = await session('IFC2X3', true);
    copyBatchInStore(s.store, s.editor(), [WALL], [{ offset: [1, 0, 0] }], { duplicate: {} });
    const text = s.save();
    const styled = records(text, 'IFCSTYLEDREPRESENTATION');
    expect(styled).toHaveLength(2);
    const owners = records(text, 'IFCPRODUCTDEFINITIONSHAPE').map(p => refs(p.args).filter(id => styled.some(r => r.id === id)));
    expect(owners.map(o => o.length)).toEqual([1, 1]);
    expect(new Set(owners.flat()).size).toBe(2);
  });

  it('duplicate: a property set logically deleted from the source is not inherited through its relationship', async () => {
    const s = await session('IFC2X3');
    s.view.setOnDemandExtractor(target => extractPropertiesOnDemand(s.store, target));
    s.view.deletePropertySet(WALL, 'Pset_A');
    const copyId = copyBatchInStore(s.store, s.editor(), [WALL], [{ offset: [1, 0, 0] }], { duplicate: {} })[0].copyId;
    const rels = summary(s.save()).byProperties;
    const ofCopy = rels.filter(r => r.related.includes(copyId));
    expect(ofCopy.map(r => r.relating)).toEqual(['#43']);
    expect(rels.filter(r => r.relating === '#41').every(r => !r.related.includes(copyId))).toBe(true);
  });

  it('undoing a duplicate removes the copy from the existing relationships and its shape records', async () => {
    const s = await session('IFC2X3');
    const before = s.save();
    const copyId = recordCompoundMutation(s.view, draft => copyBatchInStore(s.store, new StoreEditor(s.store, draft), [WALL], [{ offset: [1, 0, 0] }], { duplicate: {} })[0].copyId);
    const joined = summary(s.save()).byProperties;
    expect(joined).toHaveLength(2);
    expect(joined.every(r => r.related.includes(copyId))).toBe(true);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The copy must undo as one operation'); });
    expect(s.save()).toBe(before);
  });
});

describe('copies in an IFC4 model keep sharing (#12378 control)', () => {
  it('shares the shape and gives each set a relationship for the copy', async () => {
    const s = await session('IFC4');
    const copyId = copyBatchInStore(s.store, s.editor(), [WALL], [{ offset: [1, 0, 0] }], { duplicate: {} })[0].copyId;
    const out = summary(s.save());
    expect(out.productShapes).toHaveLength(1);
    expect(out.representations).toHaveLength(1);
    expect(out.shapes).toHaveLength(2);
    expect(new Set(out.shapes).size).toBe(1);
    expect(out.byProperties).toHaveLength(4);
    expect(out.byProperties.filter(r => r.related.length === 1 && r.related[0] === copyId)).toHaveLength(2);
    expect(out.byProperties.filter(r => r.related.length === 1 && r.related[0] === WALL)).toHaveLength(2);
  });
});
