/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Legacy single-product removal parity (#16138 review Point 6 & Point 3):
 * `removeProductInStore` and `removeProductRecorded` keep `main`'s exact
 * returned id order, deletion journal, per-root 100,000 work allowance, and
 * non-tombstoning behavior on tabular/empty-index stores.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, buildTabularDataStore } from '@ifc-lite/parser';
import {
  EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder, StringTable,
} from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { removeProductInStore, removeProductRecorded } from './product-removal.js';

const guid = (id: number): string => `'${String(id).padStart(22, '0')}'`;

const STAIR_PRIVATE_AXIS_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('parity.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#5),$);
#2=IFCLOCALPLACEMENT($,#3);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#30=IFCSTAIRFLIGHT(${guid(30)},$,'Flight 1',$,$,#31,#32,$,$,$,$,$,$);
#31=IFCLOCALPLACEMENT(#2,#3);
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
#33=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#34));
#34=IFCEXTRUDEDAREASOLID($,#3,$,3.);
#60=IFCOPENINGELEMENT(${guid(60)},$,'Opening',$,$,#61,#62,$,$);
#61=IFCLOCALPLACEMENT(#31,#3);
#62=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));
#63=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#64));
#64=IFCEXTRUDEDAREASOLID($,#3,$,1.);
#65=IFCRELVOIDSELEMENT(${guid(65)},$,$,$,#30,#60);
#70=IFCDOOR(${guid(70)},$,'Door 1',$,$,#71,#72,$,$,$,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#76);
#72=IFCPRODUCTDEFINITIONSHAPE($,$,(#73));
#73=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#74));
#74=IFCEXTRUDEDAREASOLID($,#3,$,2.);
#75=IFCRELFILLSELEMENT(${guid(75)},$,$,$,#60,#70);
#76=IFCAXIS2PLACEMENT3D(#77,#78,#79);
#77=IFCCARTESIANPOINT((0.3,0.7,0.));
#78=IFCDIRECTION((0.,0.,1.));
#79=IFCDIRECTION((0.,1.,0.));
#80=IFCMATERIAL('Concrete');
#81=IFCMATERIALLAYER(#80,0.2,$);
#82=IFCMATERIALLAYERSET((#81),$);
#83=IFCMATERIALLAYERSETUSAGE(#82,.AXIS2.,.POSITIVE.,0.);
#84=IFCRELASSOCIATESMATERIAL(${guid(84)},$,$,$,(#30),#83);
ENDSEC;
END-ISO-10303-21;
`;

// Exact returned sequence from origin/main:
// host -> fills/rels/features -> displaced door axis (LIFO) -> material rel -> opening shape -> host shape -> placements -> material usage.
const EXPECTED_MAIN_SEQUENCE = [
  30, 75, 65, 60,
  76, 79, 78, 77,
  84,
  62, 63, 64,
  32, 33, 34,
  61, 31,
  83,
];

async function parse(step: string) {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    { disableWorkerScan: true },
  );
}

describe('legacy removeProductInStore / removeProductRecorded parity with main (#16138)', () => {
  it('retires displaced axes before material associations, shapes, and placements in the exact main sequence', async () => {
    const store = await parse(STAIR_PRIVATE_AXIS_IFC);
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);

    const removed = removeProductInStore(store, editor, 30);
    expect(removed).toEqual(EXPECTED_MAIN_SEQUENCE);

    const deletedInJournal = view.getMutations()
      .filter((m) => m.type === 'DELETE_ENTITY')
      .map((m) => m.entityId);
    expect(deletedInJournal).toEqual(EXPECTED_MAIN_SEQUENCE);

    // Recorded variant produces the exact same journal and restores byte-identically on undo.
    const recStore = await parse(STAIR_PRIVATE_AXIS_IFC);
    const recView = new MutablePropertyView(null, 'm');
    const recEditor = new StoreEditor(recStore, recView);
    const exportStep = () => new TextDecoder().decode(
      new StepExporter(recStore, recView).export({ schema: 'IFC4', applyMutations: true, timeStamp: '2027-01-02T00:00:00' }).content,
    );
    const before = exportStep();
    expect(removeProductRecorded(recStore, recEditor, 30)).toBe(true);
    expect(recView.getMutations().filter((m) => m.type === 'DELETE_ENTITY').map((m) => m.entityId))
      .toEqual(EXPECTED_MAIN_SEQUENCE);
    undoRecordedMutationOperations(recView, 1, () => { throw new Error('expected one compound undo'); });
    expect(exportStep()).toBe(before);
  });

  it('gives each retired shape its own 100,000-visit allowance (55,000 + 55,000 items both fit)', async () => {
    const many = (ref: string, count: number) => Array.from({ length: count }, () => ref).join(',');
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('budget.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#5),$);
#2=IFCLOCALPLACEMENT($,#3);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#20=IFCWALL(${guid(20)},$,'W',$,$,#21,#30,$,$);
#21=IFCLOCALPLACEMENT(#2,#3);
#30=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#31=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(${many('#32', 55_000)}));
#32=IFCEXTRUDEDAREASOLID($,#3,$,3.);
#40=IFCOPENINGELEMENT(${guid(40)},$,'O',$,$,#41,#43,$,$);
#41=IFCLOCALPLACEMENT(#21,#3);
#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#44=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(${many('#45', 55_000)}));
#45=IFCEXTRUDEDAREASOLID($,#3,$,1.);
#50=IFCRELVOIDSELEMENT(${guid(50)},$,$,$,#20,#40);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await parse(step);
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);

    const removed = removeProductInStore(store, editor, 20);
    expect(removed).toEqual([20, 50, 40, 43, 44, 45, 30, 31, 32, 41, 21]);
  });

  it('does not tombstone a tabular empty-index base entity through legacy removeProductInStore', () => {
    const strings = new StringTable();
    const entities = new EntityTableBuilder(1, strings);
    entities.add(42, 'IFCWALL', '0000000000000000000042', 'W', '', '');
    const tabular = buildTabularDataStore(
      {
        strings,
        entities: entities.build(),
        properties: new PropertyTableBuilder(strings).build(),
        quantities: new QuantityTableBuilder(strings).build(),
        relationships: new RelationshipGraphBuilder().build(),
      },
      {
        schemaVersion: 'IFC5',
        source: new ArrayBuffer(0),
        fileSize: 0,
        parseTime: 0,
        lengthUnitScale: 1,
        lengthUnitSource: 'default',
      },
    );
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(tabular, view);
    expect(removeProductInStore(tabular, editor, 42)).toEqual([]);
    expect(view.isDeleted(42)).toBe(false);
    expect(removeProductRecorded(tabular, editor, 42)).toBe(false);
  });

  it('does not decode a many-opening wall or its openings when deleting an unrelated product, and preserves opening tie order when deleting the wall', async () => {
    const openingCount = 40;
    const lines: string[] = [];
    for (let i = 0; i < openingCount; i++) {
      const openingId = 100 + i;
      const relId = 200 + i;
      lines.push(
        `#${openingId}=IFCOPENINGELEMENT(${guid(openingId)},$,'O${i}',$,$,$,$,$,$);`,
        `#${relId}=IFCRELVOIDSELEMENT(${guid(relId)},$,$,$,#20,#${openingId});`,
      );
    }
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('many-openings.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,$);
#20=IFCWALL(${guid(20)},$,'BusyWall',$,$,$,$,$,$);
#30=IFCWALL(${guid(30)},$,'OtherWall',$,$,$,$,$,$);
${lines.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
    const store = await parse(step);
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);

    const origGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    let busyWallReads = 0;
    let openingReads = 0;
    store.entityIndex.byId.get = (id: number) => {
      if (id === 20) busyWallReads++;
      if (id >= 100 && id < 100 + openingCount) openingReads++;
      return origGet(id);
    };
    try {
      expect(removeProductInStore(store, editor, 30)).toEqual([30]);
    } finally {
      store.entityIndex.byId.get = origGet;
    }
    expect(busyWallReads).toBe(0);
    expect(openingReads).toBe(0);

    // Deleting the busy wall itself retires its 40 voids in exact tie order followed by its 40 openings innermost-first.
    const removedWall = removeProductInStore(store, editor, 20);
    expect(removedWall).toEqual([
      20,
      ...Array.from({ length: openingCount }, (_, i) => 200 + i),
      ...Array.from({ length: openingCount }, (_, i) => 100 + openingCount - 1 - i),
    ]);
  });
});
