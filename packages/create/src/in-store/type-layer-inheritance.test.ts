/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { effectiveMetadataRecord, IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { readRelatedLists } from './resolve-relations.js';
import { followTypeLayersOnRetypeInStore } from './type-layer-inheritance.js';

// Usage #21 spans two associations that both mention #101. Usage #22 also
// belongs to #105, which stays on the old type when the other walls move.
const model = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALLTYPE('0000000000000000000001',$,'Old',$,$,$,$,$,$,.STANDARD.);
#2=IFCWALLTYPE('0000000000000000000002',$,'New',$,$,$,$,$,$,.STANDARD.);
#3=IFCPROJECT('0000000000000000000003',$,'P',$,$,$,$,$,#4);
#4=IFCUNITASSIGNMENT((#5));
#5=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#11=IFCMATERIALLAYERSET((#13),'Old',$);
#12=IFCMATERIALLAYERSET((#14),'New',$);
#13=IFCMATERIALLAYER($,200.,$,$,$,$,$);
#14=IFCMATERIALLAYER($,300.,$,$,$,$,$);
#21=IFCMATERIALLAYERSETUSAGE(#11,.AXIS2.,.POSITIVE.,-100.,$);
#22=IFCMATERIALLAYERSETUSAGE(#11,.AXIS2.,.NEGATIVE.,-100.,2500.);
#101=IFCWALL('0000000000000000000101',$,$,$,$,$,$,$,$);
#102=IFCWALL('0000000000000000000102',$,$,$,$,$,$,$,$);
#103=IFCWALL('0000000000000000000103',$,$,$,$,$,$,$,$);
#104=IFCWALL('0000000000000000000104',$,$,$,$,$,$,$,$);
#105=IFCWALL('0000000000000000000105',$,$,$,$,$,$,$,$);
#201=IFCRELDEFINESBYTYPE('0000000000000000000201',$,$,$,(#101,#102,#103,#104,#105),#1);
#202=IFCRELASSOCIATESMATERIAL('0000000000000000000202',$,$,$,(#1),#11);
#203=IFCRELASSOCIATESMATERIAL('0000000000000000000203',$,$,$,(#2),#12);
#204=IFCRELASSOCIATESMATERIAL('0000000000000000000204',$,$,$,(#103,#101),#21);
#205=IFCRELASSOCIATESMATERIAL('0000000000000000000205',$,$,$,(#104,#105),#22);
#206=IFCRELASSOCIATESMATERIAL('0000000000000000000206',$,$,$,(#102,#101),#21);
ENDSEC;
END-ISO-10303-21;`;

it('retypes walls without recopying accumulated layer set or usage IDs (#15259)', async () => {
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(model).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const target = { dataStore, view, editor: new StoreEditor(dataStore, view) };
  const selected = Object.freeze([102, 104, 101, 102, 103]);

  // Keep the first array installed per key in each map. If an append copies
  // the prefix into a replacement array, the first array stops growing.
  const firstBuckets: [unknown, unknown[]][] = [];
  const originalSet = Map.prototype.set;
  let moved: number[];
  try {
    Map.prototype.set = function <K, V>(this: Map<K, V>, key: K, value: V) {
      if ((key === 11 || key === 21) && Array.isArray(value) && !this.has(key)) {
        firstBuckets.push([key, value]);
      }
      return originalSet.call(this, key, value);
    };
    moved = followTypeLayersOnRetypeInStore(target, 2, selected);
  } finally {
    Map.prototype.set = originalSet;
  }

  expect(firstBuckets).toContainEqual([11, [102, 104, 101, 103]]);
  expect(firstBuckets).toContainEqual([21, [103, 101, 102, 101]]);
  expect(moved).toEqual([103, 101, 102, 101, 104]);

  const relations = readRelatedLists(dataStore, 'IfcRelAssociatesMaterial', view);
  const usage = (id: number) => effectiveMetadataRecord(dataStore, id, view)!.attributes;
  expect(relations.filter(r => r.relatingId === 21).map(r => r.relatedIds)).toEqual([[103, 101], [102, 101]]);
  expect(usage(21)).toEqual([12, '.AXIS2.', '.POSITIVE.', -150, null]);
  expect(relations.find(r => r.relatingId === 22)?.relatedIds).toEqual([105]);
  expect(usage(22)).toEqual([11, '.AXIS2.', '.NEGATIVE.', -100, 2500]);
  const split = relations.find(r => r.relatedIds.includes(104))!.relatingId!;
  expect(usage(split)).toEqual([12, '.AXIS2.', '.NEGATIVE.', -150, 2500]);
});
