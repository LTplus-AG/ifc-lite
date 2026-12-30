/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  IfcParser,
  compressSource,
  compressSourceInPlace,
  sourceBlockStats,
} from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { placementGraph } from './placement-dependents.js';
import { decodeOpfsSource, encodeOpfsSource } from '../../services/opfs-cache/opfs-source-codec.js';

function buildMultiGeometryModel(): string {
  const geom = Array.from({ length: 420 }, (_, i) => {
    const pId = 2000 + i * 3;
    return `#${pId}=IFCCARTESIANPOINT((${i}.0,${i + 1}.0,0.));
#${pId + 1}=IFCCARTESIANPOINT((${i + 2}.0,${i + 3}.0,0.));
#${pId + 2}=IFCPOLYLOOP((#${pId},#${pId + 1},#${pId}));`;
  }).join('\n');
  return `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('dependents.ifc','2026-12-28T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#40=IFCBUILDINGSTOREY('3BXk9GCxj5V9eCELW6qKoB',$,'Level 1',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT($,#5);
#50=IFCWALL('3cUkl32yn9qRSPvBJVyWYp',$,'Wall',$,$,#51,$,$,.STANDARD.);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,$,$);
#53=IFCCARTESIANPOINT((2.,1.,0.));
#60=IFCOPENINGELEMENT('1cUkl32yn9qRSPvBJVyWYq',$,'Opening',$,$,#61,$,$,.OPENING.);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,$,$);
#63=IFCCARTESIANPOINT((1.,0.,0.));
#70=IFCDOOR('0dUkl32yn9qRSPvBJVyWYs',$,'Door',$,$,#71,$,$,2.,1.,$,$,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,$,$);
#73=IFCCARTESIANPOINT((0.,0.,0.5));
${geom}
ENDSEC;
END-ISO-10303-21;`;
}

describe('placementGraph on block-compressed and OPFS-reopened sources (#15459)', () => {
  it('finds placement dependents without inflating unrelated geometry blocks', async () => {
    const raw = new TextEncoder().encode(buildMultiGeometryModel());
    const store = await new IfcParser().parseColumnar(raw.buffer, { disableWorkerScan: true });
    const payload = compressSource(store.source.materialize(), 512);
    assert.ok(payload.storedMask.length >= 80, `expected >= 80 blocks, got ${payload.storedMask.length}`);
    assert.equal(compressSourceInPlace(store.source, payload), true);

    const view = new MutablePropertyView(null, 'm');
    const deps = Array.from(placementGraph(store, view).dependents([50])).sort((a, b) => a - b);
    assert.deepEqual(deps, [60, 70]);
    const inflates = sourceBlockStats(store.source)!.counters.inflates;
    assert.ok(inflates <= 20, `expected <= 20 block inflates, got ${inflates}`);
  });

  it('preserves the block reference filter through OPFS encode/decode and accepts legacy snapshots without one', async () => {
    const raw = new TextEncoder().encode(buildMultiGeometryModel());
    const store = await new IfcParser().parseColumnar(raw.buffer, { disableWorkerScan: true });
    const { contentKey, ...compressed } = compressSource(raw, 512);
    assert.ok(compressed.storedMask.length >= 80);

    const opfsBuf = encodeOpfsSource({ kind: 'blocked', contentKey, ...compressed });
    const decoded = decodeOpfsSource(opfsBuf, true);
    assert.ok(decoded);
    const reopenedStore = { ...store, source: decoded };
    const view = new MutablePropertyView(null, 'm');
    const deps = Array.from(placementGraph(reopenedStore, view).dependents([50])).sort((a, b) => a - b);
    assert.deepEqual(deps, [60, 70]);
    const inflates = sourceBlockStats(decoded)!.counters.inflates;
    assert.ok(inflates <= 20, `expected <= 20 block inflates after OPFS round-trip, got ${inflates}`);

    // A filter written under other rules, or without a version, may miss references: it is left out and every block read.
    for (const version of [undefined, 0, 2]) {
      const stale = { ...compressed, refBloom: { ...Reflect.get(compressed, 'refBloom' as string), version } };
      const source = decodeOpfsSource(encodeOpfsSource({ kind: 'blocked', contentKey, ...stale }), false);
      assert.ok(source, `version ${version} must still open`);
      const found = Array.from(placementGraph({ ...store, source }, view).dependents([50])).sort((a, b) => a - b);
      assert.deepEqual(found, [60, 70]);
      assert.ok(sourceBlockStats(source)!.counters.inflates >= compressed.storedMask.length / 2, `version ${version} was used`);
    }

    // Legacy OPFS source.bin lacking refBloom metadata must still decode cleanly.
    const legacyBuf = encodeOpfsSource({
      kind: 'blocked',
      contentKey,
      blocks: compressed.blocks,
      index: compressed.index,
      storedMask: compressed.storedMask,
      blockSize: compressed.blockSize,
      totalLength: compressed.totalLength,
    });
    const legacyDecoded = decodeOpfsSource(legacyBuf, true);
    assert.ok(legacyDecoded);
    assert.deepEqual(legacyDecoded.materialize(), raw);
  });
});
