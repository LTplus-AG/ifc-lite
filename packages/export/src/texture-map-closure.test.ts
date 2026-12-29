/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/* This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it, expect } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { getEffectiveEntityIndex } from './effective-index.js';
import { presentationMapTarget } from './presentation-map-closure.js';
import { collectRefsInByteRange } from './reference-collector.js';
import { StepExporter } from './step-exporter.js';
import { collectStyleEntities } from './style-closure.js';

const source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Texture inverse closure'),'2;1');
FILE_NAME('model.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#13=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'shared.png');
#14=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#15=IFCINDEXEDTRIANGLETEXTUREMAP((#13),#11,#14,((1,2,3)));
#16=IFCINDEXEDTRIANGLETEXTUREMAP((#13),#12,#14,((1,2,3)));
ENDSEC;
END-ISO-10303-21;`;
async function fixture() {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  const collect = (excluded = new Set<number>()) => {
    const index = getEffectiveEntityIndex(store, view, true);
    const closure = new Set([10, 11, 13]);
    collectStyleEntities(closure, store.source, { byId: index, byType: index.byType }, excluded);
    return closure;
  };
  return { view, editor, collect };
}

describe('inverse texture-map closure #4243', () => {
  it('retains UV maps by visible MappedTo geometry without rescuing hidden maps sharing images', async () => {
    const { collect } = await fixture();
    const closure = collect();
    expect(closure.has(15)).toBe(true);
    expect(closure.has(14)).toBe(true);
    expect(closure.has(12)).toBe(false);
    expect(closure.has(16)).toBe(false);
    expect(collect(new Set([15])).has(15)).toBe(false);
  });
  it('uses effective source retargets, tombstones and overlay-created map targets', async () => {
    const { view, editor, collect } = await fixture();
    view.setPositionalAttribute(15, 1, '#12');
    expect(collect().has(15)).toBe(false);
    const map = editor.addEntity('IfcIndexedTriangleTextureMap', [['#13'], '#11', '#14', [[1, 2, 3]]]);
    expect(collect().has(map.expressId)).toBe(true);
    view.setPositionalAttribute(map.expressId, 1, '#12');
    expect(collect().has(map.expressId)).toBe(false);
    editor.removeEntity(map.expressId);
    expect(collect().has(map.expressId)).toBe(false);
  });
});

// IfcTextureMap.MappedTo accepts every IfcFace subtype, not only literal IfcFace.
it('rescues a face-surface texture map through its EXPRESS MappedTo slot (#4243)', async () => {
  const data = source.replace('ENDSEC;\nEND-ISO-10303-21;', `
#30=IFCCARTESIANPOINT((0.,0.,0.));
#31=IFCCARTESIANPOINT((1.,0.,0.));
#32=IFCCARTESIANPOINT((0.,1.,0.));
#33=IFCPOLYLOOP((#30,#31,#32));
#34=IFCFACEOUTERBOUND(#33,.T.);
#35=IFCAXIS2PLACEMENT3D(#30,$,$);
#36=IFCPLANE(#35);
#40=IFCFACESURFACE((#34),#36,.T.);
#41=IFCFACESURFACE((#34),#36,.T.);
#50=IFCTEXTUREVERTEX((0.,0.));
#51=IFCTEXTUREVERTEX((1.,0.));
#52=IFCTEXTUREVERTEX((0.,1.));
#53=IFCTEXTUREMAP((#13),(#50,#51,#52),#40);
#54=IFCTEXTUREMAP((#13),(#50,#51,#52),#41);
ENDSEC;
END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(data).buffer);
  const closure = new Set([13, 30, 31, 32, 33, 34, 35, 36, 40]);
  collectStyleEntities(closure, store.source, store.entityIndex);
  expect(closure.has(53)).toBe(true);
  expect(closure.has(50)).toBe(true);
  expect(closure.has(54)).toBe(false);
  expect(closure.has(41)).toBe(false);
});

describe('retyped presentation maps in style closure and partial STEP save (#15017)', () => {
  const retypeSource = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Retyped presentation map closure'),'2;1');
FILE_NAME('model.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#13=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'shared.png');
#14=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#15=IFCINDEXEDTRIANGLETEXTUREMAP((#13),#12,#14,((1,2,3)));
#16=IFCCOLOURRGBLIST(((1.,0.,0.)));
#17=IFCINDEXEDCOLOURMAP(#12,$,#16,(1));
#18=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'fresh.png');
#19=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#20=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#22=IFCBUILDINGELEMENTPROXY('0000000000000000000022',$,'Visible',$,$,$,#21,$,$);
#23=IFCCOLOURRGBLIST(((0.,1.,0.)));
#30=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#12));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
#32=IFCBUILDINGELEMENTPROXY('0000000000000000000032',$,'Hidden',$,$,$,#31,$,$);
#40=IFCCARTESIANPOINT((1.,0.,0.));
#41=IFCCARTESIANPOINT((0.,1.,0.));
#42=IFCPOLYLOOP((#6,#40,#41));
#43=IFCFACEOUTERBOUND(#42,.T.);
#44=IFCFACE((#43));
#45=IFCFACE((#43));
#46=IFCTEXTUREVERTEX((0.,0.));
#47=IFCTEXTUREVERTEX((1.,0.));
#48=IFCTEXTUREVERTEX((0.,1.));
#49=IFCINDEXEDCOLOURMAP(#12,$,#16,(1));
ENDSEC;
END-ISO-10303-21;`;

  async function parseStep(text: string | Uint8Array) {
    const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }

  function danglingRefs(store: Awaited<ReturnType<typeof parseStep>>): string[] {
    const defined = new Set<number>();
    for (const [id] of store.entityIndex.byId) defined.add(id);
    const dangling: string[] = [];
    for (const [id, ref] of store.entityIndex.byId) {
      for (const target of collectRefsInByteRange(store.source, ref.byteOffset, ref.byteLength)) {
        if (!defined.has(target)) dangling.push(`#${id} -> #${target}`);
      }
    }
    return dangling;
  }

  it('collectStyleEntities uses the post-retype class for MappedTo slot lookup (source and created)', async () => {
    const store = await parseStep(retypeSource);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // #17: IfcIndexedColourMap -> IfcIndexedTriangleTextureMap targeting visible #11.
    editor.setEntityType(17, 'IfcIndexedTriangleTextureMap');
    editor.setPositionalAttribute(17, 0, ['#13']);
    editor.setPositionalAttribute(17, 1, '#11');
    editor.setPositionalAttribute(17, 2, '#14');
    editor.setPositionalAttribute(17, 3, [[1, 2, 3]]);

    // #15: IfcIndexedTriangleTextureMap -> IfcIndexedColourMap targeting visible #11.
    editor.setEntityType(15, 'IfcIndexedColourMap');
    editor.setPositionalAttribute(15, 0, '#11');
    editor.setPositionalAttribute(15, 1, null);
    editor.setPositionalAttribute(15, 2, '#16');
    editor.setPositionalAttribute(15, 3, [1]);

    // #49: IfcIndexedColourMap -> IfcTextureMap targeting visible face #44 (slot 2).
    editor.setEntityType(49, 'IfcTextureMap');
    editor.setPositionalAttribute(49, 0, ['#13']);
    editor.setPositionalAttribute(49, 1, ['#46', '#47', '#48']);
    editor.setPositionalAttribute(49, 2, '#44');

    // Overlay-created IfcIndexedColourMap -> IfcIndexedTriangleTextureMap carrying MappedTo=#11.
    const created = editor.addEntity('IfcIndexedColourMap', ['#11', null, '#16', [1]]).expressId;
    editor.setEntityType(created, 'IfcIndexedTriangleTextureMap');
    editor.setPositionalAttribute(created, 0, ['#13']);
    editor.setPositionalAttribute(created, 2, '#14');
    editor.setPositionalAttribute(created, 3, [[1, 2, 3]]);

    const index = getEffectiveEntityIndex(store, view, true);
    const closure = new Set([10, 11, 44]);
    collectStyleEntities(closure, store.source, { byId: index, byType: index.byType });

    expect(closure.has(17), 'retyped colour->texture map rescued').toBe(true);
    expect(closure.has(13) && closure.has(14), 'texture resources rescued from mutated map').toBe(true);
    expect(closure.has(15), 'retyped texture->colour map rescued').toBe(true);
    expect(closure.has(16), 'colour list rescued from mutated map').toBe(true);
    expect(closure.has(49), 'retyped colour->IfcTextureMap rescued').toBe(true);
    expect(closure.has(46) && closure.has(47) && closure.has(48), 'texture vertices rescued').toBe(true);
    expect(closure.has(created), 'created retyped map carrying MappedTo rescued').toBe(true);
    expect(closure.has(12), 'hidden shape stays out').toBe(false);
    expect(closure.has(45), 'hidden face stays out').toBe(false);
  });

  it('visibleOnly STEP export keeps a retyped colour/texture map and its new resources with no dangling refs', async () => {
    const store = await parseStep(retypeSource);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // Retype #17 (colour map on hidden #12) -> texture map on visible #11.
    // Fresh #18 and #19 are unreferenced in the source file; a stale raw-byte walk misses them.
    editor.setEntityType(17, 'IfcIndexedTriangleTextureMap');
    editor.setPositionalAttribute(17, 0, ['#18']);
    editor.setPositionalAttribute(17, 1, '#11');
    editor.setPositionalAttribute(17, 2, '#19');
    editor.setPositionalAttribute(17, 3, [[1, 2, 3]]);

    // Retype #15 (texture map on hidden #12) -> colour map on visible #11.
    // Fresh #23 is unreferenced in the source file; old #13/#14/#16 must stay out.
    editor.setEntityType(15, 'IfcIndexedColourMap');
    editor.setPositionalAttribute(15, 0, '#11');
    editor.setPositionalAttribute(15, 1, null);
    editor.setPositionalAttribute(15, 2, '#23');
    editor.setPositionalAttribute(15, 3, [1]);

    const result = new StepExporter(store, view).export({
      schema: 'IFC4',
      visibleOnly: true,
      hiddenEntityIds: new Set([32]),
      applyMutations: true,
    });
    const back = await parseStep(result.content);

    expect(danglingRefs(back)).toEqual([]);
    expect(back.entityIndex.byId.get(17)?.type.toUpperCase()).toBe('IFCINDEXEDTRIANGLETEXTUREMAP');
    expect(back.entityIndex.byId.has(18) && back.entityIndex.byId.has(19)).toBe(true);
    expect(back.entityIndex.byId.get(15)?.type.toUpperCase()).toBe('IFCINDEXEDCOLOURMAP');
    expect(back.entityIndex.byId.has(23)).toBe(true);
    expect(back.entityIndex.byId.has(13) || back.entityIndex.byId.has(14) || back.entityIndex.byId.has(16)).toBe(false);
    expect(back.entityIndex.byId.has(12)).toBe(false);
    expect(back.entityIndex.byId.has(32)).toBe(false);
  });

  it('drops unmapped attributes across known retypes including zero-attribute classes like IfcVertex (#15017)', async () => {
    const store = await parseStep(retypeSource);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // Created IfcStyledItem(Item=#11) retyped to IfcIndexedColourMap without MappedTo writes $.
    const styled = editor.addEntity('IfcStyledItem', ['#11', ['#16'], null]).expressId;
    editor.setEntityType(styled, 'IfcIndexedColourMap');

    // Known zero-attribute class (IfcVertex) drops all attributes on retype for both created and source records.
    const createdVertex = editor.addEntity('IfcIndexedColourMap', ['#11', null, '#16', [1]]).expressId;
    editor.setEntityType(createdVertex, 'IfcVertex');
    editor.setEntityType(17, 'IfcVertex');

    const index = getEffectiveEntityIndex(store, view, true);
    expect(presentationMapTarget(store.source, index, styled, store.schemaVersion)).toBeUndefined();
    const closure = new Set([10, 11]);
    collectStyleEntities(closure, store.source, { byId: index, byType: index.byType });
    expect(closure.has(styled)).toBe(false);
    expect(index.refGroupsOf?.(createdVertex)).toEqual([]);
    expect(index.refGroupsOf?.(17, [12, undefined, 16, undefined])).toEqual([]);
  });

  it('handles a 200,000-item IfcPresentationLayerAssignment without RangeError (#15017)', async () => {
    const count = 200_000;
    const refsList = new Array<string>(count).fill('#11').join(',');
    const bigLayerSource = retypeSource.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      `#60=IFCPRESENTATIONLAYERASSIGNMENT('BigLayer',$,(${refsList}),$);\nENDSEC;\nEND-ISO-10303-21;`,
    );
    const store = await parseStep(bigLayerSource);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // Renamed source layer with 200,000 AssignedItems exercises style-closure's mutated-source path.
    editor.setAttribute(60, 'Name', 'BigLayerRenamed');
    // Overlay-created layer with 200,000 AssignedItems exercises both style-closure and OverlayIndex.refsOf.
    const createdLayer = editor.addEntity('IfcPresentationLayerAssignment', [
      'CreatedBigLayer',
      null,
      new Array<string>(count).fill('#11'),
      null,
    ]).expressId;

    const index = getEffectiveEntityIndex(store, view, true);
    const closure = new Set([10, 11]);
    collectStyleEntities(closure, store.source, { byId: index, byType: index.byType });
    expect(closure.has(60)).toBe(true);
    expect(closure.has(createdLayer)).toBe(true);
    expect(index.refsOf(createdLayer)?.length).toBe(count);
  });

  it('visibleOnly IFC4X3 STEP export keeps IfcIndexedColourMap retyped to IfcIndexedPolygonalTextureMap without a MappedTo override (#15017)', async () => {
    const ifc4x3Source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('IFC4X3 polygonal retype closure'),'2;1');
FILE_NAME('model.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#3=IFCUNITASSIGNMENT((#5));
#4=IFCAXIS2PLACEMENT3D(#6,$,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#25=IFCINDEXEDPOLYGONALFACE((1,2,3));
#11=IFCPOLYGONALFACESET(#10,.T.,(#25),$);
#12=IFCPOLYGONALFACESET(#10,.T.,(#25),$);
#16=IFCCOLOURRGBLIST(((1.,0.,0.)));
#17=IFCINDEXEDCOLOURMAP(#11,$,#16,(1));
#18=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'poly.png');
#19=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#24=IFCTEXTURECOORDINATEINDICES((1,2,3),#25);
#20=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#11));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#22=IFCBUILDINGELEMENTPROXY('0000000000000000000022',$,'Visible',$,$,$,#21,$,$);
#30=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#12));
#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));
#32=IFCBUILDINGELEMENTPROXY('0000000000000000000032',$,'Hidden',$,$,$,#31,$,$);
ENDSEC;
END-ISO-10303-21;`;
    const store = await parseStep(ifc4x3Source);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // Retype #17 to IFC4X3-only IfcIndexedPolygonalTextureMap setting slots 0, 2 and 3 only.
    // MappedTo (#11) is carried by name from slot 0 to slot 1 by retypeStepLine.
    editor.setEntityType(17, 'IfcIndexedPolygonalTextureMap');
    editor.setPositionalAttribute(17, 0, ['#18']);
    editor.setPositionalAttribute(17, 2, '#19');
    editor.setPositionalAttribute(17, 3, ['#24']);

    const result = new StepExporter(store, view).export({
      schema: 'IFC4X3',
      visibleOnly: true,
      hiddenEntityIds: new Set([32]),
      applyMutations: true,
    });
    const back = await parseStep(result.content);

    expect(danglingRefs(back)).toEqual([]);
    expect(back.entityIndex.byId.get(17)?.type.toUpperCase()).toBe('IFCINDEXEDPOLYGONALTEXTUREMAP');
    expect(back.entityIndex.byId.has(18) && back.entityIndex.byId.has(19) && back.entityIndex.byId.has(24)).toBe(true);
    expect(back.entityIndex.byId.has(16)).toBe(false);
    expect(back.entityIndex.byId.has(12)).toBe(false);
    expect(back.entityIndex.byId.has(32)).toBe(false);
  });

  it('uses IFC2X3 layout when retyping IfcTextureMap to IfcIndexedColourMap without MappedTo (#15017)', async () => {
    const ifc2x3Source = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('IFC2X3 texture map retype'),'2;1');
FILE_NAME('model.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#13=IFCIMAGETEXTURE(.T.,.T.,'DIFFUSE',$,$,'old.png');
#46=IFCTEXTUREVERTEX((0.,0.));
#53=IFCTEXTUREMAP((#13),(#46),#11);
ENDSEC;
END-ISO-10303-21;`;
    const store = await parseStep(ifc2x3Source);
    const view = new MutablePropertyView(null, 'model');
    const editor = new StoreEditor(store, view);

    // In IFC2X3, IfcTextureMap declares only TextureMaps (no MappedTo), so retype writes $.
    editor.setEntityType(53, 'IfcIndexedColourMap');

    const index = getEffectiveEntityIndex(store, view, true);
    expect(presentationMapTarget(store.source, index, 53, store.schemaVersion)).toBeUndefined();
    const closure = new Set([10, 11]);
    collectStyleEntities(closure, store.source, { byId: index, byType: index.byType }, undefined, store.schemaVersion);
    expect(closure.has(53)).toBe(false);
  });
});
