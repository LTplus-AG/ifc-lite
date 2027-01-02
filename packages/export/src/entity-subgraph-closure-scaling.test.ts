/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Incremental closure scaling for `serializeEntitySubgraph`: inverse context
 * expansions (presentation maps, material definition representations, and
 * owning grids) extend the already-closed `walked` set in place instead of
 * starting a fresh `collectReferencedEntityIds` walk per root that re-scans
 * already-visited geometry and shared resources.
 */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { serializeEntitySubgraph } from './entity-subgraph.js';
import { collectRefsInByteRange } from './reference-collector.js';

const guid = (n: number): string => `'${String(n).padStart(22, '0')}'`;

function stepFile(lines: string[]): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
    "FILE_NAME('m.ifc','2026-09-27T00:00:00',(''),(''),'t','t','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    '#1=IFCPROJECT(' + guid(1) + ",$,'P',$,$,$,$,(#20),#10);",
    '#10=IFCUNITASSIGNMENT((#11));',
    '#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);",
    '#21=IFCAXIS2PLACEMENT3D(#22,$,$);',
    '#22=IFCCARTESIANPOINT((0.,0.,0.));',
    "#23=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#20,$,.MODEL_VIEW.,$);",
    '#30=IFCSITE(' + guid(30) + ",$,'S',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);",
    '#31=IFCLOCALPLACEMENT($,#21);',
    '#32=IFCRELAGGREGATES(' + guid(32) + ',$,$,$,#1,(#30));',
    '#40=IFCBUILDINGSTOREY(' + guid(40) + ",$,'L0',$,$,#41,$,$,.ELEMENT.,0.);",
    '#41=IFCLOCALPLACEMENT(#31,#21);',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

async function parse(text: string | Uint8Array): Promise<IfcDataStore> {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new IfcParser().parseColumnar(buffer);
}

function danglingRefs(store: IfcDataStore): string[] {
  const defined = new Set<number>(store.entityIndex.byId.keys());
  const dangling: string[] = [];
  for (const [id, ref] of store.entityIndex.byId) {
    for (const target of collectRefsInByteRange(store.source, ref.byteOffset, ref.byteLength)) {
      if (!defined.has(target)) dangling.push(`#${id} -> #${target}`);
    }
  }
  return dangling;
}

function readsFor(spy: ReturnType<typeof vi.spyOn>, targetId: number): number {
  let count = 0;
  for (const [id] of spy.mock.calls) {
    if (id === targetId) count++;
  }
  return count;
}

describe('serializeEntitySubgraph incremental closure scaling', () => {
  it('does not re-walk already-visited geometry or shared colour lists across presentation maps', async () => {
    const run = async (mapCount: number) => {
      const maps = Array.from(
        { length: mapCount },
        (_, i) => `#${300 + i}=IFCINDEXEDCOLOURMAP(#200,$,#202,(1,2));`,
      );
      const store = await parse(stepFile([
        `#42=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(42)},$,$,$,(#100),#40);`,
        `#100=IFCWALL(${guid(100)},$,'Wall',$,$,#101,#104,$,$);`,
        '#101=IFCLOCALPLACEMENT(#41,#21);',
        '#104=IFCPRODUCTDEFINITIONSHAPE($,$,(#105));',
        "#105=IFCSHAPEREPRESENTATION(#23,'Body','Tessellation',(#200));",
        '#200=IFCTRIANGULATEDFACESET(#201,$,.F.,((1,2,3),(1,3,4)),$);',
        '#201=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.)));',
        '#202=IFCCOLOURRGBLIST(((1.,0.,0.),(0.,1.,0.)));',
        ...maps,
      ]));

      const getSpy = vi.spyOn(store.entityIndex.byId, 'get');
      const sub = serializeEntitySubgraph(store, null, { targets: new Set([100]) });
      const reparsed = await parse(sub.bytes);

      expect(sub.unreadable).toEqual([]);
      expect(danglingRefs(reparsed)).toEqual([]);
      expect(sub.ids.has(201)).toBe(true);
      expect(sub.ids.has(202)).toBe(true);
      for (let i = 0; i < mapCount; i++) {
        expect(sub.ids.has(300 + i)).toBe(true);
      }

      const text = new TextDecoder().decode(sub.bytes);
      const emittedOrder = [...text.matchAll(/^#(\d+)=IFCINDEXEDCOLOURMAP\(/gm)].map((m) => Number(m[1]));
      expect(emittedOrder).toEqual(Array.from({ length: mapCount }, (_, i) => 300 + i));

      return {
        pointListReads: readsFor(getSpy, 201),
        colourListReads: readsFor(getSpy, 202),
      };
    };

    const few = await run(2);
    const many = await run(40);
    expect(many.pointListReads).toBe(few.pointListReads);
    expect(many.colourListReads).toBe(few.colourListReads);
  });

  it('does not re-walk already-visited context or shared surface styles across material definition representations', async () => {
    const run = async (materialCount: number) => {
      const layers: number[] = [];
      const extra: string[] = [
        '#750=IFCSTYLEDITEM($,(#751),$);',
        "#751=IFCSURFACESTYLE('s',.BOTH.,(#752));",
        '#752=IFCSURFACESTYLESHADING(#753,$);',
        '#753=IFCCOLOURRGB($,0.7,0.3,0.2);',
      ];
      for (let i = 0; i < materialCount; i++) {
        const matId = 500 + 2 * i;
        const layerId = 501 + 2 * i;
        const repId = 600 + 2 * i;
        const mdrId = 601 + 2 * i;
        layers.push(layerId);
        extra.push(
          `#${matId}=IFCMATERIAL('Mat ${i}',$,$);`,
          `#${layerId}=IFCMATERIALLAYER(#${matId},0.05,$,$,$,$,$);`,
          `#${repId}=IFCSTYLEDREPRESENTATION(#20,'Style','Material',(#750));`,
          `#${mdrId}=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#${repId}),#${matId});`,
        );
      }
      const layerRefs = layers.map((id) => `#${id}`).join(',');
      const store = await parse(stepFile([
        `#42=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(42)},$,$,$,(#100),#40);`,
        `#100=IFCWALL(${guid(100)},$,'Wall',$,$,#101,$,$,$);`,
        '#101=IFCLOCALPLACEMENT(#41,#21);',
        `#132=IFCMATERIALLAYERSET((${layerRefs}),'LS',$);`,
        '#133=IFCMATERIALLAYERSETUSAGE(#132,.AXIS2.,.POSITIVE.,0.,$);',
        `#134=IFCRELASSOCIATESMATERIAL(${guid(134)},$,$,$,(#100),#133);`,
        ...extra,
      ]));

      const getSpy = vi.spyOn(store.entityIndex.byId, 'get');
      const sub = serializeEntitySubgraph(store, null, { targets: new Set([100]) });
      const reparsed = await parse(sub.bytes);

      expect(sub.unreadable).toEqual([]);
      expect(danglingRefs(reparsed)).toEqual([]);
      expect(sub.ids.has(753)).toBe(true);
      for (let i = 0; i < materialCount; i++) {
        expect(sub.ids.has(601 + 2 * i)).toBe(true);
      }

      return {
        originPointReads: readsFor(getSpy, 22),
        colourReads: readsFor(getSpy, 753),
      };
    };

    const few = await run(2);
    const many = await run(30);
    expect(many.originPointReads).toBe(few.originPointReads);
    expect(many.colourReads).toBe(few.colourReads);
  });

  it('does not re-walk shared placement ancestors when expanding multiple owning grids', async () => {
    const run = async (gridCount: number) => {
      const targets = new Set<number>();
      const wallRefs: string[] = [];
      const extra: string[] = [];
      for (let i = 0; i < gridCount; i++) {
        const b = 1000 + i * 20;
        targets.add(b);
        wallRefs.push(`#${b}`);
        extra.push(
          `#${b + 8}=IFCCARTESIANPOINT((0.,0.));`,
          `#${b + 9}=IFCCARTESIANPOINT((10.,0.));`,
          `#${b + 10}=IFCCARTESIANPOINT((0.,10.));`,
          `#${b + 11}=IFCPOLYLINE((#${b + 8},#${b + 9}));`,
          `#${b + 12}=IFCPOLYLINE((#${b + 8},#${b + 10}));`,
          `#${b + 5}=IFCGRIDAXIS('U${i}',#${b + 11},.T.);`,
          `#${b + 6}=IFCGRIDAXIS('V${i}',#${b + 12},.T.);`,
          `#${b + 7}=IFCGRID(${guid(b + 7)},$,'G${i}',$,$,#31,$,(#${b + 5}),(#${b + 6}),$,.NOTDEFINED.);`,
          `#${b + 2}=IFCVIRTUALGRIDINTERSECTION((#${b + 5},#${b + 6}),(0.,0.,0.));`,
          `#${b + 1}=IFCGRIDPLACEMENT(#${b + 2},$);`,
          `#${b}=IFCWALL(${guid(b)},$,'W${i}',$,$,#${b + 1},$,$,$);`,
        );
      }
      const store = await parse(stepFile([
        `#42=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(42)},$,$,$,(${wallRefs.join(',')}),#40);`,
        ...extra,
      ]));

      const getSpy = vi.spyOn(store.entityIndex.byId, 'get');
      const sub = serializeEntitySubgraph(store, null, { targets });
      const reparsed = await parse(sub.bytes);

      expect(sub.unreadable).toEqual([]);
      expect(danglingRefs(reparsed)).toEqual([]);
      for (let i = 0; i < gridCount; i++) {
        expect(sub.ids.has(1000 + i * 20 + 7)).toBe(true);
      }

      return {
        originPointReads: readsFor(getSpy, 22),
      };
    };

    const few = await run(2);
    const many = await run(20);
    expect(many.originPointReads).toBe(few.originPointReads);
  });
});
