/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { StepExporter } from '@ifc-lite/export';
import { iterateEffectiveEntityIds, MutablePropertyView, restoreOverlay, snapshotOverlay, StoreEditor } from '@ifc-lite/mutations';
import { EntityExtractor, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import {
  addMaterialToStore, addWallToStore, applyStylesInStore, assignMaterialInStore, readRelatedLists,
  resolveAuthoringAnchor, resolveSpatialAnchor, setMaterialColorInStore,
} from '../index.js';

const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const sample = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);

async function open(bytes: Uint8Array) {
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'model');
  const editor = new StoreEditor(store, view);
  const save = () => new StepExporter(store, view).export({ schema: store.schemaVersion, applyMutations: true }).content;
  return { store, view, editor, save };
}

// Brick and Tile share the entire styled representation. The curve style
// alongside the surface style must survive, including inside a 2X3 assignment.
function fixture(schema: 'IFC2X3' | 'IFC4', extra = '') {
  const old = schema === 'IFC2X3';
  const suffix = old ? '' : ',$,$';
  return open(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCMATERIAL('Brick'${suffix});
#21=IFCMATERIAL('Tile'${suffix});
#22=IFCMATERIALDEFINITIONREPRESENTATION('Keep',$,(#24),#20);
#23=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#24),#21);
#24=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));
#25=IFCSTYLEDITEM($,(${old ? '#26' : '#27,#28'}),'Mixed');
${old ? '#26=IFCPRESENTATIONSTYLEASSIGNMENT((#27,#28));' : ''}
#27=IFCSURFACESTYLE($,.BOTH.,(#29));
#28=IFCCURVESTYLE($,$,$,#30${old ? '' : ',$'});
#29=IFCSURFACESTYLESHADING(#30${old ? '' : ',0.'});
#30=IFCCOLOURRGB($,1.,0.,0.);
${extra}
ENDSEC;
END-ISO-10303-21;`));
}

// Walk only what is reachable from this material after a fresh STEP parse.
function appearance(store: IfcDataStore, materialId: number) {
  const attrs = (id: number) => {
    const record = store.getEntity(id);
    expect(record, `dangling reference to #${id}`).not.toBeNull();
    return record!.attributes;
  };
  const defs = [...iterateEffectiveEntityIds(store, null, ['IfcMaterialDefinitionRepresentation'])]
    .filter(({ expressId }) => attrs(expressId)[3] === materialId);
  expect(defs).toHaveLength(1);
  const definition = attrs(defs[0].expressId);
  const links = (id: number, slot: number) => attrs(id)[slot] as number[];
  const repIds = links(defs[0].expressId, 2);
  const itemIds = repIds.flatMap(rep => links(rep, 3));
  const styles = itemIds.flatMap(item => links(item, 1)).flatMap(style => {
      if (store.schemaVersion !== 'IFC2X3') return [style];
      expect(store.getEntity(style)?.type).toBe('IFCPRESENTATIONSTYLEASSIGNMENT');
      return links(style, 0);
    });
  const surfaces = styles.filter(id => store.getEntity(id)?.type === 'IFCSURFACESTYLE');
  expect(surfaces).toHaveLength(1);
  const shading = store.getEntity(links(surfaces[0], 2)[0])!;
  const rgb = attrs(Number(shading.attributes[0])).slice(1);
  return { definition, styles, shading, rgb, reps: repIds.map(attrs), items: itemIds.map(attrs), surface: attrs(surfaces[0]) };
}

describe('setMaterialColorInStore', () => {
  it.each(['existing', 'created'])('#13360 review 1 restores the %s material colour from a snapshot', async kind => {
    const { store, view, editor } = await fixture('IFC4', "#40=IFCMATERIAL('Paint',$,$);");
    const id = kind === 'existing' ? 40 : addMaterialToStore(editor,
      { schema: 'IFC4', ownerHistoryId: null, lengthUnitScale: 1 },
      { Name: 'Paint', Color: '#0f0' }, { representationContextId: 7 }).materialId;
    if (kind === 'existing') setMaterialColorInStore(editor, store, id, '#0f0');
    const options = { sourceContentHash: `sha256:${'0'.repeat(64)}` };
    const restored = new MutablePropertyView(null, 'model');
    restoreOverlay(restored, snapshotOverlay(view, options), options);
    const { content } = new StepExporter(store, restored).export({ schema: 'IFC4', applyMutations: true });
    const { surface, rgb } = appearance((await open(content)).store, id);
    expect(surface[0]).toBe('Paint');
    expect(rgb).toEqual([0, 1, 0]);
  });

  it('#13360 review 2 reuses a definition with a padded material reference', async () => {
    const { editor, store, save } = await fixture('IFC4');
    editor.setPositionalAttribute(22, 3, ' #20 ');
    setMaterialColorInStore(editor, store, 20, '#0f0');
    expect(appearance((await open(save())).store, 20).rgb).toEqual([0, 1, 0]);
  });

  it('#13360 review 2 preserves a style shared through a padded override', async () => {
    const { editor, store, save } = await fixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0f0');
    editor.setPositionalAttribute(25, 1, [` #${surfaceStyleId} `]);
    setMaterialColorInStore(editor, store, 20, '#00f');
    expect(appearance((await open(save())).store, 21).rgb).toEqual([0, 1, 0]);
  });

  it('#13360 review 3 carries named Side and Transparency edits into the new style', async () => {
    const { editor, store, save } = await fixture('IFC4');
    editor.setAttribute(27, 'Side', 'NEGATIVE');
    editor.setAttribute(29, 'Transparency', '0.75');
    setMaterialColorInStore(editor, store, 20, '#0f0');
    const { surface, shading } = appearance((await open(save())).store, 20);
    expect.soft(surface[1]).toBe('.NEGATIVE.');
    expect(shading.attributes[1]).toBe(0.75);
  });

  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`${schema} replaces the shared surface twice without changing Tile or the curve`, async () => {
      const { editor, store, save } = await fixture(schema);
      setMaterialColorInStore(editor, store, 20, '#0f0');
      const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, { red: 0, green: 0.25, blue: 1, alpha: 0.75 });
      const reopened = (await open(save())).store;
      const brick = appearance(reopened, 20);
      expect(brick.definition[0]).toBe('Keep');
      expect(brick.styles).toEqual([surfaceStyleId, 28]);
      expect(brick.shading.type).toBe(schema === 'IFC2X3' ? 'IFCSURFACESTYLERENDERING' : 'IFCSURFACESTYLESHADING');
      expect(brick.shading.attributes[1]).toBe(0.25);
      expect(brick.rgb).toEqual([0, 0.25, 1]);
      expect(appearance(reopened, 21).rgb).toEqual([1, 0, 0]);
    });
  }

  it('finds an overlay definition and writes opaque IFC2X3 shading without a transparency field', async () => {
    const { editor, store, save } = await fixture('IFC2X3');
    const { materialId } = addMaterialToStore(editor, { schema: 'IFC2X3', ownerHistoryId: null, lengthUnitScale: 1 },
      { Name: 'New', Color: '#fff' }, { representationContextId: 7 });
    setMaterialColorInStore(editor, store, materialId, '#00f');
    const { rgb, shading } = appearance((await open(save())).store, materialId);
    expect(rgb).toEqual([0, 0, 1]);
    expect(shading.type).toBe('IFCSURFACESTYLESHADING');
    expect(shading.attributes).toHaveLength(1);
  });

  it('refuses missing, deleted and non-material targets and invalid channels before writing', async () => {
    const { editor, store, view } = await fixture('IFC4');
    editor.removeEntity(21);
    const revision = view.getMutationRevision();
    const nextId = view.peekNextExpressId();
    for (const id of [999, 21, 7]) {
      expect(() => setMaterialColorInStore(editor, store, id, '#fff')).toThrow(/live IfcMaterial/);
    }
    for (const color of ['#zzzzzz', '#ff', ...[-1, 1.1, NaN, Infinity].map(red => ({ red, green: 0, blue: 1 })),
      { red: 1, green: 0, blue: 0, alpha: 2 }]) {
      expect(() => setMaterialColorInStore(editor, store, 20, color)).toThrow(/Color/);
    }
    expect(view.getMutationRevision()).toBe(revision);
    expect(view.peekNextExpressId()).toBe(nextId);
  });

  it('requires a live representation context before creating any style records', async () => {
    const { editor, store, view } = await fixture('IFC4');
    editor.removeEntity(7);
    const revision = view.getMutationRevision();
    expect(() => setMaterialColorInStore(editor, store, 20, '#fff')).toThrow(/representation context/);
    expect(view.getMutationRevision()).toBe(revision);
  });

  it('rejects competing definitions before editing', async () => {
    const { editor, store, view } = await fixture('IFC4', '#31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#24),#20);');
    const revision = view.getMutationRevision();
    expect(() => setMaterialColorInStore(editor, store, 20, '#0ff')).toThrow(/multiple definition/);
    expect(view.getMutationRevision()).toBe(revision);
  });

  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`${schema} keeps Glass rendering, side and transparency unless alpha is explicit`, async () => {
      const old = schema === 'IFC2X3';
      const { editor, store, save } = await fixture(schema, `
#40=IFCMATERIAL('Glass'${old ? '' : ',$,$'});
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#${old ? 44 : 45}),$);
${old ? '#44=IFCPRESENTATIONSTYLEASSIGNMENT((#45));' : ''}
#45=IFCSURFACESTYLE('Glazing',.POSITIVE.,(#46));
#46=IFCSURFACESTYLERENDERING(#30,0.7,IFCNORMALISEDRATIOMEASURE(0.8),$,$,$,#30,IFCSPECULAREXPONENT(5.),.GLASS.);`);
      for (const [color, transparency] of [['#abc', 0.7], ['#336699', 0.7], ['#ffffffcc', 0.2]] as const) {
        const result = setMaterialColorInStore(editor, store, 40, color);
        const reopened = (await open(save())).store;
        const { shading } = appearance(reopened, 40);
        expect(shading.attributes[1]).toBe(transparency);
        expect(reopened.getEntity(result.surfaceStyleId)?.attributes[1]).toBe('.POSITIVE.');
        expect(shading.type).toBe('IFCSURFACESTYLERENDERING');
        expect(shading.attributes.slice(2)).toEqual(store.getEntity(46)!.attributes.slice(2));
      }
    });

    it(`${schema} exports only one authored surface chain after three recolours`, async () => {
      const { editor, store, save } = await fixture(schema, `#40=IFCMATERIAL('Paint'${schema === 'IFC2X3' ? '' : ',$,$'});`);
      for (const color of ['#f00', '#0f0', '#00f']) setMaterialColorInStore(editor, store, 40, color);
      const reopened = (await open(save())).store;
      const types = [...iterateEffectiveEntityIds(reopened, null)]
        .filter(row => row.expressId > 40).map(row => row.type.toUpperCase());
      const expected = ['IFCMATERIALDEFINITIONREPRESENTATION', 'IFCSTYLEDREPRESENTATION', 'IFCSTYLEDITEM',
        'IFCSURFACESTYLE', 'IFCSURFACESTYLESHADING', 'IFCCOLOURRGB'];
      if (schema === 'IFC2X3') expected.push('IFCPRESENTATIONSTYLEASSIGNMENT');
      expect(types.sort()).toEqual(expected.sort());
      expect(appearance(reopened, 40).rgb).toEqual([0, 0, 1]);
    });
  }

  it('preserves a session style reused by another material, then removes it after its last use', async () => {
    const { editor, store, view, save } = await fixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0f0');
    const shared = editor.addEntity('IfcStyledItem', [null, [`#${surfaceStyleId}`], null]);
    const rep = editor.addEntity('IfcStyledRepresentation', ['#7', 'Style', 'Material', [`#${shared.expressId}`]]);
    view.setPositionalAttribute(23, 2, [`#${rep.expressId}`]);
    setMaterialColorInStore(editor, store, 20, '#00f');
    expect(appearance((await open(save())).store, 21).rgb).toEqual([0, 1, 0]);
    setMaterialColorInStore(editor, store, 21, '#fff');
    expect((await open(save())).store.getEntity(surfaceStyleId)).toBeNull();
  });

  it('drops a deleted representation from the exported definition', async () => {
    const { editor, store, view, save } = await fixture('IFC4');
    editor.removeEntity(23);
    editor.removeEntity(24);
    setMaterialColorInStore(editor, store, 20, '#0ff');
    const reopened = (await open(save())).store;
    expect(reopened.getEntity(22)?.attributes[2]).not.toContain(24);
    // Export can prune deleted references. The live edit must also be clean.
    expect(view.getPositionalMutationsForEntity(22)?.get(2)).not.toContain('#24');
    expect(appearance(reopened, 20).rgb).toEqual([0, 1, 1]);
  });

  for (const schema of ['IFC2X3', 'IFC4'] as const) {
    it(`${schema} omits a deleted curve style from the retained item`, async () => {
      const { editor, store, save } = await fixture(schema);
      editor.removeEntity(28);
      const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0ff');
      expect(appearance((await open(save())).store, 20).styles).toEqual([surfaceStyleId]);
    });
  }

  it('indexes unrelated definitions once across edits and invalidates the index on an external edit', async () => {
    const { editor, store, view } = await fixture('IFC4', `
#40=IFCMATERIAL('Other',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#24),#40);`);
    const reads = vi.spyOn(EntityExtractor.prototype, 'extractEntity');
    try {
      setMaterialColorInStore(editor, store, 20, '#f00');
      setMaterialColorInStore(editor, store, 21, '#0f0');
      setMaterialColorInStore(editor, store, 20, '#00f');
      expect(reads.mock.calls.filter(([record]) => record.expressId === 41)).toHaveLength(1);
      view.setPositionalAttribute(41, 3, '#20', true);
      expect(() => setMaterialColorInStore(editor, store, 20, '#000')).toThrow(/multiple definition/);
    } finally {
      reads.mockRestore();
    }
  });

  // #13360 review threads PRRT_kwDOQ3UF-87DbdD1 / PRRT_kwDOQ3UF-87Dbr-b: a created
  // definition retargeted through its escaped attribute array advances no
  // revision, so it must not hide behind a cached index.
  it('sees a created definition retargeted in place, without a revision bump', async () => {
    const { editor, store, view } = await fixture('IFC4', `
#40=IFCMATERIAL('Other',$,$);`);
    const { definitionRepresentationId: created } = setMaterialColorInStore(editor, store, 40, '#f00');
    setMaterialColorInStore(editor, store, 20, '#0f0');
    const revision = view.getMutationRevision();
    view.getNewEntity(created)!.attributes[3] = '#20';
    expect(view.getMutationRevision()).toBe(revision);
    expect(() => setMaterialColorInStore(editor, store, 20, '#00f')).toThrow(/multiple definition/);
  });

  // #13360 CodeRabbit CLI: created definitions are matched by effective type, not authored type.
  it('finds a created definition retyped into the class and ignores one retyped away', async () => {
    const { editor, store, view } = await fixture('IFC4', `
#40=IFCMATERIAL('Other',$,$);`);
    const into = view.createEntity('IFCPRODUCTDEFINITIONSHAPE', [null, null, ['#24']]).expressId;
    view.setEntityType(into, 'IfcMaterialDefinitionRepresentation');
    view.setPositionalAttribute(into, 3, '#40');
    expect(setMaterialColorInStore(editor, store, 40, '#f00').definitionRepresentationId).toBe(into);
    view.setEntityType(into, 'IfcProductDefinitionShape');
    expect(setMaterialColorInStore(editor, store, 40, '#0f0').definitionRepresentationId).not.toBe(into);
  });

  // #13360 review threads PRRT_kwDOQ3UF-87DbdEd / PRRT_kwDOQ3UF-87Dbr-6: a label that
  // looks like a reference stays text in the new style and in copied records.
  it('writes reference-like material and styled-item names as labels', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#50=IFCMATERIAL('#9',$,$);
#51=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#52),#50);
#52=IFCSTYLEDREPRESENTATION(#7,'#5','Material',(#53));
#53=IFCSTYLEDITEM($,(#27,#28),'#7');`);
    setMaterialColorInStore(editor, store, 50, '#00f');
    // Follow #50's definition in the reparsed export, so a retained source record cannot pass.
    const { reps, items, surface } = appearance((await open(save())).store, 50);
    expect(reps.map(rep => rep[1])).toEqual(['Style', '#5']);
    expect(items.map(item => item[2])).toEqual([null, '#7']);
    expect(surface[0]).toBe('#9');
  });

  // #13360 review threads PRRT_kwDOQ3UF-87Dco9b / PRRT_kwDOQ3UF-87DcypK: a kept
  // style branch never keeps a deleted context, copied or otherwise untouched.
  for (const [label, styles] of [['mixed', '#27,#28'], ['curve-only', '#28']] as const) {
    it(`moves a ${label} material representation off a deleted context`, async () => {
      const { editor, store, save } = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Other',3,1.E-05,#6,$);
#50=IFCMATERIAL('Stone',$,$);
#51=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#52),#50);
#52=IFCSTYLEDREPRESENTATION(#8,'Kept','Material',(#53));
#53=IFCSTYLEDITEM($,(${styles}),$);`);
      editor.removeEntity(8);
      setMaterialColorInStore(editor, store, 50, '#00f');
      const reopened = (await open(save())).store;
      const reps = [...iterateEffectiveEntityIds(reopened, null, ['IfcStyledRepresentation'])]
        .map(({ expressId }) => reopened.getEntity(expressId)!.attributes)
        .filter(attrs => attrs[1] === 'Kept');
      expect(reps.map(attrs => attrs[0])).toEqual([7]);
    });
  }

  // #13360 review thread PRRT_kwDOQ3UF-87DbdFI: only an absent alpha keeps the old transparency.
  it('refuses a null alpha instead of treating it as opaque', async () => {
    const { editor, store } = await fixture('IFC4');
    const color = { red: 1, green: 0, blue: 0 };
    Reflect.set(color, 'alpha', null); // what an untyped JavaScript caller can send
    expect(() => setMaterialColorInStore(editor, store, 20, color)).toThrow(/Color channels/);
  });

  it('rolls back the whole edit and allocator when writing the definition fails', async () => {
    const { editor, store, view } = await fixture('IFC4');
    const state = () => [view.getMutationRevision(), view.peekNextExpressId(), view.getMutationCount(), view.getNewEntityCount()];
    const before = state();
    const failure = vi.spyOn(StoreEditor.prototype, 'setPositionalAttribute').mockImplementationOnce(() => {
      throw new Error('cannot write definition');
    });
    try {
      expect(() => setMaterialColorInStore(editor, store, 20, '#abc')).toThrow('cannot write definition');
      expect(state()).toEqual(before);
    } finally {
      failure.mockRestore();
    }
  });

  it.skipIf(!existsSync(wasm))('meshes both material users in the exported colour and keeps a geometry override', async () => {
    const { editor, store, view, save } = await open(readFileSync(sample));
    const anchor = resolveSpatialAnchor(store, 42, view);
    const walls = [4, 8, 12].map(y => addWallToStore(editor, anchor, {
      Start: [0, y, 0], End: [5, y, 0], Thickness: 0.3, Height: 3,
    }).wallId);
    // #259 is the sample's unstyled CONCRETE material.
    assignMaterialInStore(editor, resolveAuthoringAnchor(store, view), 259, walls, readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
    // A geometry-level IfcStyledItem must keep overriding the material.
    applyStylesInStore(editor, store, [{ products: [walls[2]], color: { red: 0, green: 1, blue: 0 } }]);
    setMaterialColorInStore(editor, store, 259, '#ff0000');
    const loaded = await open(save());
    setMaterialColorInStore(loaded.editor, loaded.store, 259, '#3366cc');
    const bytes = loaded.save();
    initSync({ module: readFileSync(wasm) });
    const api = new IfcAPI();
    try {
      const pre = api.buildPrePassOnce(bytes);
      const [x, y, z] = pre.rtcOffset ?? [0, 0, 0];
      const meshes = api.processGeometryBatch(bytes, pre.jobs, pre.unitScale, x, y, z, pre.needsShift,
        pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
        pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors);
      try {
        const seen = new Set<number>();
        for (let i = 0; i < meshes.length; i++) {
          const mesh = meshes.get(i);
          if (!mesh) continue;
          try {
            if (!walls.includes(mesh.expressId)) continue;
            seen.add(mesh.expressId);
            const expected = mesh.expressId === walls[2] ? [0, 255, 0, 255] : [51, 102, 204, 255];
            expect(Array.from(mesh.color, channel => Math.round(channel * 255))).toEqual(expected);
          } finally {
            mesh.free();
          }
        }
        expect(seen).toEqual(new Set(walls));
      } finally {
        meshes.free();
      }
    } finally {
      api.clearPrePassCache();
      api.free();
    }
  });
});
