/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { IfcParser, LazyByTypeMap, type IfcDataStore } from '@ifc-lite/parser';
import * as overlayParse from './index.js';

async function loadExtractor() {
  assert.ok(existsSync(new URL('./extract-overlay-subgraph.ts', import.meta.url)), 'extract-overlay-subgraph.ts must exist');
  const mod = await import('./extract-overlay-subgraph.js');
  assert.ok(mod.extractOverlaySubgraph, 'extractOverlaySubgraph must be exported');
  return mod.extractOverlaySubgraph;
}

const SAMPLE_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('Plan \\S\\' 1.ifc','2026-01-01T00:00:00',('a'),('b'),'c','d','e');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'Proj \\S\\' 4',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#10=IFCCARTESIANPOINT((0.,0.,0.));',
  '#11=IFCCARTESIANPOINT((10.,0.,0.));',
  "#12 /* a=b'c */ = IFCPOLYLINE((#10,#11));",
  "#13=IFCGRIDAXIS('A',#12,.T.);",
  "#14=IFCGRID('0000000000000000000014',$,'Grid',$,$,$,$,(#13),(),$);",
  '#20=IFCCARTESIANPOINT((1.,2.,3.));',
  "#21=IFCTEXTLITERAL('Note \\S\\' text',#20,.LEFT.);",
  "#22=IFCSHAPEREPRESENTATION($,'Annotation','Annotation2D',(#21));",
  '#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));',
  "#24=IFCANNOTATION('0000000000000000000024',$,'\\S\\' Note',$,$,$,#23);",
  '#25=IFCCOLOURRGB($,1.,0.,0.);',
  '#26=IFCTEXTSTYLEFORDEFINEDFONT(#25,$);',
  "#27=IFCTEXTSTYLE('Red',#26,$,$);",
  '#28 /* (style) */ = IFCSTYLEDITEM(#21,(#27),$);',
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

async function parseSample(ifc = SAMPLE_IFC): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(ifc);
  return new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
}

/** The store's type index as the lazy map an out-of-core load builds. */
function lazyByTypeOf(store: IfcDataStore): LazyByTypeMap {
  const types: string[] = [];
  const ids: number[] = [];
  const typeIdx: number[] = [];
  for (const [t, list] of store.entityIndex.byType) {
    const idx = types.length;
    types.push(t);
    for (const id of list) { ids.push(id); typeIdx.push(idx); }
  }
  return new LazyByTypeMap({ expressIds: Uint32Array.from(ids), typeIndices: Uint16Array.from(typeIdx), typeStrings: types });
}

describe('extractOverlaySubgraph', () => {
  it('handles \\S\\\' PAGE escapes, comments before =, and excludes unrelated walls', async () => {
    const extractOverlaySubgraph = await loadExtractor();
    const store = await parseSample();
    const sub = extractOverlaySubgraph(store, store.source, {
      rootTypes: ['IFCGRID', 'IFCGRIDAXIS'],
      minBytes: 0,
    });
    assert.ok(sub !== null);
    const text = new TextDecoder().decode(sub);
    assert.ok(text.includes('ISO-10303-21;'));
    assert.ok(text.includes('FILE_SCHEMA'));
    assert.ok(text.includes('DATA;'));
    assert.ok(text.includes('#1=IFCPROJECT'));
    assert.ok(text.includes('#2=IFCUNITASSIGNMENT'));
    assert.ok(text.includes('#3=IFCSIUNIT'));
    assert.ok(text.includes('#14=IFCGRID'));
    assert.ok(text.includes('#13=IFCGRIDAXIS'));
    assert.ok(text.includes('#12 /* a=b\'c */ = IFCPOLYLINE'));
    assert.ok(text.includes('#10=IFCCARTESIANPOINT'));
    assert.ok(!text.includes('#31=IFCWALL'));
    assert.ok(!text.includes('#30=IFCCARTESIANPOINT'));
    assert.ok(!text.includes('#24=IFCANNOTATION'));
  });

  it('includes styled text/fill items and type relations over LazyByTypeMap without materializing buckets, and skips IFCSTYLEDITEM scan on polyline-only annotations', async () => {
    const extractOverlaySubgraph = await loadExtractor();
    const baseStore = await parseSample();
    const lazy = lazyByTypeOf(baseStore);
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
    const sub = extractOverlaySubgraph(store, store.source, {
      rootTypes: ['IFCANNOTATION'],
      includeAnnotationRelations: true,
      minBytes: 0,
    });
    assert.ok(sub !== null);
    assert.equal(materialized, 0);
    const text = new TextDecoder().decode(sub);
    assert.ok(text.includes('#24=IFCANNOTATION'));
    assert.ok(text.includes('#28 /* (style) */ = IFCSTYLEDITEM'));
    assert.ok(text.includes('#25=IFCCOLOURRGB'));
    assert.ok(text.includes('#33=IFCRELDEFINESBYTYPE'));
    assert.ok(text.includes('#29=IFCTYPEPRODUCT'));
    assert.ok(!text.includes('#32=IFCSTYLEDITEM'));
    assert.ok(!text.includes('#35=IFCRELDEFINESBYTYPE'));
    assert.ok(!text.includes('#34=IFCWALLTYPE'));
    assert.ok(!text.includes('#31=IFCWALL'));

    // Polyline-only annotation skips scanning IFCSTYLEDITEM completely
    const polyOnlyIfc = SAMPLE_IFC.replace("#21=IFCTEXTLITERAL('Note \\S\\' text',#20,.LEFT.);", '#21=IFCPOLYLINE((#20));');
    const polyStore = await parseSample(polyOnlyIfc);
    let styledTouched = 0;
    const wrappedByType = new Map(polyStore.entityIndex.byType);
    const origPolyGet = wrappedByType.get.bind(wrappedByType);
    wrappedByType.get = (k: string) => {
      if (k.toUpperCase() === 'IFCSTYLEDITEM') styledTouched++;
      return origPolyGet(k);
    };
    const polySub = extractOverlaySubgraph(
      { ...polyStore, entityIndex: { ...polyStore.entityIndex, byType: wrappedByType } },
      polyStore.source,
      { rootTypes: ['IFCANNOTATION'], includeAnnotationRelations: true, minBytes: 0 },
    );
    assert.ok(polySub !== null);
    assert.equal(styledTouched, 0, 'polyline-only annotation should not scan IFCSTYLEDITEM');
  });

  it('handles mixed-case plain Map keys, deferredEntityIndex spans, and fails closed on empty/corrupt indexes or mismatched sources', async () => {
    const extractOverlaySubgraph = await loadExtractor();
    assert.ok(overlayParse.getOverlaySourceForWorker, 'getOverlaySourceForWorker must be exported');
    const store = await parseSample();

    // Mixed-case plain byType Map still resolves roots instead of returning header-only
    const mixedByType = new Map<string, number[]>();
    for (const [k, v] of store.entityIndex.byType) {
      mixedByType.set(k === 'IFCGRID' ? 'IfcGrid' : k === 'IFCPROJECT' ? 'IfcProject' : k, v);
    }
    const mixedSub = extractOverlaySubgraph(
      { ...store, entityIndex: { ...store.entityIndex, byType: mixedByType } },
      store.source,
      { rootTypes: ['IFCGRID'], minBytes: 0 },
    );
    assert.ok(mixedSub !== null);
    assert.ok(new TextDecoder().decode(mixedSub).includes('#14=IFCGRID'));

    // deferredEntityIndex resolves referenced atoms absent from primary byId
    const primaryById = new Map(store.entityIndex.byId);
    const point10 = primaryById.get(10)!;
    primaryById.delete(10);
    const deferredById = new Map([[10, point10]]);
    const defSub = extractOverlaySubgraph(
      { ...store, entityIndex: { ...store.entityIndex, byId: primaryById }, deferredEntityIndex: deferredById },
      store.source,
      { rootTypes: ['IFCGRID'], minBytes: 0 },
    );
    assert.ok(defSub !== null);
    assert.ok(new TextDecoder().decode(defSub).includes('#10=IFCCARTESIANPOINT'));

    // Missing referenced span absent from both byId and deferredEntityIndex fails closed (returns null)
    assert.equal(
      extractOverlaySubgraph(
        { ...store, entityIndex: { ...store.entityIndex, byId: primaryById } },
        store.source,
        { rootTypes: ['IFCGRID'], minBytes: 0 },
      ),
      null,
    );

    // Empty entityIndex returns null (falls back to whole source)
    assert.equal(
      extractOverlaySubgraph(
        { ...store, entityIndex: { byId: new Map(), byType: new Map() } },
        store.source,
        { rootTypes: ['IFCGRID'], minBytes: 0 },
      ),
      null,
    );

    // Out-of-bounds / NaN span fails closed (returns null)
    const badById = new Map(store.entityIndex.byId);
    badById.set(14, { expressId: 14, type: 'IFCGRID', byteOffset: Number.NaN, byteLength: 10, lineNumber: 1 });
    assert.equal(
      extractOverlaySubgraph(
        { ...store, entityIndex: { ...store.entityIndex, byId: badById } },
        store.source,
        { rootTypes: ['IFCGRID'], minBytes: 0 },
      ),
      null,
    );

    // Mismatched source, NaN minBytes, below minBytes, or implicit frame falls back cleanly to whole source
    assert.equal(extractOverlaySubgraph(store, store.source, { rootTypes: ['IFCGRID'] }), null);
    assert.equal(extractOverlaySubgraph(store, store.source, { rootTypes: ['IFCGRID'], minBytes: Number.NaN }), null);
    assert.equal(
      extractOverlaySubgraph(store, { ...store.source, slice: store.source.slice.bind(store.source) }, { rootTypes: ['IFCGRID'], minBytes: 0 }),
      null,
    );
    // Fast paths return synchronously (no microtask suspension before worker postMessage)
    const full = overlayParse.getOverlaySourceForWorker(store, store.source, false, { rootTypes: ['IFCGRID'], minBytes: 0 });
    assert.equal(full instanceof Promise, false);
    assert.equal((full as { kind: string }).kind, 'contiguous');
    assert.equal((full as { bytes: Uint8Array }).bytes.byteLength, store.source.byteLength);

    const nanFallback = overlayParse.getOverlaySourceForWorker(store, store.source, true, { rootTypes: ['IFCGRID'], minBytes: Number.NaN });
    assert.equal(nanFallback instanceof Promise, false);
    assert.equal((nanFallback as { bytes: Uint8Array }).bytes.byteLength, store.source.byteLength);

    // An eagerly indexed store (every load but out-of-core) keeps the whole source, as before the subgraph existed.
    const eager = overlayParse.getOverlaySourceForWorker(store, store.source, true, { rootTypes: ['IFCGRID'], minBytes: 0 });
    assert.equal(eager instanceof Promise, false);
    assert.equal((eager as { bytes: Uint8Array }).bytes.byteLength, store.source.byteLength);

    const lazyStore: IfcDataStore = { ...store, entityIndex: { ...store.entityIndex, byType: lazyByTypeOf(store) } };
    const sub = await overlayParse.getOverlaySourceForWorker(lazyStore, lazyStore.source, true, { rootTypes: ['IFCGRID'], minBytes: 0 });
    assert.equal(sub.kind, 'contiguous');
    assert.ok(sub.bytes.byteLength < store.source.byteLength);
    assert.equal(sub.contentKey, null);
  });

  it('#14634 reads the whole source of a file whose projects can have different units', async () => {
    const extractOverlaySubgraph = await loadExtractor();
    // The grid's owner is only known through relationships, which the extracted records do not include.
    const merged = SAMPLE_IFC.replace('#10=', [
      "#101=IFCPROJECT('0000000000000000000101',$,'Second',$,$,$,$,$,#102);",
      '#102=IFCUNITASSIGNMENT((#103));',
      '#103=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#10=',
    ].join('\n'));
    assert.notEqual(merged, SAMPLE_IFC);
    const store = await parseSample(merged);
    const options = { rootTypes: ['IFCGRID', 'IFCGRIDAXIS'], minBytes: 0 };
    assert.equal(extractOverlaySubgraph(store, store.source, options), null);
    const lazyStore: IfcDataStore = { ...store, entityIndex: { ...store.entityIndex, byType: lazyByTypeOf(store) } };
    assert.equal(extractOverlaySubgraph(lazyStore, lazyStore.source, options), null);
    const sent = await overlayParse.getOverlaySourceForWorker(lazyStore, lazyStore.source, true, options);
    assert.ok(sent.kind === 'contiguous');
    assert.equal(sent.bytes.byteLength, store.source.byteLength);
  });
});
