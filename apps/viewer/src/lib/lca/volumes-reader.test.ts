/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractMaterialVolumes, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { configureMutationView } from '@/utils/configureMutationView';
import { collectShares } from './collect-shares';
import type { ReadElementVolumes } from './volumes-reader';

const IFC = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#10=IFCWALL('w',$,'Wall',$,$,$,$,$,$);
#11=IFCMATERIAL('Beton',$,$);
#12=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#10),#11);
#20=IFCQUANTITYVOLUME('NetVolume',$,$,8.,$);
#21=IFCELEMENTQUANTITY('q',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#21);
ENDSEC;
END-ISO-10303-21;`;

describe('readElementVolumes (#13356)', () => {
  it('reads a parsed model\'s material volumes through its live edits', async () => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(IFC).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(store.properties ?? null, 'a');
    configureMutationView(view, store);
    const volumes = (version: number) => collectShares([{ modelId: 'a', store, idOffset: 0, view }], version)
      .map((s) => [s.elementId, s.ifcType, s.materialName, s.quantities.m3]);

    assert.deepEqual(volumes(0), [[10, 'IfcWall', 'Beton', 8]]);
    view.setQuantity(10, 'Qto_WallBaseQuantities', 'NetVolume', 12, QuantityType.Volume);
    assert.deepEqual(volumes(1), [[10, 'IfcWall', 'Beton', 12]]);
  });

  it('decodes a shared material association once for an unedited model (Neon r4 on #13582)', async () => {
    const { store, decodes, unedited } = await sharedModel();
    const linear = unedited();
    assert.deepEqual(linear.map((s) => [s.materialName, s.quantities.m3]), Array(WALLS).fill(['Beton', 8]));
    assert.ok(decodes() <= 2, `the association was decoded ${decodes()} times for ${WALLS} walls`);
    // Same shares as reading without a view, which decodes it per wall.
    assert.deepEqual(unedited(store, nullView), linear);
    assert.ok(decodes() >= WALLS);
  });

  it('keeps the source-only path while relationships are still pending (Neon r5 on #13582)', async () => {
    const { store, decodes, unedited } = await sharedModel();
    const pending: IfcDataStore = { ...store, relationshipsPending: true };
    const expected = unedited(pending, nullView);
    decodes();
    assert.deepEqual(unedited(pending), expected);
    assert.equal(decodes(), 0);
  });

  it('keeps the source-only path for a store without a relationship graph (Neon r5 on #13582)', async () => {
    // A second project sends unit resolution through the ownership graph, which an empty view reads directly.
    const { store, unedited } = await sharedModel("#5=IFCPROJECT('p2',$,'Second',$,$,$,$,$,#2);");
    const graphless: IfcDataStore = { ...store, relationships: undefined as unknown as IfcDataStore['relationships'] };
    assert.deepEqual(unedited(graphless), unedited(graphless, nullView));
  });
});

const WALLS = 40;
const nullView: ReadElementVolumes = (s, id) => extractMaterialVolumes(s, id, null);

/** 40 walls sharing one material association and one quantity set, plus `extra` records, and a counter of the association's decodes. */
async function sharedModel(extra = '') {
  const ids = Array.from({ length: WALLS }, (_, i) => `#${100 + i}`).join(',');
  const walls = Array.from({ length: WALLS }, (_, i) => `#${100 + i}=IFCWALL('w${i}',$,'Wall',$,$,$,$,$,$);`).join('\n');
  const text = IFC.replace(/#10=IFCWALL[^\n]*\n/, `${walls}\n`).replaceAll('(#10)', `(${ids})`).replace('#11=', `${extra}\n#11=`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  // The parser decodes the association's record on every uncached lookup.
  const byId = store.entityIndex.byId;
  const get = byId.get.bind(byId);
  let count = 0;
  byId.get = (id) => { if (id === 12) count++; return get(id); };
  const decodes = () => { const n = count; count = 0; return n; };
  const unedited = (s: IfcDataStore = store, read?: ReadElementVolumes) => collectShares([{ modelId: 'a', store: s, idOffset: 0, view: null }], 0, read);
  return { store, decodes, unedited };
}
