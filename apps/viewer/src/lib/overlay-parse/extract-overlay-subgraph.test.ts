/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, LazyByTypeMap, type IfcDataStore } from '@ifc-lite/parser';
import * as overlayParse from './index.js';

const SAMPLE_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sample.ifc','2026-01-01T00:00:00',('a'),('b'),'c','d','e');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#10=IFCCARTESIANPOINT((0.,0.,0.));',
  '#11=IFCCARTESIANPOINT((10.,0.,0.));',
  '#12=IFCPOLYLINE((#10,#11));',
  "#13=IFCGRIDAXIS('A',#12,.T.);",
  "#14=IFCGRID('0000000000000000000014',$,'Grid',$,$,$,$,(#13),(),$);",
  '#20=IFCCARTESIANPOINT((1.,2.,3.));',
  '#21=IFCPOLYLINE((#20));',
  '#22=IFCSHAPEREPRESENTATION($,\'Annotation\',\'Curve2D\',(#21));',
  '#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));',
  "#24=IFCANNOTATION('0000000000000000000024',$,'Note',$,$,$,#23);",
  '#25=IFCCOLOURRGB($,1.,0.,0.);',
  '#26=IFCSURFACESTYLERENDERING(#25,0.,$,$,$,$,$,$,.NOTDEFINED.);',
  '#27=IFCSURFACESTYLE(\'Red\',.BOTH.,(#26));',
  '#28=IFCSTYLEDITEM(#21,(#27),$);',
  "#29=IFCTYPEPRODUCT('0000000000000000000029',$,'NoteType',$,$,$,$,$,$);",
  "#33=IFCRELDEFINESBYTYPE('0000000000000000000033',$,$,$,(#24),#29);",
  '#30=IFCCARTESIANPOINT((99.,99.,99.));',
  "#31=IFCWALL('0000000000000000000031',$,'UnrelatedWall',$,$,$,$,$,$);",
  '#32=IFCSTYLEDITEM(#30,(#27),$);',
  "#34=IFCWALLTYPE('0000000000000000000034',$,'WallType',$,$,$,$,$,$,.STANDARD.);",
  "#35=IFCRELDEFINESBYTYPE('0000000000000000000035',$,$,$,(#31),#34);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

async function parseSample(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(SAMPLE_IFC);
  return new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
}

describe('extractOverlaySubgraph', () => {
  it('extracts only header + IFCPROJECT + requested overlay closures, excluding unrelated walls', async () => {
    assert.ok(overlayParse.extractOverlaySubgraph, 'extractOverlaySubgraph must be exported');
    const store = await parseSample();
    const sub = overlayParse.extractOverlaySubgraph(store, store.source, {
      rootTypes: ['IFCGRID', 'IFCGRIDAXIS'],
      minBytes: 0,
    });
    assert.ok(sub !== null);
    const text = new TextDecoder().decode(sub);
    assert.ok(text.includes('ISO-10303-21;'));
    assert.ok(text.includes('DATA;'));
    assert.ok(text.includes('#1=IFCPROJECT'));
    assert.ok(text.includes('#3=IFCSIUNIT'));
    assert.ok(text.includes('#14=IFCGRID'));
    assert.ok(text.includes('#13=IFCGRIDAXIS'));
    assert.ok(text.includes('#12=IFCPOLYLINE'));
    assert.ok(text.includes('#10=IFCCARTESIANPOINT'));
    assert.ok(!text.includes('#31=IFCWALL'));
    assert.ok(!text.includes('#30=IFCCARTESIANPOINT'));
    assert.ok(!text.includes('#24=IFCANNOTATION'));
  });

  it('includes styled items and type relations targeting annotations without pulling unrelated records or materializing LazyByTypeMap buckets', async () => {
    assert.ok(overlayParse.extractOverlaySubgraph, 'extractOverlaySubgraph must be exported');
    const baseStore = await parseSample();
    const types: string[] = [];
    const ids: number[] = [];
    const typeIdx: number[] = [];
    for (const [t, list] of baseStore.entityIndex.byType) {
      const idx = types.length;
      types.push(t);
      for (const id of list) { ids.push(id); typeIdx.push(idx); }
    }
    const lazy = new LazyByTypeMap({
      expressIds: Uint32Array.from(ids),
      typeIndices: Uint16Array.from(typeIdx),
      typeStrings: types,
    });
    let materialized = 0;
    const origGet = lazy.get.bind(lazy);
    lazy.get = (k: string) => {
      materialized++;
      return origGet(k);
    };
    const store: IfcDataStore = {
      ...baseStore,
      entityIndex: { ...baseStore.entityIndex, byType: lazy },
    };
    const sub = overlayParse.extractOverlaySubgraph(store, store.source, {
      rootTypes: ['IFCANNOTATION'],
      includeAnnotationRelations: true,
      minBytes: 0,
    });
    assert.ok(sub !== null);
    assert.equal(materialized, 0);
    const text = new TextDecoder().decode(sub);
    assert.ok(text.includes('#24=IFCANNOTATION'));
    assert.ok(text.includes('#28=IFCSTYLEDITEM'));
    assert.ok(text.includes('#25=IFCCOLOURRGB'));
    assert.ok(text.includes('#33=IFCRELDEFINESBYTYPE'));
    assert.ok(text.includes('#29=IFCTYPEPRODUCT'));
    assert.ok(!text.includes('#32=IFCSTYLEDITEM'));
    assert.ok(!text.includes('#35=IFCRELDEFINESBYTYPE'));
    assert.ok(!text.includes('#34=IFCWALLTYPE'));
    assert.ok(!text.includes('#31=IFCWALL'));
  });

  it('falls back to whole source when frame is implicit or file is below minBytes', async () => {
    assert.ok(overlayParse.extractOverlaySubgraph, 'extractOverlaySubgraph must be exported');
    assert.ok(overlayParse.getOverlaySourceForWorker, 'getOverlaySourceForWorker must be exported');
    const store = await parseSample();
    assert.equal(
      overlayParse.extractOverlaySubgraph(store, store.source, { rootTypes: ['IFCGRID'] }),
      null,
    );
    const full = overlayParse.getOverlaySourceForWorker(store, store.source, false, {
      rootTypes: ['IFCGRID'],
      minBytes: 0,
    });
    assert.equal(full.kind, 'contiguous');
    assert.equal(full.bytes.byteLength, store.source.byteLength);

    const sub = overlayParse.getOverlaySourceForWorker(store, store.source, true, {
      rootTypes: ['IFCGRID'],
      minBytes: 0,
    });
    assert.equal(sub.kind, 'contiguous');
    assert.ok(sub.bytes.byteLength < store.source.byteLength);
    assert.equal(sub.contentKey, null);
  });
});
