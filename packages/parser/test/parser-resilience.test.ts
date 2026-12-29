/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { deflateSync } from 'fflate';
import { StepTokenizer } from '../src/tokenizer.js';
import { WORKER_CODE } from '../src/scan-worker-source.js';
import { IfcParser } from '../src/ifc-parser.js';
import { extractGeoreferencingOnDemand } from '../src/on-demand-georeferencing.js';
import {
  getClassificationPath,
  getClassificationSystemName,
  groupElementsByClassification,
  type ClassificationReference,
  type ClassificationsData,
} from '../src/classification-extractor.js';
import {
  spatialHierarchyFromColumns,
  spatialHierarchyToColumns,
} from '../src/spatial-hierarchy-transport.js';
import {
  CompactEntityIndexBuilder,
  buildCompactEntityIndex,
} from '../src/compact-entity-index.js';
import { buildEntityColumnsFromIndex } from '../src/entity-refs-from-index.js';
import { selectEntityColumns } from '../src/select-entity-columns.js';
import { extractPropertiesOnDemand } from '../src/columnar-parser.js';
import { extractProjectUnits } from '../src/project-units.js';
import { extractStructuralOnDemand } from '../src/structural-extractor.js';
import { structuralGlyphs } from '../src/structural-glyphs.js';
import { BlockStore } from '../src/block-store.js';

function ifcBytes(body: string, schema = 'IFC4'): Uint8Array {
  const step = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('resilience.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
  return new TextEncoder().encode(step);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

/** Bounded Map that fails fast if an unguarded cycle loops instead of terminating. */
class BoundedRefMap extends Map<number, ClassificationReference> {
  private reads = 0;
  override get(key: number): ClassificationReference | undefined {
    if (++this.reads > 100) throw new Error('Cyclic classification lookup did not terminate');
    return super.get(key);
  }
}

describe('parser malformed-input resilience', () => {
  it('scans 160k-byte entity type names without stack overflow in tokenizer and worker', () => {
    const longType = 'A'.repeat(160_000);
    const bytes = new TextEncoder().encode(`#1=${longType}();\n`);

    const refs = [...new StepTokenizer(bytes).scanEntitiesFast()];
    expect(refs).toHaveLength(1);
    expect(refs[0].expressId).toBe(1);
    expect(refs[0].type).toBe(longType);

    let posted: { count: number; types: string[] } | undefined;
    const mockSelf: {
      onmessage?: (e: { data: ArrayBuffer }) => void;
      postMessage: (msg: { count: number; types: string[] }) => void;
    } = {
      postMessage(msg) { posted = msg; },
    };
    const runWorker = new Function('self', WORKER_CODE) as (self: typeof mockSelf) => void;
    runWorker(mockSelf);
    mockSelf.onmessage!({ data: toArrayBuffer(bytes) });
    expect(posted?.count).toBe(1);
    expect(posted?.types[0]).toBe(longType);
  });

  it('bounds recursive entity expansion in extractGeoreferencingOnDemand', async () => {
    const refs = Array.from({ length: 60 }, () => '#11').join(',');
    const bytes = ifcBytes([
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#11);",
      `#11=IFCUNITASSIGNMENT((${refs}));`,
      "#20=IFCGEOGRAPHICCRS('EPSG:4326',$,'WGS84',$,$,$);",
      '#21=IFCRIGIDOPERATION(#1,#20,IFCPLANEANGLEMEASURE(1.0),IFCPLANEANGLEMEASURE(2.0),0.0);',
    ].join('\n'));
    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), { disableWorkerScan: true });
    const t0 = performance.now();
    const georef = extractGeoreferencingOnDemand(store);
    const elapsed = performance.now() - t0;
    expect(georef?.hasGeoreference).toBe(true);
    expect(elapsed).toBeLessThan(1000);
  });

  it('handles cyclic classification chains and huge related-object lists safely', () => {
    const cyclicData: ClassificationsData = {
      classifications: new Map(),
      classificationReferences: new BoundedRefMap([
        [10, { id: 10, identification: 'A', name: 'A', referencedSource: 11 }],
        [11, { id: 11, identification: 'B', name: 'B', referencedSource: 10 }],
      ]),
      associations: [],
    };
    expect(getClassificationPath(10, cyclicData)).toEqual(['B', 'A']);
    expect(getClassificationSystemName(10, cyclicData)).toBeUndefined();

    const selfCycle: ClassificationsData = {
      classifications: new Map(),
      classificationReferences: new BoundedRefMap([
        [20, { id: 20, identification: 'S', name: 'S', referencedSource: 20 }],
      ]),
      associations: [],
    };
    expect(getClassificationPath(20, selfCycle)).toEqual(['S']);
    expect(getClassificationSystemName(20, selfCycle)).toBeUndefined();

    const manyIds = Array.from({ length: 150_000 }, (_, i) => i + 1);
    const grouped = groupElementsByClassification({
      classifications: new Map(),
      classificationReferences: new Map([[1, { id: 1, identification: 'Pr_10' }]]),
      associations: [{ relationshipId: 2, classificationId: 1, relatedObjects: manyIds }],
    });
    expect(grouped.get('Pr_10')).toHaveLength(150_000);
  });

  it('builds and round-trips 1,600-level nested spatial hierarchies iteratively', async () => {
    const depth = 1600;
    const lines = [
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#2=IFCSITE('0000000000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
      "#3=IFCBUILDING('0000000000000000000003',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,0.0);",
      "#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));",
      "#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));",
      "#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));",
    ];
    let relId = 20000;
    for (let i = 0; i < depth; i++) {
      const spaceId = 10 + i;
      const parentId = i === 0 ? 4 : spaceId - 1;
      lines.push(`#${spaceId}=IFCSPACE('S${i}',$,'Space${i}',$,$,$,$,$,.ELEMENT.,.INTERNAL.,$);`);
      lines.push(`#${relId++}=IFCRELAGGREGATES('R${i}',$,$,$,#${parentId},(#${spaceId}));`);
    }
    const deepestSpaceId = 10 + depth - 1;
    lines.push("#9000=IFCWALL('W1',$,'Wall1',$,$,$,$,$);");
    lines.push(`#${relId++}=IFCRELCONTAINEDINSPATIALSTRUCTURE('C1',$,$,$,(#9000),#${deepestSpaceId});`);

    const store = await new IfcParser().parseColumnar(toArrayBuffer(ifcBytes(lines.join('\n'))), {
      disableWorkerScan: true,
    });
    expect(store.spatialHierarchy).toBeDefined();
    const h = store.spatialHierarchy!;
    expect(h.elementToStorey.get(9000)).toBe(4);
    expect(h.elementToContainer?.get(9000)).toBe(deepestSpaceId);

    const roundTripped = spatialHierarchyFromColumns(spatialHierarchyToColumns(h));
    let cur = roundTripped.project;
    let hops = 0;
    while (cur.children.length > 0) { cur = cur.children[0]; hops++; }
    expect(hops).toBe(3 + depth);
    expect(cur.expressId).toBe(deepestSpaceId);
    expect(roundTripped.elementToStorey.get(9000)).toBe(4);
  });

  it('widens CompactEntityIndex typeIndices past 65,535 distinct types without truncation', async () => {
    const count = 65_540;
    const builder = new CompactEntityIndexBuilder(count);
    for (let i = 1; i <= count; i++) {
      const type = i === count ? 'IFCWALL' : `CUSTOMTYPE_${i}`;
      builder.add(i, type, i * 10, 10);
    }
    const built = builder.build();
    expect(built.get(count)?.type).toBe('IFCWALL');
    expect(built.getColumns().typeIndices).toBeInstanceOf(Uint32Array);

    const packed = buildCompactEntityIndex(
      Array.from({ length: count }, (_, idx) => ({
        expressId: idx + 1,
        type: idx + 1 === count ? 'IFCWALL' : `PACKTYPE_${idx + 1}`,
        byteOffset: idx * 10,
        byteLength: 10,
        lineNumber: 0,
      })),
    );
    expect(packed.get(count)?.type).toBe('IFCWALL');

    // Verify pre-scanned columns + parseColumnar + selectEntityColumns preserve >65535 types.
    const lines: string[] = [];
    for (let i = 1; i <= 65_537; i++) lines.push(`#${i}=T${i}();`);
    lines.push("#65538=IFCWALL('0000000000000000000001',$,'W',$,$,$,$,$);");
    lines.push("#65539=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);");
    lines.push("#65540=IFCPROPERTYSET('0000000000000000000002',$,'Pset_WallCommon',$,(#65539));");
    lines.push("#65541=IFCRELDEFINESBYPROPERTIES('0000000000000000000003',$,$,$,(#65538),#65540);");
    const bytes = ifcBytes(lines.join('\n'));
    const refs = [...new StepTokenizer(bytes).scanEntitiesFast()];
    const ids = Uint32Array.from(refs, (r) => r.expressId);
    const starts = Uint32Array.from(refs, (r) => r.offset);
    const lengths = Uint32Array.from(refs, (r) => r.length);
    const cols = buildEntityColumnsFromIndex(bytes, ids, starts, lengths);
    expect(cols.typeIndices).toBeInstanceOf(Uint32Array);

    const selected = await selectEntityColumns(cols, cols.expressIds.length);
    expect(selected.get(65538)?.type).toBe('IFCWALL');
    expect(selected.get(65540)?.type).toBe('IFCPROPERTYSET');

    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), {
      disableWorkerScan: true,
      preScannedEntityIndex: { ids, starts, lengths },
    });
    expect(store.entityIndex.byId.get(65538)?.type).toBe('IFCWALL');
    expect(store.entityIndex.byId.get(65540)?.type).toBe('IFCPROPERTYSET');
    const psets = extractPropertiesOnDemand(store, 65538);
    expect(psets).toHaveLength(1);
    expect(psets[0].properties[0]).toMatchObject({ name: 'FireRating', value: 'REI60' });
  });

  it('marks overflowing, underflowing, and NaN IFCDERIVEDUNIT scales as unresolved', async () => {
    const bytes = ifcBytes([
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#9);",
      '#9=IFCUNITASSIGNMENT((#10,#12,#13,#14));',
      '#10=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#11=IFCDERIVEDUNITELEMENT(#10,-1000);',
      '#15=IFCDERIVEDUNITELEMENT(#10,1000);',
      '#12=IFCDERIVEDUNIT((#11),.LINEARVELOCITYUNIT.,$);',
      '#13=IFCDERIVEDUNIT((#15),.ACCELERATIONUNIT.,$);',
      '#14=IFCDERIVEDUNIT((#11,#15),.MASSDENSITYUNIT.,$);',
      "#20=IFCWALL('0000000000000000000002',$,'W',$,$,$,$,$);",
      "#21=IFCPROPERTYSINGLEVALUE('Speed',$,IFCLINEARVELOCITYMEASURE(5.0),$);",
      "#22=IFCPROPERTYSINGLEVALUE('Accel',$,IFCACCELERATIONMEASURE(5.0),$);",
      "#23=IFCPROPERTYSINGLEVALUE('Density',$,IFCMASSDENSITYMEASURE(5.0),$);",
      "#24=IFCPROPERTYSET('0000000000000000000003',$,'Pset_Test',$,(#21,#22,#23));",
      "#25=IFCRELDEFINESBYPROPERTIES('0000000000000000000004',$,$,$,(#20),#24);",
    ].join('\n'));
    const store = await new IfcParser().parseColumnar(toArrayBuffer(bytes), { disableWorkerScan: true });
    const units = extractProjectUnits(store.source, store.entityIndex);
    expect(units.unitForMeasure('IFCLINEARVELOCITYMEASURE')).toBeNull();
    expect(units.unitForMeasure('IFCACCELERATIONMEASURE')).toBeNull();
    expect(units.unitForMeasure('IFCMASSDENSITYMEASURE')).toBeNull();

    const psets = extractPropertiesOnDemand(store, 20);
    for (const prop of psets[0]?.properties ?? []) {
      expect(prop.unitSiScale).toBeUndefined();
    }
  });

  it('computes structural glyphs on 150k-vertex faces without stack overflow or stall', async () => {
    // 150,000-vertex concave/L-shaped loop around a 10x10 square (repeated collinear points on perimeter).
    const nPts = 150_000;
    const lines = [
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      '#2=IFCCARTESIANPOINT((0.,0.,0.));',
      '#3=IFCAXIS2PLACEMENT3D(#2,$,$);',
      '#4=IFCLOCALPLACEMENT($,#3);',
      '#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-5,#3,$);',
      '#6=IFCCARTESIANPOINT((0.,0.,0.));',
      '#7=IFCCARTESIANPOINT((10.,0.,0.));',
      '#8=IFCCARTESIANPOINT((10.,2.,0.));',
      '#9=IFCCARTESIANPOINT((2.,2.,0.));',
      '#10=IFCCARTESIANPOINT((2.,10.,0.));',
      '#11=IFCCARTESIANPOINT((0.,10.,0.));',
    ];
    // Repeat vertices along the L-shape so centroid falls in the notch, forcing scanlinePoint + mostOpenPoint.
    const loopRefs: string[] = ['#6', '#7', '#8', '#9', '#10', '#11'];
    while (loopRefs.length < nPts) loopRefs.push('#11');
    const loop2Refs: string[] = ['#106', '#107', '#108'];
    while (loop2Refs.length < nPts) loop2Refs.push('#108');
    lines.push(
      '#106=IFCCARTESIANPOINT((20.,0.,0.));',
      '#107=IFCCARTESIANPOINT((30.,0.,0.));',
      '#108=IFCCARTESIANPOINT((20.,10.,0.));',
      `#20=IFCPOLYLOOP((${loopRefs.join(',')}));`,
      '#21=IFCFACEOUTERBOUND(#20,.T.);',
      `#22=IFCPOLYLOOP((${loop2Refs.join(',')}));`,
      '#23=IFCFACEOUTERBOUND(#22,.T.);',
      '#24=IFCFACE((#21,#23));',
      "#25=IFCTOPOLOGYREPRESENTATION(#5,'Reference','Face',(#24));",
      '#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));',
      "#27=IFCSTRUCTURALLOADPLANARFORCE('L',0.,0.,-10.);",
      "#28=IFCSTRUCTURALPLANARACTION('0000000000000000000002',$,'Load',$,$,#4,#26,#27,.GLOBAL_COORDS.,.F.,$,$);",
    );
    const store = await new IfcParser().parseColumnar(toArrayBuffer(ifcBytes(lines.join('\n'))), {
      disableWorkerScan: true,
    });
    const glyphs = structuralGlyphs(store, extractStructuralOnDemand(store));
    expect(glyphs.length).toBeGreaterThan(0);
    for (const g of glyphs) {
      expect(g.position.every(Number.isFinite)).toBe(true);
    }
  });

  it('rejects deflate bombs and overlong deflate blocks in BlockStore without huge allocation', () => {
    const bomb = deflateSync(new Uint8Array(8 * 1024 * 1024), { level: 9 });
    const bombStore = new BlockStore({
      blocks: bomb,
      index: new Uint32Array([0, bomb.byteLength]),
      storedMask: new Uint8Array([0]),
      blockSize: 64,
      totalLength: 64,
    });
    expect(() => bombStore.read(0, 64)).toThrow(/BlockStore corrupt deflate block 0: expected 64, got 65/);

    // Also reject a 65-byte overlong block even when reusing an evicted 64-byte pooled buffer.
    const good64 = deflateSync(new Uint8Array(64).fill(7));
    const over65 = deflateSync(new Uint8Array(65).fill(9));
    const blocks = new Uint8Array(good64.byteLength + over65.byteLength);
    blocks.set(good64, 0);
    blocks.set(over65, good64.byteLength);
    const pooledStore = new BlockStore({
      blocks,
      index: new Uint32Array([0, good64.byteLength, blocks.byteLength]),
      storedMask: new Uint8Array([0, 0]),
      blockSize: 64,
      totalLength: 128,
    }, 64);
    expect(pooledStore.read(0, 64)[0]).toBe(7);
    expect(() => pooledStore.read(64, 128)).toThrow(/BlockStore corrupt deflate block 1: expected 64, got 65/);
  });
});
