/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `serializeEntitySubgraph` (#6232 WP1): the mini STEP buffer the wasm mesher
 * re-meshes an edited element from. Every assertion re-PARSES the output with
 * the real parser: the contract is that the buffer is a valid, closed STEP
 * file that means what the session's effective model says.
 */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';
import { RelationshipType } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { serializeEntitySubgraph, remeshContextRoots } from './entity-subgraph.js';
import { collectRefsInByteRange } from './reference-collector.js';

const WALL = 100;
const SOLID = 106;
const OPENING = 110;
const VOIDS = 116;
const WINDOW = 120;
const FILLS = 122;
const MATERIAL_REL = 134;
const CONTAINS = 42;
const STYLED_ITEM = 140;
const OTHER_WALL = 1000;

const guid = (n: number): string => `'${String(n).padStart(22, '0')}'`;

/** A wall voided by an opening filled by a window, a layered material shared
 *  with `extraWalls` other walls, a spatial container naming all of them, and
 *  a style on the wall's solid. */
function model(extraWalls: number, extraLines: string[] = []): string {
  const others: string[] = [];
  const otherIds: number[] = [];
  for (let k = 0; k < extraWalls; k++) {
    const b = OTHER_WALL + k * 10;
    otherIds.push(b);
    others.push(
      `#${b}=IFCWALL(${guid(b)},$,'Other ${k}',$,$,#${b + 1},#${b + 2},$,$);`,
      `#${b + 1}=IFCLOCALPLACEMENT(#41,#21);`,
      `#${b + 2}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${b + 3}));`,
      `#${b + 3}=IFCSHAPEREPRESENTATION(#23,'Body','SweptSolid',(#${b + 4}));`,
      `#${b + 4}=IFCEXTRUDEDAREASOLID(#${b + 5},#21,#108,3.);`,
      `#${b + 5}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.2);`,
    );
  }
  const members = [WALL, WINDOW, ...otherIds].map((id) => `#${id}`).join(',');
  const materialMembers = [WALL, ...otherIds].map((id) => `#${id}`).join(',');
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('m.ifc','2026-09-27T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,(#20),#10);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#23=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#20,$,.MODEL_VIEW.,$);
#30=IFCSITE(${guid(30)},$,'S',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);
#31=IFCLOCALPLACEMENT($,#21);
#32=IFCRELAGGREGATES(${guid(32)},$,$,$,#1,(#30));
#40=IFCBUILDINGSTOREY(${guid(40)},$,'L0',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT(#31,#21);
#${CONTAINS}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(CONTAINS)},$,$,$,(${members}),#40);
#${WALL}=IFCWALL(${guid(WALL)},$,'Wall',$,$,#101,#104,$,$);
#101=IFCLOCALPLACEMENT(#41,#21);
#104=IFCPRODUCTDEFINITIONSHAPE($,$,(#105));
#105=IFCSHAPEREPRESENTATION(#23,'Body','SweptSolid',(#${SOLID}));
#${SOLID}=IFCEXTRUDEDAREASOLID(#107,#21,#108,3.);
#107=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,5.,0.2);
#108=IFCDIRECTION((0.,0.,1.));
#${OPENING}=IFCOPENINGELEMENT(${guid(OPENING)},$,'O',$,$,#111,#112,$,.OPENING.);
#111=IFCLOCALPLACEMENT(#101,#21);
#112=IFCPRODUCTDEFINITIONSHAPE($,$,(#113));
#113=IFCSHAPEREPRESENTATION(#23,'Body','SweptSolid',(#114));
#114=IFCEXTRUDEDAREASOLID(#115,#21,#108,1.);
#115=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#${VOIDS}=IFCRELVOIDSELEMENT(${guid(VOIDS)},$,$,$,#${WALL},#${OPENING});
#${WINDOW}=IFCWINDOW(${guid(WINDOW)},$,'Win',$,$,#121,$,$,$,$,$,$,$);
#121=IFCLOCALPLACEMENT(#111,#21);
#${FILLS}=IFCRELFILLSELEMENT(${guid(FILLS)},$,$,$,#${OPENING},#${WINDOW});
#130=IFCMATERIAL('Brick',$,$);
#131=IFCMATERIALLAYER(#130,0.2,$,$,$,$,$);
#132=IFCMATERIALLAYERSET((#131),'LS',$);
#133=IFCMATERIALLAYERSETUSAGE(#132,.AXIS2.,.POSITIVE.,0.,$);
#${MATERIAL_REL}=IFCRELASSOCIATESMATERIAL(${guid(MATERIAL_REL)},$,$,$,(${materialMembers}),#133);
#${STYLED_ITEM}=IFCSTYLEDITEM(#${SOLID},(#141),$);
#141=IFCSURFACESTYLE('s',.BOTH.,(#142));
#142=IFCSURFACESTYLESHADING(#143,$);
#143=IFCCOLOURRGB($,1.,0.,0.);
${[...others, ...extraLines].join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

async function parse(text: string | Uint8Array): Promise<IfcDataStore> {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new IfcParser().parseColumnar(buffer);
}

function withEditor(store: IfcDataStore): { view: MutablePropertyView; editor: StoreEditor } {
  const view = new MutablePropertyView(null, 'm');
  return { view, editor: new StoreEditor(store, view) };
}

/** Every express id the re-parsed buffer defines, and every `#ref` that no
 *  line defines. */
function closure(store: IfcDataStore): { defined: Set<number>; dangling: string[] } {
  const defined = new Set<number>();
  const dangling: string[] = [];
  for (const [id] of store.entityIndex.byId) defined.add(id);
  for (const [id, ref] of store.entityIndex.byId) {
    for (const target of collectRefsInByteRange(store.source, ref.byteOffset, ref.byteLength)) {
      if (!defined.has(target)) dangling.push(`#${id} -> #${target}`);
    }
  }
  return { defined, dangling };
}

function lineOf(bytes: Uint8Array, id: number): string | undefined {
  return new TextDecoder().decode(bytes).match(new RegExp(`^#${id}=[^\\n]*$`, 'm'))?.[0];
}

describe('serializeEntitySubgraph (#6232)', () => {
  it('parses back as a closed STEP file that keeps every express id', async () => {
    const store = await parse(model(3));
    const sub = serializeEntitySubgraph(store, null, { targets: new Set([WALL]) });
    const back = await parse(sub.bytes);
    const { defined, dangling } = closure(back);

    expect(dangling).toEqual([]);
    expect(defined).toEqual(new Set(sub.ids));
    expect(sub.unreadable).toEqual([]);
    // Ids preserved: the wall's own line is byte-identical to the source.
    expect(lineOf(sub.bytes, WALL)).toBe(`#${WALL}=IFCWALL(${guid(WALL)},$,'Wall',$,$,#101,#104,$,$);`);
    expect(back.entityIndex.byId.get(WALL)?.type.toUpperCase()).toBe('IFCWALL');
  });

  it('carries the project, the voiding and filling context and the material, but not neighbours or styles', async () => {
    const store = await parse(model(3));
    const sub = serializeEntitySubgraph(store, null, { targets: new Set([WALL]) });

    for (const id of [1, 10, 11, 20, 23, 30, OPENING, VOIDS, WINDOW, FILLS, MATERIAL_REL, 133, 132, 131, 130]) {
      expect(sub.ids.has(id), `#${id}`).toBe(true);
    }
    for (const id of [OTHER_WALL, OTHER_WALL + 10, CONTAINS, 32, 40, STYLED_ITEM, 141]) {
      expect(sub.ids.has(id), `#${id}`).toBe(false);
    }
    // The shared material relationship is narrowed to what the subgraph holds.
    expect(lineOf(sub.bytes, MATERIAL_REL)).toBe(
      `#${MATERIAL_REL}=IFCRELASSOCIATESMATERIAL(${guid(MATERIAL_REL)},$,$,$,(#${WALL}),#133);`,
    );
    const back = await parse(sub.bytes);
    expect(back.relationships.getRelated(WALL, RelationshipType.VoidsElement, 'forward')).toEqual([OPENING]);
    expect(back.relationships.getRelated(OPENING, RelationshipType.FillsElement, 'forward')).toEqual([WINDOW]);
  });

  it('carries the site record for its placement, without its terrain (#10435)', async () => {
    const terrain = [
      '#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#36));',
      "#36=IFCSHAPEREPRESENTATION(#23,'Body','SweptSolid',(#37));",
      '#37=IFCEXTRUDEDAREASOLID(#38,#21,#108,1.);',
      '#38=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,50.,50.);',
    ];
    const text = model(0, terrain).replace(
      `#30=IFCSITE(${guid(30)},$,'S',$,$,#31,$,`,
      `#30=IFCSITE(${guid(30)},$,'S',$,$,#31,#35,`,
    );
    const store = await parse(text);
    const sub = serializeEntitySubgraph(store, null, { targets: new Set([WALL]) });

    // The mesher reads the site's ObjectPlacement to pick the cut frame; the
    // wall's chain reaches #31, and the site record names it as its own.
    expect(lineOf(sub.bytes, 30)).toBe(`#30=IFCSITE(${guid(30)},$,'S',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);`);
    for (const id of [35, 36, 37, 38]) expect(sub.ids.has(id), `#${id}`).toBe(false);
    expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
    // The site as a target keeps its representation.
    const own = serializeEntitySubgraph(store, null, { targets: new Set([30]) });
    expect(lineOf(own.bytes, 30)).toBe(`#30=IFCSITE(${guid(30)},$,'S',$,$,#31,#35,$,.ELEMENT.,$,$,$,$,$);`);
    expect(own.ids.has(37)).toBe(true);
  });

  it('carries a site created or retyped to a site this session, not one retyped away (#10435)', async () => {
    const store = await parse(model(0));
    const { view, editor } = withEditor(store);
    const place = editor.addEntity('IfcLocalPlacement', [null, '#21']).expressId;
    const site = editor.addEntity('IfcSite', ['1site000000000000000000', null, 'New', null, null, `#${place}`, null, null, '.ELEMENT.', null, null, null, null, null]).expressId;
    view.setEntityType(30, 'IfcBuilding');
    view.setEntityType(40, 'IfcSite');
    const roots = remeshContextRoots(store, view, new Set([WALL]));
    expect(roots.has(site)).toBe(true);
    expect(roots.has(30)).toBe(false);
    expect(roots.has(40)).toBe(true);
    const sub = serializeEntitySubgraph(store, view, { targets: new Set([WALL]) });
    expect(sub.ids.has(site) && sub.ids.has(place)).toBe(true);
    expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
  });

  it('carries the way up to its own project in a file with several, and nothing else of them (#14634)', async () => {
    const text = model(2, [
      `#900=IFCPROJECT(${guid(900)},$,'Q',$,$,$,$,(#20),#901);`,
      '#901=IFCUNITASSIGNMENT((#902));',
      '#902=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      `#903=IFCBUILDINGSTOREY(${guid(903)},$,'Q0',$,$,$,$,$,.ELEMENT.,0.);`,
      `#904=IFCRELAGGREGATES(${guid(904)},$,$,$,#900,(#903));`,
      `#905=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(905)},$,$,$,(#910,#920),#903);`,
      `#910=IFCWALL(${guid(910)},$,'In Q',$,$,#101,#104,$,$);`,
      `#920=IFCWALL(${guid(920)},$,'Neighbour',$,$,#101,#104,$,$);`,
    ]);
    const store = await parse(text);
    const sub = serializeEntitySubgraph(store, null, { targets: new Set([910]) });
    const back = await parse(sub.bytes);

    expect(closure(back).dangling).toEqual([]);
    expect(resolveOwningIfcProjectId(back.entityIndex, back.relationships, 910)).toBe(900);
    expect(sub.ids.has(920)).toBe(false);
    expect(lineOf(sub.bytes, 905)).toBe(`#905=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(905)},$,$,$,(#910),#903);`);

    // An opening alone brings its host, and with it the host's project.
    const opening = await parse(serializeEntitySubgraph(store, null, { targets: new Set([OPENING]) }).bytes);
    expect(opening.relationships.getRelated(WALL, RelationshipType.ContainsElements, 'inverse')).toEqual(
      store.relationships.getRelated(WALL, RelationshipType.ContainsElements, 'inverse'));
  });

  /** A later project with one wall in its storey, and objects that hang on the wall, the room or the project only. */
  const laterProject = () => model(0, [
    `#900=IFCPROJECT(${guid(900)},$,'Q',$,$,$,$,(#20),#901);`,
    '#901=IFCUNITASSIGNMENT((#902));',
    '#902=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    `#903=IFCBUILDINGSTOREY(${guid(903)},$,'Q0',$,$,$,$,$,.ELEMENT.,0.);`,
    `#904=IFCRELAGGREGATES(${guid(904)},$,$,$,#900,(#903,#906));`,
    `#905=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(905)},$,$,$,(#910),#903);`,
    `#906=IFCBUILDINGSTOREY(${guid(906)},$,'Q1',$,$,$,$,$,.ELEMENT.,3.);`,
    `#907=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(907)},$,$,$,(#909),#906);`,
    ...[909, 910].map((id) => `#${id}=IFCWALL(${guid(id)},$,'In Q',$,$,#101,#104,$,$);`),
    `#920=IFCOPENINGELEMENT(${guid(920)},$,'O',$,$,#111,#112,$,.OPENING.);`,
    `#921=IFCRELVOIDSELEMENT(${guid(921)},$,$,$,#910,#920);`,
    `#922=IFCWINDOW(${guid(922)},$,'Win',$,$,#121,#104,$,$,$,$,$,$);`,
    `#923=IFCRELFILLSELEMENT(${guid(923)},$,$,$,#920,#922);`,
    ...[930, 932].map((id) => `#${id}=IFCCOVERING(${guid(id)},$,'C',$,$,#101,#104,$,$);`),
    `#931=IFCRELCOVERSBLDGELEMENTS(${guid(931)},$,$,$,#910,(#930));`,
    `#933=IFCRELCOVERSSPACES(${guid(933)},$,$,$,#934,(#932));`,
    `#934=IFCSPACE(${guid(934)},$,'R',$,$,#41,$,$,.ELEMENT.,.INTERNAL.,$);`,
    `#935=IFCRELAGGREGATES(${guid(935)},$,$,$,#903,(#934));`,
    `#936=IFCPROJECTIONELEMENT(${guid(936)},$,'E',$,$,#101,#104,$,$);`,
    `#937=IFCRELPROJECTSELEMENT(${guid(937)},$,$,$,#910,#936);`,
    `#938=IFCSURFACEFEATURE(${guid(938)},$,'F',$,$,#101,#104,$,$);`,
    `#939=IFCRELADHERESTOELEMENT(${guid(939)},$,$,$,#910,(#938));`,
    ...[940, 942].map((id) => `#${id}=IFCBUILDINGELEMENTPROXY(${guid(id)},$,'Declared',$,$,#101,#104,$,$);`),
    `#941=IFCRELDECLARES(${guid(941)},$,$,$,#900,(#940));`,
    `#943=IFCRELNESTS(${guid(943)},$,$,$,#940,(#942));`,
  ]).replace("'IFC4'", "'IFC4X3_ADD2'");

  it('carries every link an element of a later project may hang on (#14634)', async () => {
    const store = await parse(laterProject());
    const links: [target: number, relationships: number[]][] = [
      [920, [921, 905, 904]], [922, [923, 921, 905, 904]], [930, [931, 905, 904]], [932, [933, 935, 904]],
      [936, [937, 905, 904]], [938, [939, 905, 904]], [940, [941]], [942, [943, 941]],
    ];
    for (const [target, relationships] of links) {
      const sub = serializeEntitySubgraph(store, null, { targets: new Set([target]) });
      for (const id of [target, 900, ...relationships]) expect(sub.ids.has(id), `#${id} for #${target}`).toBe(true);
      expect(sub.ids.has(909), `a neighbour of #${target}`).toBe(false);
      expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
    }
  });

  it('carries the way to its project that an edit made (#14634)', async () => {
    const store = await parse(laterProject());
    const { view, editor } = withEditor(store);
    // The wall moves to the other storey, and a covering is new.
    editor.removeEntity(905);
    editor.setPositionalAttribute(907, 4, ['#909', '#910']);
    const covering = editor.addEntity('IfcCovering', ['1cover0000000000000000', null, 'N', null, null, '#101', '#104', null, null]).expressId;
    const covers = editor.addEntity('IfcRelCoversBldgElements', ['1covers000000000000000', null, null, null, '#910', [`#${covering}`]]).expressId;

    const sub = serializeEntitySubgraph(store, view, { targets: new Set([covering]) });
    for (const id of [covers, 910, 907, 906, 904, 900]) expect(sub.ids.has(id), `#${id}`).toBe(true);
    expect(lineOf(sub.bytes, 907)).toBe(`#907=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(907)},$,$,$,(#910),#906);`);
    expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
  });

  it('carries queued edits and drops tombstoned context', async () => {
    const store = await parse(model(1));
    const { view, editor } = withEditor(store);
    editor.setPositionalAttribute(SOLID, 3, 4.5);
    editor.removeEntity(OPENING);

    const sub = serializeEntitySubgraph(store, view, { targets: new Set([WALL]) });
    expect(lineOf(sub.bytes, SOLID)).toBe(`#${SOLID}=IFCEXTRUDEDAREASOLID(#107,#21,#108,4.5);`);
    expect(sub.ids.has(OPENING)).toBe(false);
    expect(sub.ids.has(VOIDS)).toBe(false);
    expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
  });

  it('round-trips an overlay-created wall with its IfcRelVoidsElement', async () => {
    const store = await parse(model(1));
    const { view, editor } = withEditor(store);
    const profile = editor.addEntity('IfcRectangleProfileDef', ['.AREA.', null, null, 2, 0.3]).expressId;
    const solid = editor.addEntity('IfcExtrudedAreaSolid', [`#${profile}`, '#21', '#108', 2.5]).expressId;
    const rep = editor.addEntity('IfcShapeRepresentation', ['#23', 'Body', 'SweptSolid', [`#${solid}`]]).expressId;
    const shape = editor.addEntity('IfcProductDefinitionShape', [null, null, [`#${rep}`]]).expressId;
    const place = editor.addEntity('IfcLocalPlacement', ['#41', '#21']).expressId;
    const wall = editor.addEntity('IfcWall', ['1wall000000000000000000', null, 'New', null, null, `#${place}`, `#${shape}`, null, null]).expressId;
    const openingPlace = editor.addEntity('IfcLocalPlacement', [`#${place}`, '#21']).expressId;
    const opening = editor.addEntity('IfcOpeningElement', ['1open000000000000000000', null, 'O', null, null, `#${openingPlace}`, '#112', null, '.OPENING.']).expressId;
    const rel = editor.addEntity('IfcRelVoidsElement', ['1void000000000000000000', null, null, null, `#${wall}`, `#${opening}`]).expressId;

    expect(remeshContextRoots(store, view, new Set([wall]))).toEqual(new Set([1, 30, rel, wall, opening]));
    const sub = serializeEntitySubgraph(store, view, { targets: new Set([wall]) });
    const back = await parse(sub.bytes);
    expect(closure(back).dangling).toEqual([]);
    for (const id of [wall, opening, rel, solid, profile, place, 112, 114]) expect(sub.ids.has(id), `#${id}`).toBe(true);
    // Overlay-allocated ids are kept, so meshes key straight back.
    expect(back.relationships.getRelated(wall, RelationshipType.VoidsElement, 'forward')).toEqual([opening]);
    expect(back.entityIndex.byId.get(wall)?.type.toUpperCase()).toBe('IFCWALL');
  });

  it('terminates on reference cycles and on chains far deeper than any stack', async () => {
    const depth = 50_000;
    const chain: string[] = [`#200000=IFCLOCALPLACEMENT($,#21);`];
    for (let i = 1; i < depth; i++) chain.push(`#${200000 + i}=IFCLOCALPLACEMENT(#${200000 + i - 1},#21);`);
    const top = 200000 + depth - 1;
    const lines = [
      ...chain,
      `#300000=IFCWALL(${guid(300000)},$,'Deep',$,$,#${top},$,$,$);`,
      // Two placements relative to each other: a cycle.
      `#300001=IFCLOCALPLACEMENT(#300002,#21);`,
      `#300002=IFCLOCALPLACEMENT(#300001,#21);`,
      `#300003=IFCWALL(${guid(300003)},$,'Loop',$,$,#300001,$,$,$);`,
    ];
    const store = await parse(model(0, lines));

    const deep = serializeEntitySubgraph(store, null, { targets: new Set([300000]) });
    expect(deep.ids.has(200000)).toBe(true);
    expect(deep.ids.has(top)).toBe(true);
    const loop = serializeEntitySubgraph(store, null, { targets: new Set([300003]) });
    expect([300001, 300002, 300003].every((id) => loop.ids.has(id))).toBe(true);
    expect(closure(await parse(loop.bytes)).dangling).toEqual([]);
  });

  it('visits the same entities however large the rest of the model is', async () => {
    const visits = async (extraWalls: number): Promise<{ gets: number; size: number }> => {
      const store = await parse(model(extraWalls));
      const get = vi.spyOn(store.entityIndex.byId, 'get');
      const sub = serializeEntitySubgraph(store, null, { targets: new Set([WALL]) });
      return { gets: get.mock.calls.length, size: sub.ids.size };
    };
    const small = await visits(2);
    const large = await visits(2_000);
    expect(large.size).toBe(small.size);
    expect(large.gets).toBe(small.gets);
    // Bounded by the walked set, not the 12k-entity model.
    expect(large.gets).toBeLessThan(4 * large.size);
  });
});


it('carries source material appearances but not unused material definitions (#9296)', async () => {
  const source = model(1).replace('ENDSEC;\nEND-ISO', `#700=IFCCOLOURRGB($,0.71,0.32,0.23);
#701=IFCSURFACESTYLERENDERING(#700,0.,$,$,$,$,$,$,.NOTDEFINED.);
#702=IFCSURFACESTYLE($,.BOTH.,(#701));
#703=IFCSTYLEDITEM($,(#702),$);
#704=IFCSTYLEDREPRESENTATION(#20,'Style','Material',(#703));
#705=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#704),#130);
#706=IFCMATERIAL('Unused',$,$);
#707=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#704),#706);
ENDSEC;\nEND-ISO`);
  const store = await parse(source);
  const sub = serializeEntitySubgraph(store, null, { targets: new Set([WALL]) });
  for (const id of [700, 701, 702, 703, 704, 705]) expect(sub.ids.has(id), `#${id}`).toBe(true);
  expect(sub.ids.has(707)).toBe(false);
});

/** Two proxies with a face set each, one with colours per triangle and one with a texture. */
const PRESENTATION = `#800=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#801=IFCTRIANGULATEDFACESET(#800,$,.F.,((1,2,3),(1,2,4)),$);
#802=IFCSHAPEREPRESENTATION(#23,'Body','Tessellation',(#801));
#803=IFCPRODUCTDEFINITIONSHAPE($,$,(#802));
#804=IFCBUILDINGELEMENTPROXY(${guid(804)},$,'Colours',$,$,#101,#803,$,$);
#805=IFCCOLOURRGBLIST(((1.,0.,0.),(0.,0.,1.)));
#806=IFCINDEXEDCOLOURMAP(#801,$,#805,(1,2));
#811=IFCTRIANGULATEDFACESET(#800,$,.F.,((1,2,3),(1,2,4)),$);
#812=IFCSHAPEREPRESENTATION(#23,'Body','Tessellation',(#811));
#813=IFCPRODUCTDEFINITIONSHAPE($,$,(#812));
#814=IFCBUILDINGELEMENTPROXY(${guid(814)},$,'Texture',$,$,#101,#813,$,$);
#815=IFCIMAGETEXTURE(.T.,.T.,$,$,$,'brick.png');
#816=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));
#817=IFCINDEXEDTRIANGLETEXTUREMAP((#815),#811,#816,((1,2,3),(1,2,3)));`;

describe('colours per triangle and textures', () => {
  const COLOURS = [805, 806];
  const TEXTURE = [815, 816, 817];
  const held = (ids: ReadonlySet<number>) => [...COLOURS, ...TEXTURE].filter((id) => ids.has(id));

  it('travel with the shape they name, and only with it', async () => {
    const store = await parse(model(0, [PRESENTATION]));
    for (const [target, expected] of [[804, COLOURS], [814, TEXTURE], [WALL, []]] as const) {
      const sub = serializeEntitySubgraph(store, null, { targets: new Set([target]) });
      expect(held(sub.ids), `#${target}`).toEqual(expected);
      expect(closure(await parse(sub.bytes)).dangling).toEqual([]);
    }
  });

  it('travel with a copy that shares the shape', async () => {
    const store = await parse(model(0, [PRESENTATION]));
    const { view, editor } = withEditor(store);
    const copy = editor.addEntity('IfcBuildingElementProxy', [guid(9).slice(1, -1), null, 'Copy', null, null, '#101', '#803', null, null]).expressId;
    expect(held(serializeEntitySubgraph(store, view, { targets: new Set([copy]) }).ids)).toEqual(COLOURS);
  });

  it('follow the edits of the session', async () => {
    const store = await parse(model(0, [PRESENTATION]));
    // Read once before the edits: the file's maps are remembered, the session's are not.
    expect(held(serializeEntitySubgraph(store, null, { targets: new Set([804]) }).ids)).toEqual(COLOURS);
    const { view, editor } = withEditor(store);
    const idsOf = (target: number) => serializeEntitySubgraph(store, view, { targets: new Set([target]) }).ids;

    editor.setPositionalAttribute(806, 0, '#811');
    expect(held(idsOf(804)), 'the map names another shape').toEqual([]);
    expect(held(idsOf(814))).toEqual([...COLOURS, ...TEXTURE]);

    editor.removeEntity(817);
    expect(held(idsOf(814)), 'the texture is deleted').toEqual(COLOURS);

    const created = editor.addEntity('IfcIndexedColourMap', ['#801', null, '#805', [2, 1]]).expressId;
    expect(idsOf(804).has(created), 'a map of this session').toBe(true);
  });

  it('include a record that became a map in the session', async () => {
    const store = await parse(model(0, [PRESENTATION, '#819=IFCINDEXEDTEXTUREMAP((#815),#811,#816,((1,2,3),(1,2,3)));']));
    const { view, editor } = withEditor(store);
    editor.setEntityType(819, 'IfcIndexedTriangleTextureMap');
    expect(serializeEntitySubgraph(store, view, { targets: new Set([814]) }).ids.has(819)).toBe(true);
  });

  it('keep the order of the file, then of the session: the first map of a shape counts', async () => {
    const other = '#809=IFCINDEXEDTRIANGLETEXTUREMAP((#815),#811,#816,((3,2,1),(3,2,1)));';
    const store = await parse(model(0, [PRESENTATION, other]));
    const { view, editor } = withEditor(store);
    const first = editor.addEntity('IfcIndexedColourMap', ['#811', null, '#805', [2, 1]]).expressId;
    const second = editor.addEntity('IfcIndexedColourMap', ['#811', null, '#805', [1, 2]]).expressId;
    const text = new TextDecoder().decode(serializeEntitySubgraph(store, view, { targets: new Set([814]) }).bytes);
    const order = [...text.matchAll(/^#(\d+)=IFCINDEXED\w+MAP\(/gm)].map((match) => Number(match[1]));
    expect(order).toEqual([817, 809, first, second]);
  });

  it('cost the same however many maps the rest of the model has, edited or not', async () => {
    const visits = async (others: number, edited: number) => {
      const rest = Array.from({ length: others }, (_, i) => `#${1_000_000 + 2 * i}=IFCTRIANGULATEDFACESET(#800,$,.F.,((1,2,3)),$);
#${1_000_001 + 2 * i}=IFCINDEXEDCOLOURMAP(#${1_000_000 + 2 * i},$,#805,(1));`);
      const store = await parse(model(0, [PRESENTATION, ...rest]));
      const { view, editor } = withEditor(store);
      const run = () => serializeEntitySubgraph(store, view, { targets: new Set([804]) });
      run(); // The file's maps are read once.
      editor.setPositionalAttribute(806, 3, [2, 1]);
      for (let i = 0; i < edited; i++) editor.setPositionalAttribute(1_000_001 + 2 * i, 3, [2]);
      const reads = [vi.spyOn(store.entityIndex.byId, 'get'), vi.spyOn(view, 'getPositionalMutationsForEntity')];
      expect(held(run().ids)).toEqual(COLOURS);
      return { records: reads[0].mock.calls.length, edits: reads[1].mock.calls.length };
    };
    const few = await visits(2, 0);
    expect(await visits(2_000, 0), 'maps').toEqual(few);
    // Which class an edited record has is asked for all of them (remesh-context-roots.ts).
    expect((await visits(2_000, 500)).edits, 'edited maps').toBe(few.edits);
  });
});
