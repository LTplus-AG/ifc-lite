/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { iterateEffectiveEntityIds, MutablePropertyView, recordCompoundMutation, restoreOverlay, snapshotOverlay, StoreEditor, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { EntityExtractor } from '@ifc-lite/parser';
import { appearance, fixture, glassFixture, open } from './material-color.oracle.js';
import { emitMaterialAppearance } from './material-appearance.js';
import { createStyleEntityReader } from './style-entity-reader.js';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import {
  addMaterialToStore, addWallToStore, applyStylesInStore, assignMaterialInStore, readRelatedLists,
  resolveAuthoringAnchor, resolveSpatialAnchor, setMaterialColorInStore,
} from '../index.js';

const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const sample = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);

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
    const { editor, store, save } = await fixture('IFC4', "#40=IFCMATERIAL('Plaster',$,$);");
    editor.setPositionalAttribute(22, 3, ' #40 ');
    const { definitionRepresentationId } = setMaterialColorInStore(editor, store, 40, '#0f0');
    expect(definitionRepresentationId).toBe(22);
    const reopened = (await open(save())).store;
    const mat = appearance(reopened, 40);
    expect(mat.definition[0]).toBe('Keep');
    expect(mat.rgb).toEqual([0, 1, 0]);
  });

  it('#13360 review 2 preserves a style shared through a padded override', async () => {
    const { editor, store, save } = await fixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0f0');
    editor.setPositionalAttribute(25, 1, [` #${surfaceStyleId} `]);
    setMaterialColorInStore(editor, store, 20, '#00f');
    expect(appearance((await open(save())).store, 21).rgb).toEqual([0, 1, 0]);
  });

  it.each(['n/a', '$'])('#13360 round 2 finding 1 preserves exported transparency after a rejected %s edit', async value => {
    const { editor, store, save } = await glassFixture('IFC4');
    editor.setAttribute(46, 'Transparency', value);
    const before = appearance((await open(save())).store, 40).shading.attributes[1];
    expect(before).toBe(0.7);
    setMaterialColorInStore(editor, store, 40, '#abc');
    expect(appearance((await open(save())).store, 40).shading.attributes[1]).toBe(before);
  });

  it('#13360 preflight preserves exported transparency after a rejected edit on a created rendering', async () => {
    const { editor, view, store, save } = await glassFixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 40, '#abc');
    const [renderingRef] = view.getNewEntity(surfaceStyleId)!.attributes[2] as string[];
    const rendering = Number(renderingRef.slice(1));
    editor.setAttribute(rendering, 'Transparency', 'n/a');
    const before = appearance((await open(save())).store, 40).shading.attributes[1];
    expect(before).toBe(0.7);
    setMaterialColorInStore(editor, store, 40, '#123');
    expect(appearance((await open(save())).store, 40).shading.attributes[1]).toBe(before);
  });

  it.each(['source', 'created'])('#13360 round 2 finding 2 keeps omissions and literal text on a mixed %s style', async kind => {
    const { editor, store, save } = await fixture('IFC4');
    if (kind === 'source') {
      editor.setPositionalAttribute(25, 2, '$');
      editor.setPositionalAttribute(24, 1, '$');
      editor.setPositionalAttribute(24, 2, stepString('$'));
    } else {
      const item = editor.addEntity('IfcStyledItem', [null, ['#27', '#28'], '$']);
      const rep = editor.addEntity('IfcStyledRepresentation', ['#7', '$', stepString('$'), [`#${item.expressId}`]]);
      editor.setPositionalAttribute(22, 2, [`#${rep.expressId}`]);
    }
    const before = appearance((await open(save())).store, 20);
    expect([before.items[0][2], ...before.reps[0].slice(1, 3)]).toEqual([null, null, '$']);
    setMaterialColorInStore(editor, store, 20, '#abc');
    const after = appearance((await open(save())).store, 20);
    expect([after.items[1][2], ...after.reps[1].slice(1, 3)]).toEqual([null, null, '$']);
  });

  it.each([false, true])('#13360 round 3 finding 3: retained IFC2X3 curves keep layer membership (shared=%s)', async shared => {
    const { editor, store, save } = await fixture('IFC2X3', `
#43=IFCPRESENTATIONLAYERASSIGNMENT('PaintLayer',$,(#24,#25),$);`);
    if (!shared) editor.removeEntity(23);
    setMaterialColorInStore(editor, store, 20, '#abc');
    const reopened = (await open(save())).store;
    const layer = reopened.getEntity(43)!.attributes[2] as number[];
    const brick = appearance(reopened, 20);
    const [surfaceRep, curveRep] = brick.definition[2] as number[];
    const [surfaceItem] = reopened.getEntity(surfaceRep)!.attributes[3] as number[];
    const [curveItem] = reopened.getEntity(curveRep)!.attributes[3] as number[];
    expect(brick.styles).toContain(28);
    expect(layer).toEqual(expect.arrayContaining([surfaceRep, surfaceItem, curveRep, curveItem]));
    if (shared) {
      expect(appearance(reopened, 21).definition[2]).toEqual([24]);
      expect(layer).toEqual(expect.arrayContaining([24, 25]));
    } else {
      expect(layer).not.toContain(24);
      expect(layer).not.toContain(25);
    }
  });

  it('#13360 code review 1: surface-only IFC2X3 style carries layer membership to the new representation and item', async () => {
    const { editor, store, save } = await fixture('IFC2X3', `
#40=IFCMATERIAL('Mat');
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCPRESENTATIONSTYLEASSIGNMENT((#27));
#45=IFCPRESENTATIONLAYERASSIGNMENT('Mat',$,(#42),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('MatItem',$,(#43),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('MatBoth',$,(#42,#43),$);`);
    setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const [newRep] = appearance(reopened, 40).definition[2] as number[];
    const [newItem] = reopened.getEntity(newRep)!.attributes[3] as number[];
    const repLayer = reopened.getEntity(45)!.attributes[2] as number[];
    const itemLayer = reopened.getEntity(46)!.attributes[2] as number[];
    const bothLayer = reopened.getEntity(47)!.attributes[2] as number[];
    expect(repLayer).toEqual([newRep]);
    expect(itemLayer).toEqual([newItem]);
    expect(bothLayer).toEqual(expect.arrayContaining([newRep, newItem]));
    expect(bothLayer).toHaveLength(2);
  });

  it('#13360 review round 4 finding 5 carries and reconciles IfcPresentationLayerWithStyle', async () => {
    const { editor, store, save } = await fixture('IFC2X3', `
#40=IFCMATERIAL('Mat');
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCPRESENTATIONSTYLEASSIGNMENT((#27));
#48=IFCPRESENTATIONLAYERWITHSTYLE('StyledLayer',$,(#42,#43),$,.T.,.F.,.F.,(#28));`);
    setMaterialColorInStore(editor, store, 40, '#abc');
    setMaterialColorInStore(editor, store, 40, '#123');
    const reopened = (await open(save())).store;
    const [finalRep] = appearance(reopened, 40).definition[2] as number[];
    const [finalItem] = reopened.getEntity(finalRep)!.attributes[3] as number[];
    const layer = reopened.getEntity(48)!;
    expect(layer.type).toBe('IFCPRESENTATIONLAYERWITHSTYLE');
    expect(layer.attributes[2]).toEqual(expect.arrayContaining([finalRep, finalItem]));
    expect(layer.attributes[2]).toHaveLength(2);
    expect(layer.attributes.slice(4)).toEqual(['.T.', '.F.', '.F.', [28]]);
    const types = [...iterateEffectiveEntityIds(reopened, null)]
      .filter(row => row.expressId > 48)
      .map(row => row.type.toUpperCase());
    expect(types.sort()).toEqual([
      'IFCCOLOURRGB', 'IFCPRESENTATIONSTYLEASSIGNMENT', 'IFCSTYLEDITEM',
      'IFCSTYLEDREPRESENTATION', 'IFCSURFACESTYLE', 'IFCSURFACESTYLESHADING',
    ]);
  });

  it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('#13360 review 4904854980 detaches obsolete created chain from layers in %s', async schema => {
    const { editor, store, save } = await fixture(schema, `#40=IFCMATERIAL('Paint'${schema === 'IFC2X3' ? '' : ',$,$'});`);
    setMaterialColorInStore(editor, store, 40, '#f00');
    const firstRep = appearance((await open(save())).store, 40).definition[2] as number[];
    const [rep0] = firstRep;
    const [item0] = (await open(save())).store.getEntity(rep0)!.attributes[3] as number[];
    const layerId = editor.addEntity('IfcPresentationLayerAssignment', ['PaintLayer', null, [`#${rep0}`, `#${item0}`], null]).expressId;
    setMaterialColorInStore(editor, store, 40, '#0f0');
    setMaterialColorInStore(editor, store, 40, '#00f');
    const reopened = (await open(save())).store;
    const [finalRep] = appearance(reopened, 40).definition[2] as number[];
    const [finalItem] = reopened.getEntity(finalRep)!.attributes[3] as number[];
    expect(reopened.getEntity(layerId)!.attributes[2]).toEqual(expect.arrayContaining([finalRep, finalItem]));
    expect(reopened.getEntity(layerId)!.attributes[2]).toHaveLength(2);
    const types = [...iterateEffectiveEntityIds(reopened, null)]
      .filter(row => row.expressId > 40 && row.expressId !== layerId)
      .map(row => row.type.toUpperCase());
    const expected = ['IFCMATERIALDEFINITIONREPRESENTATION', 'IFCSTYLEDREPRESENTATION', 'IFCSTYLEDITEM',
      'IFCSURFACESTYLE', 'IFCSURFACESTYLESHADING', 'IFCCOLOURRGB'];
    if (schema === 'IFC2X3') expected.push('IFCPRESENTATIONSTYLEASSIGNMENT');
    expect(types.sort()).toEqual(expected.sort());
    expect(appearance(reopened, 40).rgb).toEqual([0, 0, 1]);
  });

  it('#13360 review 4904854980 keeps a shared created chain in its layer until the last material detaches', async () => {
    const { editor, store, view, save } = await fixture('IFC4');
    setMaterialColorInStore(editor, store, 20, '#0f0');
    const [sharedRep] = appearance((await open(save())).store, 20).definition[2] as number[];
    const [sharedItem] = (await open(save())).store.getEntity(sharedRep)!.attributes[3] as number[];
    const layerId = editor.addEntity('IfcPresentationLayerAssignment', ['SharedLayer', null, [`#${sharedRep}`, `#${sharedItem}`], null]).expressId;
    view.setPositionalAttribute(23, 2, [`#${sharedRep}`]);
    setMaterialColorInStore(editor, store, 20, '#00f');
    const mid = (await open(save())).store;
    const [rep20] = appearance(mid, 20).definition[2] as number[];
    const [item20] = mid.getEntity(rep20)!.attributes[3] as number[];
    expect(mid.getEntity(layerId)!.attributes[2]).toEqual(expect.arrayContaining([sharedRep, sharedItem, rep20, item20]));
    setMaterialColorInStore(editor, store, 21, '#fff');
    const after = (await open(save())).store;
    const [rep21] = appearance(after, 21).definition[2] as number[];
    const [item21] = after.getEntity(rep21)!.attributes[3] as number[];
    expect(after.getEntity(sharedRep)).toBeNull();
    expect(after.getEntity(sharedItem)).toBeNull();
    expect(after.getEntity(layerId)!.attributes[2]).toEqual(expect.arrayContaining([rep20, item20, rep21, item21]));
    expect(after.getEntity(layerId)!.attributes[2]).toHaveLength(4);
  });

  it('#13360 review 4904854980 removes a layer emptied when a broken representation is detached', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#45=IFCPRESENTATIONLAYERASSIGNMENT('Broken',$,(#42),$);`);
    editor.removeEntity(43);
    const result = setMaterialColorInStore(editor, store, 40, '#abc');
    expect(result.removedSourceLayerIds).toEqual([45]);
    const reopened = (await open(save())).store;
    expect(reopened.getEntity(45)).toBeNull();
  });

  it('#13360 code review round 5 finding 4 reports emptied source layers and quiets session-created or surviving layers', async () => {
    const createdOnly = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);`);
    const createdLayer = createdOnly.editor.addEntity(
      'IfcPresentationLayerAssignment', ['CreatedBroken', null, ['#42'], null],
    ).expressId;
    createdOnly.editor.removeEntity(43);
    const createdResult = setMaterialColorInStore(createdOnly.editor, createdOnly.store, 40, '#abc');
    expect(createdResult.removedSourceLayerIds).toBeUndefined();
    expect(createdOnly.editor.hasEntity(createdLayer)).toBe(false);

    const surviving = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#45=IFCPRESENTATIONLAYERASSIGNMENT('Kept',$,(#42,#24),$);`);
    surviving.editor.removeEntity(43);
    const survivingResult = setMaterialColorInStore(surviving.editor, surviving.store, 40, '#abc');
    expect(survivingResult.removedSourceLayerIds).toBeUndefined();
    const reopened = (await open(surviving.save())).store;
    expect(reopened.getEntity(45)!.attributes[2]).toEqual([24]);
  });

  it('#13360 code review round 5 finding 5 drops deleted old reps and items from presentation layer AssignedItems', async () => {
    const deletedRep = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#45=IFCPRESENTATIONLAYERASSIGNMENT('WithDeletedRep',$,(#42,#24),$);`);
    deletedRep.editor.removeEntity(42);
    const repResult = setMaterialColorInStore(deletedRep.editor, deletedRep.store, 40, '#abc');
    expect(repResult.removedSourceLayerIds).toBeUndefined();
    expect(deletedRep.view.getPositionalMutationsForEntity(45)?.get(2)).toEqual(['#24']);
    expect((await open(deletedRep.save())).store.getEntity(45)!.attributes[2]).toEqual([24]);

    const deletedItem = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDITEM($,(#27),$);
#45=IFCPRESENTATIONLAYERASSIGNMENT('WithDeletedItem',$,(#43,#24),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('OnlyDeletedItem',$,(#43),$);`);
    deletedItem.editor.removeEntity(43);
    const itemResult = setMaterialColorInStore(deletedItem.editor, deletedItem.store, 40, '#abc');
    expect(deletedItem.view.getPositionalMutationsForEntity(45)?.get(2)).toEqual(['#24']);
    expect(deletedItem.editor.hasEntity(46)).toBe(false);
    expect(itemResult.removedSourceLayerIds).toEqual([46]);
    const reopenedItem = (await open(deletedItem.save())).store;
    expect(reopenedItem.getEntity(45)!.attributes[2]).toEqual([24]);
    expect(reopenedItem.getEntity(46)).toBeNull();
  });

  it.each(['IFC4', 'IFC4X3'] as const)('#13360 code review round 5 finding 1 emits one styled item per layer group in %s', async schema => {
    for (const secondLayer of [
      "#47=IFCPRESENTATIONLAYERASSIGNMENT('Layer2',$,(#44),$);",
      "#47=IFCPRESENTATIONLAYERWITHSTYLE('Layer2',$,(#44),$,.T.,.F.,.F.,(#28));",
    ]) {
      const { editor, store, save } = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44,#45));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDITEM($,(#27),$);
#45=IFCSTYLEDITEM($,(#27),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('Layer1',$,(#43),$);
${secondLayer}`);
      const first = setMaterialColorInStore(editor, store, 40, '#abc');
      const reopened = (await open(save())).store;
      const mat = appearance(reopened, 40);
      [170, 187, 204].forEach((channel, i) => expect(mat.rgb[i]).toBeCloseTo(channel / 255, 6));
      const [newRep] = mat.definition[2] as number[];
      const newItems = reopened.getEntity(newRep)!.attributes[3] as number[];
      expect(newItems).toHaveLength(3);
      for (const itemId of newItems) {
        expect(reopened.getEntity(itemId)!.attributes[1]).toEqual([first.surfaceStyleId]);
      }
      expect(reopened.getEntity(46)!.attributes[2]).toEqual([newItems[0]]);
      expect(reopened.getEntity(47)!.attributes[2]).toEqual([newItems[1]]);
      for (const excluded of [newItems[2], 43, 44, 45]) {
        expect(reopened.getEntity(46)!.attributes[2]).not.toContain(excluded);
        expect(reopened.getEntity(47)!.attributes[2]).not.toContain(excluded);
      }

      const second = setMaterialColorInStore(editor, store, 40, '#123');
      const reopened2 = (await open(save())).store;
      const mat2 = appearance(reopened2, 40);
      const [rep2] = mat2.definition[2] as number[];
      const items2 = reopened2.getEntity(rep2)!.attributes[3] as number[];
      expect(items2).toHaveLength(3);
      for (const itemId of items2) {
        expect(reopened2.getEntity(itemId)!.attributes[1]).toEqual([second.surfaceStyleId]);
      }
      expect(reopened2.getEntity(newItems[0])).toBeNull();
      expect(reopened2.getEntity(46)!.attributes[2]).toEqual([items2[0]]);
      expect(reopened2.getEntity(47)!.attributes[2]).toEqual([items2[1]]);
      expect(items2[0]).not.toBe(items2[1]);
    }
  });

  it.each(['IFC4', 'IFC4X3'] as const)('#13360 review 4904854916 keeps a single layer when %s items agree or only one is layered', async schema => {
    for (const [kind, layerSpec] of [
      ['shared', "#46=IFCPRESENTATIONLAYERASSIGNMENT('SharedLayer',$,(#43,#44),$);"],
      ['onlyFirst', "#46=IFCPRESENTATIONLAYERASSIGNMENT('OnlyFirst',$,(#43),$);"],
    ] as const) {
      const { editor, store, save } = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDITEM($,(#27),$);
${layerSpec}`);
      setMaterialColorInStore(editor, store, 40, '#abc');
      const reopened = (await open(save())).store;
      const [newRep] = appearance(reopened, 40).definition[2] as number[];
      const newItems = reopened.getEntity(newRep)!.attributes[3] as number[];
      const assigned = reopened.getEntity(46)!.attributes[2] as number[];
      if (kind === 'shared') {
        expect(newItems).toHaveLength(1);
        expect(assigned).toEqual([newItems[0]]);
      } else {
        expect(newItems).toHaveLength(2);
        expect(assigned).toEqual([newItems[0]]);
        expect(assigned).not.toContain(newItems[1]);
      }
    }
  });

  it.each(['IFC4', 'IFC4X3'] as const)('#13360 review 4904854916 allows multiple layers on %s representations and IFC2X3 items', async schema => {
    const { editor, store, save } = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#44),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDREPRESENTATION(#7,'Style2','Material',(#45));
#45=IFCSTYLEDITEM($,(#27),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer1',$,(#42),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer2',$,(#44),$);`);
    setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const repIds = appearance(reopened, 40).definition[2] as number[];
    expect(repIds).toHaveLength(2);
    expect(repIds[0]).not.toBe(repIds[1]);
    expect(reopened.getEntity(46)!.attributes[2]).toEqual([repIds[0]]);
    expect(reopened.getEntity(47)!.attributes[2]).toEqual([repIds[1]]);
    expect(reopened.getEntity(46)!.attributes[2]).not.toContain(42);
    expect(reopened.getEntity(47)!.attributes[2]).not.toContain(44);

    const sharedRepLayers = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer1',$,(#42),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer2',$,(#42),$);`);
    setMaterialColorInStore(sharedRepLayers.editor, sharedRepLayers.store, 40, '#abc');
    const reopenedShared = (await open(sharedRepLayers.save())).store;
    const sharedRepIds = appearance(reopenedShared, 40).definition[2] as number[];
    expect(sharedRepIds).toHaveLength(1);
    expect(reopenedShared.getEntity(46)!.attributes[2]).toEqual(sharedRepIds);
    expect(reopenedShared.getEntity(47)!.attributes[2]).toEqual(sharedRepIds);

    const ifc2x3 = await fixture('IFC2X3', `
#40=IFCMATERIAL('Mat');
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44));
#43=IFCSTYLEDITEM($,(#45),$);
#44=IFCSTYLEDITEM($,(#45),$);
#45=IFCPRESENTATIONSTYLEASSIGNMENT((#27));
#46=IFCPRESENTATIONLAYERASSIGNMENT('Layer1',$,(#43),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('Layer2',$,(#44),$);`);
    setMaterialColorInStore(ifc2x3.editor, ifc2x3.store, 40, '#abc');
    const reopened2x3 = (await open(ifc2x3.save())).store;
    const [newRep2x3] = appearance(reopened2x3, 40).definition[2] as number[];
    const newItems2x3 = reopened2x3.getEntity(newRep2x3)!.attributes[3] as number[];
    expect(newItems2x3).toHaveLength(2);
    expect(newItems2x3[0]).not.toBe(newItems2x3[1]);
    expect(reopened2x3.getEntity(46)!.attributes[2]).toEqual([newItems2x3[0]]);
    expect(reopened2x3.getEntity(47)!.attributes[2]).toEqual([newItems2x3[1]]);

    setMaterialColorInStore(ifc2x3.editor, ifc2x3.store, 40, '#123');
    const reopened2x3Second = (await open(ifc2x3.save())).store;
    const [rep2x3Second] = appearance(reopened2x3Second, 40).definition[2] as number[];
    const items2x3Second = reopened2x3Second.getEntity(rep2x3Second)!.attributes[3] as number[];
    expect(items2x3Second).toHaveLength(2);
    expect(items2x3Second[0]).not.toBe(items2x3Second[1]);
    expect(reopened2x3Second.getEntity(newItems2x3[0])).toBeNull();
    expect(reopened2x3Second.getEntity(newItems2x3[1])).toBeNull();
    expect(reopened2x3Second.getEntity(46)!.attributes[2]).toEqual([items2x3Second[0]]);
    expect(reopened2x3Second.getEntity(47)!.attributes[2]).toEqual([items2x3Second[1]]);
  });

  it('#13360 code review round 7 finding 1 groups IFC2X3 replaced styled items by sorted layer set', async () => {
    const { editor, store, save } = await fixture('IFC2X3', `
#40=IFCMATERIAL('Mat');
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44,#45,#46,#47));
#43=IFCSTYLEDITEM($,(#48),$);
#44=IFCSTYLEDITEM($,(#48),$);
#45=IFCSTYLEDITEM($,(#48),$);
#46=IFCSTYLEDITEM($,(#48),$);
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCPRESENTATIONSTYLEASSIGNMENT((#27));
#49=IFCPRESENTATIONLAYERWITHSTYLE('Layer2',$,(#44,#46,#45),$,.T.,.F.,.F.,(#28));
#50=IFCPRESENTATIONLAYERASSIGNMENT('Layer1',$,(#43,#45,#46),$);`);
    const first = setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const [newRep] = appearance(reopened, 40).definition[2] as number[];
    const newItems = reopened.getEntity(newRep)!.attributes[3] as number[];
    expect(newItems).toHaveLength(4);
    expect(new Set(newItems).size).toBe(4);
    for (const itemId of newItems) {
      const assignmentId = (reopened.getEntity(itemId)!.attributes[1] as number[])[0];
      expect(reopened.getEntity(assignmentId)!.attributes[0]).toEqual([first.surfaceStyleId]);
    }
    expect(reopened.getEntity(50)!.attributes[2]).toEqual([newItems[0], newItems[2]]);
    expect(reopened.getEntity(49)!.attributes[2]).toEqual([newItems[1], newItems[2]]);
    for (const excluded of [newItems[3], 43, 44, 45, 46, 47]) {
      expect(reopened.getEntity(50)!.attributes[2]).not.toContain(excluded);
      expect(reopened.getEntity(49)!.attributes[2]).not.toContain(excluded);
    }

    const second = setMaterialColorInStore(editor, store, 40, '#123');
    const reopened2 = (await open(save())).store;
    const [rep2] = appearance(reopened2, 40).definition[2] as number[];
    const items2 = reopened2.getEntity(rep2)!.attributes[3] as number[];
    expect(items2).toHaveLength(4);
    for (const itemId of items2) {
      const assignmentId = (reopened2.getEntity(itemId)!.attributes[1] as number[])[0];
      expect(reopened2.getEntity(assignmentId)!.attributes[0]).toEqual([second.surfaceStyleId]);
    }
    for (const oldItem of newItems) expect(reopened2.getEntity(oldItem)).toBeNull();
    expect(reopened2.getEntity(50)!.attributes[2]).toEqual([items2[0], items2[2]]);
    expect(reopened2.getEntity(49)!.attributes[2]).toEqual([items2[1], items2[2]]);
  });

  it.each(['IFC4', 'IFC4X3'] as const)('#13360 code review round 7 finding 2 preserves multi-layer membership for %s replaced items without refusing', async schema => {
    for (const styles of ['#27', '#27,#28']) {
      for (const secondLayer of [
        "#47=IFCPRESENTATIONLAYERASSIGNMENT('Layer2',$,(#43),$);",
        "#47=IFCPRESENTATIONLAYERWITHSTYLE('Layer2',$,(#43),$,.T.,.F.,.F.,(#28));",
      ]) {
        const { editor, store, save } = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(${styles}),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('Layer1',$,(#43),$);
${secondLayer}`);
        setMaterialColorInStore(editor, store, 40, '#abc');
        const reopened = (await open(save())).store;
        const mat = appearance(reopened, 40);
        [170, 187, 204].forEach((channel, i) => expect(mat.rgb[i]).toBeCloseTo(channel / 255, 6));
        const repIds = mat.definition[2] as number[];
        const surfaceItems = reopened.getEntity(repIds[0])!.attributes[3] as number[];
        expect(surfaceItems).toHaveLength(1);
        const expectedLayerItems = styles === '#27'
          ? [surfaceItems[0]]
          : [...(reopened.getEntity(repIds[1])!.attributes[3] as number[]), surfaceItems[0]];
        expect(reopened.getEntity(46)!.attributes[2]).toEqual(expectedLayerItems);
        expect(reopened.getEntity(47)!.attributes[2]).toEqual(expectedLayerItems);
        expect(reopened.getEntity(46)!.attributes[2]).not.toContain(43);
        expect(reopened.getEntity(47)!.attributes[2]).not.toContain(43);

        setMaterialColorInStore(editor, store, 40, '#123');
        const reopened2 = (await open(save())).store;
        const repIds2 = appearance(reopened2, 40).definition[2] as number[];
        const surfaceItems2 = reopened2.getEntity(repIds2[0])!.attributes[3] as number[];
        expect(surfaceItems2).toHaveLength(1);
        expect(reopened2.getEntity(surfaceItems[0])).toBeNull();
        const expectedLayerItems2 = styles === '#27'
          ? [surfaceItems2[0]]
          : [...(reopened2.getEntity(repIds2[1])!.attributes[3] as number[]), surfaceItems2[0]];
        expect(reopened2.getEntity(46)!.attributes[2]).toEqual(expectedLayerItems2);
        expect(reopened2.getEntity(47)!.attributes[2]).toEqual(expectedLayerItems2);
      }
    }

    const mixed = await fixture(schema, `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#44,#45,#46));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDITEM($,(#27),$);
#45=IFCSTYLEDITEM($,(#27),$);
#46=IFCSTYLEDITEM($,(#27),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('Layer1',$,(#43,#44),$);
#48=IFCPRESENTATIONLAYERASSIGNMENT('Layer2',$,(#43,#45),$);`);
    setMaterialColorInStore(mixed.editor, mixed.store, 40, '#abc');
    const reopenedMixed = (await open(mixed.save())).store;
    const [mixedRep] = appearance(reopenedMixed, 40).definition[2] as number[];
    const mixedItems = reopenedMixed.getEntity(mixedRep)!.attributes[3] as number[];
    expect(mixedItems).toHaveLength(4);
    expect(reopenedMixed.getEntity(47)!.attributes[2]).toEqual([mixedItems[0], mixedItems[1]]);
    expect(reopenedMixed.getEntity(48)!.attributes[2]).toEqual([mixedItems[0], mixedItems[2]]);
    for (const excluded of [mixedItems[3], 43, 44, 45, 46]) {
      expect(reopenedMixed.getEntity(47)!.attributes[2]).not.toContain(excluded);
      expect(reopenedMixed.getEntity(48)!.attributes[2]).not.toContain(excluded);
    }

    setMaterialColorInStore(mixed.editor, mixed.store, 40, '#123');
    const reopenedMixed2 = (await open(mixed.save())).store;
    const [mixedRep2] = appearance(reopenedMixed2, 40).definition[2] as number[];
    const mixedItems2 = reopenedMixed2.getEntity(mixedRep2)!.attributes[3] as number[];
    expect(mixedItems2).toHaveLength(4);
    for (const oldItem of mixedItems) expect(reopenedMixed2.getEntity(oldItem)).toBeNull();
    expect(reopenedMixed2.getEntity(47)!.attributes[2]).toEqual([mixedItems2[0], mixedItems2[1]]);
    expect(reopenedMixed2.getEntity(48)!.attributes[2]).toEqual([mixedItems2[0], mixedItems2[2]]);
  });

  it('#13360 round 2 finding 3 removes a detached style while keeping its id as a label', async () => {
    const { editor, store, save } = await fixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0f0');
    editor.setAttribute(25, 'Name', `#${surfaceStyleId}`);
    setMaterialColorInStore(editor, store, 20, '#00f');
    const reopened = (await open(save())).store;
    expect(reopened.getEntity(25)?.attributes[2]).toBe(`#${surfaceStyleId}`);
    expect(reopened.getEntity(surfaceStyleId)).toBeNull();
  });

  it('#13360 R1 / #15337 recolours a named Styles list without losing the curve style', async () => {
    const { editor, store, view, save } = await fixture('IFC4', `
#40=IFCCURVESTYLE('Replacement',$,$,#30,$);
#41=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#42));
#42=IFCSTYLEDITEM($,(#27,#28),'Tile');`);
    // Give Tile its own item so the named edit applies only to Brick.
    editor.setPositionalAttribute(23, 2, ['#41']);
    editor.setAttribute(25, 'Styles', '(#27,#40)');
    const before = save();
    expect((await open(before)).store.getEntity(25)?.attributes[1]).toEqual([27, 40]);
    recordCompoundMutation(view, draft => setMaterialColorInStore(new StoreEditor(store, draft), store, 20, '#0f0'));
    const edited = (await open(save())).store;
    expect(appearance(edited, 20).rgb).toEqual([0, 1, 0]);
    expect(appearance(edited, 20).styles).toContain(40);
    expect(appearance(edited, 20).styles).not.toContain(28);
    expect(appearance(edited, 21).styles).toEqual([27, 28]);
    undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected one compound recolour'); });
    expect(save()).toEqual(before);
  });

  it('#15337 refuses malformed named Styles with a warning and retains the source list', async () => {
    const { editor, store, view } = await fixture('IFC4');
    editor.setAttribute(25, 'Styles', '(#27,bad)');
    const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4' });
    expect(stats.warnings).toContainEqual(expect.stringMatching(/#25: attribute Styles not written .*reference list/));
    expect((await open(content)).store.getEntity(25)?.attributes[1]).toEqual([27, 28]);
  });

  it('save() stays byte-identical when the clock ticks between exports (b-1045)', async () => {
    const { save } = await fixture('IFC4');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-15T08:59:59.900Z'));
      const before = save();
      vi.setSystemTime(new Date('2026-12-15T09:00:00.100Z'));
      expect(save()).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#13360 round 2 finding R2 exposes plain material text and quotes STEP tokens on export', async () => {
    const { editor, view, save } = await fixture('IFC4');
    const { materialId } = addMaterialToStore(editor,
      { schema: 'IFC4', ownerHistoryId: null, lengthUnitScale: 1 },
      { Name: 'Concrete', Description: 'Cast in place', Category: '.stone.' });
    expect(view.getNewEntity(materialId)?.attributes.slice(0, 2)).toEqual(['Concrete', 'Cast in place']);
    expect((await open(save())).store.getEntity(materialId)?.attributes).toEqual(['Concrete', 'Cast in place', '.stone.']);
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

  it('#13360 review 5 preserves STEP-like material text after recolouring', async () => {
    const { editor, store, save } = await fixture('IFC4');
    const { materialId } = addMaterialToStore(editor,
      { schema: 'IFC4', ownerHistoryId: null, lengthUnitScale: 1 },
      { Name: '#9', Description: '$', Category: '#10' });
    setMaterialColorInStore(editor, store, materialId, '#f00');
    const reopened = (await open(save())).store;
    expect(reopened.getEntity(materialId)?.attributes).toEqual(['#9', '$', '#10']);
    expect(appearance(reopened, materialId).surface[0]).toBe('#9');
  });

  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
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

  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
    it.each(['source', 'created'])(`#13360 round 3 finding 1: ${schema} preserves %s rendering SELECTs`, async kind => {
      const { editor, store, save } = await glassFixture(schema);
      const factors = [1, 0.4, 0.25, 1, 0.8];
      const exponent = { typed: { type: 'IfcSpecularExponent', value: '5' } };
      if (kind === 'source') {
        factors.forEach((value, i) => editor.setPositionalAttribute(46, 2 + i, value));
        editor.setPositionalAttribute(46, 7, exponent);
      } else {
        const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, ...factors, exponent, '.GLASS.']);
        editor.setPositionalAttribute(45, 2, [`#${rendering.expressId}`]);
      }
      const selects = async () => appearance((await open(save())).store, 40).shading.attributes.slice(2, 8);
      const before = await selects();
      expect(before).toEqual([...factors.map(value => ['IFCNORMALISEDRATIOMEASURE', value]), ['IFCSPECULAREXPONENT', 5]]);
      setMaterialColorInStore(editor, store, 40, '#abc');
      expect(await selects()).toEqual(before);
    });

    it(`${schema} keeps Glass rendering, side and transparency unless alpha is explicit`, async () => {
      const { editor, store, save } = await glassFixture(schema);
      // #13360 review 4 checks every colour edit independently of alpha.
      for (const [color, transparency, channels] of [
        ['#abc', 0.7, [170, 187, 204]],
        ['#336699', 0.7, [51, 102, 153]],
        ['#ffffffcc', 0.2, [255, 255, 255]],
      ] as const) {
        const result = setMaterialColorInStore(editor, store, 40, color);
        const reopened = (await open(save())).store;
        const { shading, rgb } = appearance(reopened, 40);
        channels.forEach((channel, index) => expect(rgb[index]).toBeCloseTo(channel / 255, 6));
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

  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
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

  it('#13360 code review 2 loads material-color and group-graph without the export barrel or WASM', async () => {
    vi.resetModules();
    vi.doMock('@ifc-lite/export', () => { throw new Error('must not import @ifc-lite/export barrel'); });
    vi.doMock('@ifc-lite/geometry', () => { throw new Error('must not import @ifc-lite/geometry'); });
    vi.doMock('@ifc-lite/wasm', () => { throw new Error('must not import @ifc-lite/wasm'); });
    try {
      const [{ IfcParser }, { MutablePropertyView, StoreEditor }, { setMaterialColorInStore }, { GroupGraph }] = await Promise.all([
        import('@ifc-lite/parser'),
        import('@ifc-lite/mutations'),
        import('./material-color.js'),
        import('./group-graph.js'),
      ]);
      const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#9=IFCUNITASSIGNMENT((#10));
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCMATERIAL('Brick',$,$);
ENDSEC;
END-ISO-10303-21;`;
      const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
      const view = new MutablePropertyView(null, 'model');
      const editor = new StoreEditor(store, view);
      setMaterialColorInStore(editor, store, 20, '#0f0');
      const second = setMaterialColorInStore(editor, store, 20, '#00f');
      expect(editor.hasEntity(second.surfaceStyleId)).toBe(true);
      const graph = new GroupGraph(store, view);
      expect(graph.entities.has(20)).toBe(true);
    } finally {
      vi.doUnmock('@ifc-lite/export');
      vi.doUnmock('@ifc-lite/geometry');
      vi.doUnmock('@ifc-lite/wasm');
      vi.resetModules();
    }
  });

  it('#13360 code review 4 falls back when a retyped created rendering has unscannable authored args', async () => {
    const { editor, store, save } = await glassFixture('IFC4');
    const shading = editor.addEntity('IfcSurfaceStyleShading', ['#30', 0.7, '.0.']).expressId;
    editor.setEntityType(shading, 'IfcSurfaceStyleRendering');
    editor.setPositionalAttribute(45, 2, [`#${shading}`]);
    setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const { rgb, shading: exported } = appearance(reopened, 40);
    expect(exported.type).toBe('IFCSURFACESTYLERENDERING');
    expect(exported.attributes[1]).toBe(0.7);
    expect(rgb[0]).toBeCloseTo(170 / 255, 6);
  });

  it('#13360 review round 4 finding 3 preserves SELECTs and rejects bad Transparency on retyped created rendering', async () => {
    const { editor, store, save } = await glassFixture('IFC4');
    const shading = editor.addEntity('IfcSurfaceStyleShading', ['#30', 0.7, '.0.']).expressId;
    editor.setEntityType(shading, 'IfcSurfaceStyleRendering');
    editor.setPositionalAttribute(shading, 2, 1);
    editor.setPositionalAttribute(shading, 3, 0.4);
    editor.setPositionalAttribute(shading, 7, { typed: { type: 'IfcSpecularExponent', value: '5' } });
    editor.setAttribute(shading, 'Transparency', 'n/a');
    editor.setPositionalAttribute(45, 2, [`#${shading}`]);
    setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const { rgb, shading: exported } = appearance(reopened, 40);
    expect(exported.type).toBe('IFCSURFACESTYLERENDERING');
    expect(exported.attributes[1]).toBe(0.7);
    expect(exported.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 1]);
    expect(exported.attributes[3]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.4]);
    expect(exported.attributes[7]).toEqual(['IFCSPECULAREXPONENT', 5]);
    expect(rgb[0]).toBeCloseTo(170 / 255, 6);
  });

  it('#13360 review round 4 finding 3 does not crash cleanup when an unscannable created entity references a style', async () => {
    const { editor, store } = await fixture('IFC4');
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 20, '#0f0');
    const retyped = editor.addEntity('IfcSurfaceStyleShading', [`#${surfaceStyleId}`, 0.7, '.0.']).expressId;
    editor.setEntityType(retyped, 'IfcSurfaceStyleRendering');
    const broken = editor.addEntity('IfcStyledItem', [null, [`#${surfaceStyleId}`], '.0.']).expressId;
    editor.setPositionalAttribute(broken, 2, 'kept');
    setMaterialColorInStore(editor, store, 20, '#00f');
    expect(editor.hasEntity(surfaceStyleId)).toBe(true);
  });

  it('#13360 review round 4 finding 4a pads a truncated IfcSurfaceStyleRendering to 9 attributes', async () => {
    const { editor, store, save } = await glassFixture('IFC4');
    const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 0.5]).expressId;
    editor.setPositionalAttribute(45, 2, [`#${rendering}`]);
    setMaterialColorInStore(editor, store, 40, '#abc');
    const reopened = (await open(save())).store;
    const { shading } = appearance(reopened, 40);
    expect(shading.attributes).toHaveLength(9);
    expect(shading.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.5]);
    expect(shading.attributes.slice(3, 8)).toEqual([null, null, null, null, null]);
    expect(shading.attributes[8]).toBe('.NOTDEFINED.');
  });

  it('#13360 review round 4 finding 4b drops non-IfcColourRgb refs and bare slot-7 numbers in renderingSelect', async () => {
    // Author the malformed slot-7 bare number in source STEP directly: #14996 refuses invalid positional SELECT overrides on edit.
    const { editor, view, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Glass',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('Glazing',.POSITIVE.,(#46));
#46=IFCSURFACESTYLERENDERING(#30,0.7,#5,$,$,$,#30,5,.GLASS.);`);
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 40, '#abc');
    const [renderingRef] = view.getNewEntity(surfaceStyleId)!.attributes[2] as string[];
    const createdRendering = view.getNewEntity(Number(renderingRef.slice(1)))!;
    expect(createdRendering.attributes[2]).toBeNull();
    expect(createdRendering.attributes[6]).toBe('#30');
    expect(createdRendering.attributes[7]).toBeNull();
    const reopened = (await open(save())).store;
    const { shading } = appearance(reopened, 40);
    expect(shading.attributes[2]).toBeNull();
    expect(shading.attributes[6]).toBe(30);
    expect(shading.attributes[7]).toBeNull();
  });

  it('#13360 mutant M5a drops an IfcColourRgb reference in SpecularHighlight slot 7 (PRRT_kwDOQ3UF-87Dj5yS)', async () => {
    // Author the malformed slot-7 IfcColourRgb reference in source STEP directly and check the created overlay before StepExporter runs.
    const { editor, view, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Glass',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('Glazing',.POSITIVE.,(#46));
#46=IFCSURFACESTYLERENDERING(#30,0.7,IFCNORMALISEDRATIOMEASURE(0.8),$,$,$,#30,#47,.GLASS.);
#47=IFCCOLOURRGB($,0.2,0.4,0.6);`);
    const { surfaceStyleId } = setMaterialColorInStore(editor, store, 40, '#abc');
    const [renderingRef] = view.getNewEntity(surfaceStyleId)!.attributes[2] as string[];
    const createdRendering = view.getNewEntity(Number(renderingRef.slice(1)))!;
    expect(createdRendering.attributes[6]).toBe('#30');
    expect(createdRendering.attributes[7]).toBeNull();
    const reopened = (await open(save())).store;
    const { shading } = appearance(reopened, 40);
    expect(shading.attributes[6]).toBe(30);
    expect(shading.attributes[7]).toBeNull();
  });

  it('#14996 preserves original SpecularHighlight when a rejected bare number or ref edit targets slot 7', async () => {
    for (const bad of [9, '#30'] as const) {
      const { editor, store, save } = await glassFixture('IFC4');
      editor.setPositionalAttribute(46, 7, bad);
      const before = appearance((await open(save())).store, 40).shading.attributes[7];
      expect(before).toEqual(['IFCSPECULAREXPONENT', 5]);
      setMaterialColorInStore(editor, store, 40, '#abc');
      expect(appearance((await open(save())).store, 40).shading.attributes[7]).toEqual(['IFCSPECULAREXPONENT', 5]);
    }
  });

  it('#13360 code review round 6 finding 3 refuses an unwritable created rendering instead of losing SELECT factors', async () => {
    const { editor, store, view } = await glassFixture('IFC4');
    const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, null, null, null, null, null, '.0.']).expressId;
    editor.setAttribute(rendering, 'Transparency', '0.4');
    editor.setPositionalAttribute(45, 2, [`#${rendering}`]);
    const state = () => [
      view.getMutationRevision(), view.peekNextExpressId(),
      view.getMutationCount(), view.getNewEntityCount(),
    ];
    const before = state();
    expect(() => setMaterialColorInStore(editor, store, 40, '#abc')).toThrow(/invalid STEP argument list/);
    expect(state()).toEqual(before);
  });

  it('#13360 code review round 10 finding 1 succeeds recolouring another material when the model contains an unreadable renamed IfcStyledItem', async () => {
    const { editor, store, save } = await fixture('IFC4', [
      '#52=IFCSTYLEDITEM($,(#27),.0.);',
      "#53=IFCMATERIAL('Other',$,$);",
      '#54=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#55),#53);',
      "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#52));",
      "#56=IFCMATERIAL('Kept',$,$);",
      '#57=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#24),#56);',
    ].join('\n'));
    for (const id of [52, 54, 57]) editor.setAttribute(id, 'Name', 'Renamed');
    expect(applyStylesInStore(editor, store, [])).toEqual([]);
    setMaterialColorInStore(editor, store, 20, '#0f0');
    const reopened = (await open(save())).store;
    expect(appearance(reopened, 20).rgb).toEqual([0, 1, 0]);
    expect(appearance(reopened, 21).rgb).toEqual([1, 0, 0]);
    // The unreadable style #52 is withheld. It was the only item of #55, and #55 the only representation of #54 (#15065).
    for (const id of [52, 54, 55]) expect(reopened.getEntity(id), `#${id}`).toBeNull();
    expect(reopened.getEntity(53)?.attributes[0]).toBe('Other');
    // An unreadable definition that loses nothing stays as the file wrote it, without the rename.
    expect(reopened.getEntity(57)?.attributes[0]).toBe('.0.');
  });

  it('#13360 code review round 11 finding 1 refuses recolouring when the target definition or layer source record does not scan', async () => {
    for (const renameDef of [true, false]) {
      const { editor, store, view } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      if (renameDef) editor.setAttribute(54, 'Name', 'Renamed');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 53, '#0f0')).toThrow(/#54.*does not scan/);
      expect(state()).toEqual(before);
    }

    for (const renameLayer of [true, false]) {
      const { editor, store, view } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#45=IFCPRESENTATIONLAYERASSIGNMENT(.0.,$,(#42),$);',
      ].join('\n'));
      if (renameLayer) editor.setAttribute(45, 'Name', 'Renamed');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 40, '#0f0')).toThrow(/#45.*does not scan/);
      expect(state()).toEqual(before);
    }
  });

  it('#13360 review 4906664606 detects unreadable retyped source material definitions matching export', async () => {
    // Unreadable MDR retyped away: export drops the retype and keeps #54 as MDR,
    // so recolouring #53 must detect #54 and refuse before writing.
    {
      const { editor, store, view, save } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      editor.setEntityType(54, 'IfcProductDefinitionShape');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 53, '#0f0')).toThrow(/#54.*does not scan/);
      expect(state()).toEqual(before);

      // Export keeps a single MDR (#54) for #53; recolouring another material still works.
      setMaterialColorInStore(editor, store, 20, '#0f0');
      const reopened = (await open(save())).store;
      const defsFor53 = [...iterateEffectiveEntityIds(reopened, null, ['IfcMaterialDefinitionRepresentation'])]
        .filter(({ expressId }) => reopened.getEntity(expressId)?.attributes[3] === 53);
      expect(defsFor53.map(d => d.expressId)).toEqual([54]);
      expect(appearance(reopened, 20).rgb).toEqual([0, 1, 0]);
    }

    // Unreadable retyped-away MDR whose slot 2 is not a list still reports the scan error.
    {
      const { editor, store, view } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION($,$,.0.,#53);',
      ].join('\n'));
      editor.setEntityType(54, 'IfcProductDefinitionShape');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 53, '#0f0')).toThrow(/#54.*does not scan/);
      expect(state()).toEqual(before);
    }

    // Unreadable retyped-away MDR alongside another MDR triggers the multiple-definition error.
    {
      const { editor, store, view } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      editor.setEntityType(54, 'IfcProductDefinitionShape');
      editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, ['#24'], '#53']);
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 53, '#0f0')).toThrow(/multiple definition/);
      expect(state()).toEqual(before);
    }

    // Deleting an unreadable retyped-away MDR allows recolouring cleanly.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION(.0.,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      editor.setEntityType(54, 'IfcProductDefinitionShape');
      editor.removeEntity(54);
      const { definitionRepresentationId } = setMaterialColorInStore(editor, store, 53, '#0f0');
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(54)).toBeNull();
      expect(appearance(reopened, 53).rgb).toEqual([0, 1, 0]);
      const defsFor53 = [...iterateEffectiveEntityIds(reopened, null, ['IfcMaterialDefinitionRepresentation'])]
        .filter(({ expressId }) => reopened.getEntity(expressId)?.attributes[3] === 53);
      expect(defsFor53.map(d => d.expressId)).toEqual([definitionRepresentationId]);
    }

    // Readable MDR retyped away IS exported as the new type, so recolouring succeeds with a new MDR.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      editor.setEntityType(54, 'IfcProductDefinitionShape');
      const { definitionRepresentationId } = setMaterialColorInStore(editor, store, 53, '#0f0');
      expect(definitionRepresentationId).not.toBe(54);
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(54)?.type).toBe('IFCPRODUCTDEFINITIONSHAPE');
      expect(appearance(reopened, 53).rgb).toEqual([0, 1, 0]);
    }

    // Unreadable non-MDR source record retyped INTO MDR has its retype dropped on export,
    // so recolouring creates a new MDR and export keeps #54 as IfcProductDefinitionShape.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#54=IFCPRODUCTDEFINITIONSHAPE(.0.,$,(#55),#53);',
        "#55=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#25));",
      ].join('\n'));
      editor.setEntityType(54, 'IfcMaterialDefinitionRepresentation');
      const { definitionRepresentationId } = setMaterialColorInStore(editor, store, 53, '#0f0');
      expect(definitionRepresentationId).not.toBe(54);
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(54)?.type).toBe('IFCPRODUCTDEFINITIONSHAPE');
      expect(appearance(reopened, 53).rgb).toEqual([0, 1, 0]);
    }
  });

  it('#13360 Neon r6 item 1 aligns material definitions and presentation layers with exported retypes (PRRT_kwDOQ3UF-87Djzgm)', async () => {
    // (b) Unreadable non-MDR retyped INTO MDR is ignored by definitionsOf and exported as its source type.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#53=IFCMATERIAL('Other',$,$);",
        '#60=IFCRELASSOCIATESMATERIAL(.0.,$,$,#53,(#1),#53);',
      ].join('\n'));
      editor.setEntityType(60, 'IfcMaterialDefinitionRepresentation');
      const { definitionRepresentationId } = setMaterialColorInStore(editor, store, 53, '#0f0');
      expect(definitionRepresentationId).not.toBe(60);
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(60)?.type).toBe('IFCRELASSOCIATESMATERIAL');
      expect(appearance(reopened, 53).rgb).toEqual([0, 1, 0]);
    }

    // (c1) Unreadable presentation layer retyped away to IfcGroup still exports as a layer,
    // so recolouring a material whose representation it assigns must refuse before writing.
    {
      const { editor, store, view, save } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#46=IFCPRESENTATIONLAYERASSIGNMENT(.0.,$,(#42),$);',
      ].join('\n'));
      editor.setEntityType(46, 'IfcGroup');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 40, '#0f0')).toThrow(/#46.*does not scan/);
      expect(state()).toEqual(before);

      const reopened = (await open(save())).store;
      expect(reopened.getEntity(46)?.type).toBe('IFCPRESENTATIONLAYERASSIGNMENT');
      expect(reopened.getEntity(46)?.attributes[2]).toEqual([42]);
    }

    // (c2) Same for IfcPresentationLayerWithStyle retyped away to IfcGroup when its assigned item is replaced.
    {
      const { editor, store, view } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#46=IFCPRESENTATIONLAYERWITHSTYLE(.0.,$,(#43),$,.T.,.F.,.F.,(#28));',
      ].join('\n'));
      editor.setEntityType(46, 'IfcGroup');
      const state = () => [
        view.getMutationRevision(),
        view.peekNextExpressId(),
        view.getMutationCount(),
        view.getNewEntityCount(),
      ];
      const before = state();
      expect(() => setMaterialColorInStore(editor, store, 40, '#0f0')).toThrow(/#46.*does not scan/);
      expect(state()).toEqual(before);
    }

    // (c3) Unreadable presentation layer retyped away to IfcGroup referencing an unrelated item succeeds without touching #46.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#46=IFCPRESENTATIONLAYERASSIGNMENT(.0.,$,(#24),$);',
      ].join('\n'));
      editor.setEntityType(46, 'IfcGroup');
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(46)?.type).toBe('IFCPRESENTATIONLAYERASSIGNMENT');
      expect(reopened.getEntity(46)?.attributes[2]).toEqual([24]);
      expect(appearance(reopened, 40).rgb).toEqual([0, 1, 0]);
    }

    // (c4) Unreadable presentation layer retyped away to IfcGroup whose sole assigned rep was deleted is emptied & removed cleanly.
    {
      const { editor, store, save } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#44),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#46=IFCPRESENTATIONLAYERASSIGNMENT(.0.,$,(#44),$);',
      ].join('\n'));
      editor.setEntityType(46, 'IfcGroup');
      const res = setMaterialColorInStore(editor, store, 40, '#0f0');
      expect(res.removedSourceLayerIds).toEqual([46]);
      const reopened = (await open(save())).store;
      expect(reopened.getEntity(46)).toBeNull();
      expect(appearance(reopened, 40).rgb).toEqual([0, 1, 0]);
    }

    // (d) Unreadable non-layer source record retyped INTO IfcPresentationLayerAssignment / WithStyle is ignored.
    {
      const { editor, store, view, save } = await fixture('IFC4', [
        "#40=IFCMATERIAL('Mat',$,$);",
        '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
        "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
        '#43=IFCSTYLEDITEM($,(#27),$);',
        '#60=IFCGROUP(.0.,$,(#42),$);',
        '#61=IFCGROUP(.0.,$,(#43),$);',
      ].join('\n'));
      editor.setEntityType(60, 'IfcPresentationLayerAssignment');
      editor.setEntityType(61, 'IfcPresentationLayerWithStyle');
      setMaterialColorInStore(editor, store, 40, '#0f0');
      expect(view.getPositionalMutationsForEntity(60)).toBeNull();
      expect(view.getPositionalMutationsForEntity(61)).toBeNull();
      const reopened = (await open(save())).store;
      expect([
        ...iterateEffectiveEntityIds(reopened, null, ['IfcPresentationLayerAssignment', 'IfcPresentationLayerWithStyle']),
      ]).toHaveLength(0);
      expect(appearance(reopened, 40).rgb).toEqual([0, 1, 0]);
    }
  });

  it('#13360 code review round 12 finding 1 checks layer writability before any write in emitMaterialAppearance', async () => {
    const { editor, store, view } = await fixture('IFC4', [
      "#40=IFCMATERIAL('Mat',$,$);",
      '#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);',
      "#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));",
      '#43=IFCSTYLEDITEM($,(#27,#28),$);',
      '#45=IFCPRESENTATIONLAYERASSIGNMENT(.0.,$,(#42),$);',
    ].join('\n'));
    const nextId = view.peekNextExpressId();
    const revision = view.getMutationRevision();
    expect(() => emitMaterialAppearance(
      editor,
      store.schemaVersion,
      40,
      'Mat',
      { red: 0, green: 1, blue: 0 },
      7,
      { existing: { id: 41, representations: [42] }, read: createStyleEntityReader(store, editor, 'exported'), store },
    )).toThrow(/#45.*does not scan/);
    expect(view.getNewEntityCount()).toBe(0);
    expect(view.getNewEntities()).toHaveLength(0);
    expect(view.peekNextExpressId()).toBe(nextId);
    expect(view.getMutationCount()).toBe(0);
    expect(view.getMutationRevision()).toBe(revision);
    expect(view.getPositionalMutationsForEntity(41)).toBeNull();
    expect(view.getPositionalMutationsForEntity(45)).toBeNull();
  });

  it('#13360 review 4906208174, 4906226985 preserves surface styles across Body and Plan contexts', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#44),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#45));
#45=IFCSTYLEDITEM($,(#27),$);
#50=IFCMATERIAL('Other',$,$);
#51=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#44),#50);`);
    const first = setMaterialColorInStore(editor, store, 40, '#0f0');
    const reopened = (await open(save())).store;
    const mat40 = appearance(reopened, 40);
    const repIds = mat40.definition[2] as number[];
    expect(repIds).toHaveLength(2);
    expect(mat40.reps.map(rep => rep[0])).toEqual([7, 8]);
    expect(mat40.rgb).toEqual([0, 1, 0]);
    for (const repId of repIds) {
      const [itemId] = reopened.getEntity(repId)!.attributes[3] as number[];
      expect(reopened.getEntity(itemId)!.attributes[1]).toEqual([first.surfaceStyleId]);
    }
    const mat50 = appearance(reopened, 50);
    expect(mat50.definition[2]).toEqual([44]);
    expect(mat50.rgb).toEqual([1, 0, 0]);

    const second = setMaterialColorInStore(editor, store, 40, '#00f');
    const reopened2 = (await open(save())).store;
    const mat40Second = appearance(reopened2, 40);
    const repIds2 = mat40Second.definition[2] as number[];
    expect(repIds2).toHaveLength(2);
    expect(mat40Second.reps.map(rep => rep[0])).toEqual([7, 8]);
    expect(mat40Second.rgb).toEqual([0, 0, 1]);
    for (const oldRep of repIds) expect(reopened2.getEntity(oldRep)).toBeNull();
    for (const repId of repIds2) {
      const [itemId] = reopened2.getEntity(repId)!.attributes[3] as number[];
      expect(reopened2.getEntity(itemId)!.attributes[1]).toEqual([second.surfaceStyleId]);
    }
    expect(appearance(reopened2, 50).definition[2]).toEqual([44]);

    const deletedContext = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#44),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#45));
#45=IFCSTYLEDITEM($,(#27),$);`);
    deletedContext.editor.removeEntity(8);
    setMaterialColorInStore(deletedContext.editor, deletedContext.store, 40, '#0f0');
    const reopenedDeleted = (await open(deletedContext.save())).store;
    const coalesced = appearance(reopenedDeleted, 40);
    expect(coalesced.definition[2]).toHaveLength(1);
    expect(coalesced.reps.map(rep => rep[0])).toEqual([7]);
    expect(coalesced.rgb).toEqual([0, 1, 0]);
  });

  it('#13360 review 4906208174, 4906226985 emits one replacement representation per presentation-layer group', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#44),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#27),$);
#44=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#45));
#45=IFCSTYLEDITEM($,(#27),$);
#46=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer1',$,(#42),$);
#47=IFCPRESENTATIONLAYERASSIGNMENT('RepLayer2',$,(#44),$);
#48=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer1',$,(#43),$);
#49=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer2',$,(#45),$);`);
    setMaterialColorInStore(editor, store, 40, '#0f0');
    const reopened = (await open(save())).store;
    const mat = appearance(reopened, 40);
    expect(mat.rgb).toEqual([0, 1, 0]);
    const [rep1, rep2] = mat.definition[2] as number[];
    expect(mat.definition[2]).toHaveLength(2);
    expect(rep1).not.toBe(rep2);
    const items1 = reopened.getEntity(rep1)!.attributes[3] as number[];
    const items2 = reopened.getEntity(rep2)!.attributes[3] as number[];
    expect(items1).toHaveLength(1);
    expect(items2).toHaveLength(1);
    expect(reopened.getEntity(46)!.attributes[2]).toEqual([rep1]);
    expect(reopened.getEntity(47)!.attributes[2]).toEqual([rep2]);
    expect(reopened.getEntity(48)!.attributes[2]).toEqual(items1);
    expect(reopened.getEntity(49)!.attributes[2]).toEqual(items2);

    setMaterialColorInStore(editor, store, 40, '#00f');
    const reopened2 = (await open(save())).store;
    const mat2 = appearance(reopened2, 40);
    expect(mat2.rgb).toEqual([0, 0, 1]);
    const [rep1b, rep2b] = mat2.definition[2] as number[];
    expect(mat2.definition[2]).toHaveLength(2);
    expect(rep1b).not.toBe(rep2b);
    expect(reopened2.getEntity(rep1)).toBeNull();
    expect(reopened2.getEntity(rep2)).toBeNull();
    expect(reopened2.getEntity(items1[0])).toBeNull();
    expect(reopened2.getEntity(items2[0])).toBeNull();
    const items1b = reopened2.getEntity(rep1b)!.attributes[3] as number[];
    const items2b = reopened2.getEntity(rep2b)!.attributes[3] as number[];
    expect(reopened2.getEntity(46)!.attributes[2]).toEqual([rep1b]);
    expect(reopened2.getEntity(47)!.attributes[2]).toEqual([rep2b]);
    expect(reopened2.getEntity(48)!.attributes[2]).toEqual(items1b);
    expect(reopened2.getEntity(49)!.attributes[2]).toEqual(items2b);
  });

  it('#13360 review 4906226996 keeps Side on a lighting-only surface style and prefers a later shaded style', async () => {
    const litOnly = await fixture('IFC4', `
#40=IFCMATERIAL('Lit',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('Lit',.NEGATIVE.,(#46));
#46=IFCSURFACESTYLELIGHTING(#30,#30,#30,#30);`);
    setMaterialColorInStore(litOnly.editor, litOnly.store, 40, '#0f0');
    const reopenedLit = appearance((await open(litOnly.save())).store, 40);
    expect(reopenedLit.surface[1]).toBe('.NEGATIVE.');
    expect(reopenedLit.rgb).toEqual([0, 1, 0]);

    const litThenShaded = await fixture('IFC4', `
#40=IFCMATERIAL('LitAndShaded',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#45,#47),$);
#45=IFCSURFACESTYLE('Lit',.NEGATIVE.,(#46));
#46=IFCSURFACESTYLELIGHTING(#30,#30,#30,#30);
#47=IFCSURFACESTYLE('Shaded',.POSITIVE.,(#48));
#48=IFCSURFACESTYLESHADING(#30,0.7);`);
    setMaterialColorInStore(litThenShaded.editor, litThenShaded.store, 40, '#0f0');
    const reopenedBoth = appearance((await open(litThenShaded.save())).store, 40);
    expect(reopenedBoth.surface[1]).toBe('.POSITIVE.');
    expect(reopenedBoth.shading.attributes[1]).toBe(0.7);
  });

  it('#13360 code review round 15 finding 1 preserves distinct per-context surface appearances across Body and Plan', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#46),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('Body',.BOTH.,(#45));
#45=IFCSURFACESTYLESHADING(#30,0.5);
#46=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#47));
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCSURFACESTYLE('Plan',.POSITIVE.,(#49));
#49=IFCSURFACESTYLERENDERING(#30,0.,IFCNORMALISEDRATIOMEASURE(0.8),$,$,$,#30,IFCSPECULAREXPONENT(5.),.GLASS.);`);

    const readMaterialReps = (reopened: Awaited<ReturnType<typeof open>>['store']) => {
      const def = reopened.getEntity(41)!;
      const repIds = def.attributes[2] as number[];
      expect(repIds).toHaveLength(2);
      const reps = repIds.map(repId => {
        const rep = reopened.getEntity(repId)!;
        const itemIds = rep.attributes[3] as number[];
        expect(itemIds).toHaveLength(1);
        const item = reopened.getEntity(itemIds[0])!;
        const styleIds = item.attributes[1] as number[];
        expect(styleIds).toHaveLength(1);
        const styleId = styleIds[0];
        const style = reopened.getEntity(styleId)!;
        const elemIds = style.attributes[2] as number[];
        expect(elemIds).toHaveLength(1);
        const shading = reopened.getEntity(elemIds[0])!;
        const rgb = reopened.getEntity(Number(shading.attributes[0]))!.attributes.slice(1) as number[];
        return { repId, context: rep.attributes[0], itemId: itemIds[0], styleId, style, shading, rgb };
      });
      return { def, body: reps[0], plan: reps[1] };
    };

    const first = setMaterialColorInStore(editor, store, 40, '#0f0');
    const reopened1 = (await open(save())).store;
    const firstState = readMaterialReps(reopened1);
    expect(firstState.body.context).toBe(7);
    expect(firstState.plan.context).toBe(8);
    expect(firstState.body.styleId).toBe(first.surfaceStyleId);
    expect(firstState.plan.styleId).not.toBe(firstState.body.styleId);
    expect(firstState.body.style.attributes[1]).toBe('.BOTH.');
    expect(firstState.body.shading.type).toBe('IFCSURFACESTYLESHADING');
    expect(firstState.body.shading.attributes[1]).toBe(0.5);
    expect(firstState.body.rgb).toEqual([0, 1, 0]);
    expect(firstState.plan.style.attributes[1]).toBe('.POSITIVE.');
    expect(firstState.plan.shading.type).toBe('IFCSURFACESTYLERENDERING');
    expect(firstState.plan.shading.attributes[1]).toBe(0);
    expect(firstState.plan.shading.attributes.slice(2)).toEqual(store.getEntity(49)!.attributes.slice(2));
    expect(firstState.plan.rgb).toEqual([0, 1, 0]);

    setMaterialColorInStore(editor, store, 40, '#00f');
    const reopened2 = (await open(save())).store;
    for (const oldId of [firstState.body.repId, firstState.plan.repId, firstState.body.styleId, firstState.plan.styleId]) {
      expect(reopened2.getEntity(oldId)).toBeNull();
    }
    const secondState = readMaterialReps(reopened2);
    expect(secondState.body.context).toBe(7);
    expect(secondState.plan.context).toBe(8);
    expect(secondState.body.styleId).not.toBe(secondState.plan.styleId);
    expect(secondState.body.style.attributes[1]).toBe('.BOTH.');
    expect(secondState.body.shading.type).toBe('IFCSURFACESTYLESHADING');
    expect(secondState.body.shading.attributes[1]).toBe(0.5);
    expect(secondState.body.rgb).toEqual([0, 0, 1]);
    expect(secondState.plan.style.attributes[1]).toBe('.POSITIVE.');
    expect(secondState.plan.shading.type).toBe('IFCSURFACESTYLERENDERING');
    expect(secondState.plan.shading.attributes[1]).toBe(0);
    expect(secondState.plan.shading.attributes.slice(2)).toEqual(store.getEntity(49)!.attributes.slice(2));
    expect(secondState.plan.rgb).toEqual([0, 0, 1]);

    setMaterialColorInStore(editor, store, 40, { red: 0.2, green: 0.4, blue: 0.6, alpha: 0.75 });
    const reopened3 = (await open(save())).store;
    const thirdState = readMaterialReps(reopened3);
    expect(thirdState.body.style.attributes[1]).toBe('.BOTH.');
    expect(thirdState.body.shading.type).toBe('IFCSURFACESTYLESHADING');
    expect(thirdState.body.shading.attributes[1]).toBe(0.25);
    expect(thirdState.body.rgb).toEqual([0.2, 0.4, 0.6]);
    expect(thirdState.plan.style.attributes[1]).toBe('.POSITIVE.');
    expect(thirdState.plan.shading.type).toBe('IFCSURFACESTYLERENDERING');
    expect(thirdState.plan.shading.attributes[1]).toBe(0.25);
    expect(thirdState.plan.shading.attributes.slice(2)).toEqual(store.getEntity(49)!.attributes.slice(2));
    expect(thirdState.plan.rgb).toEqual([0.2, 0.4, 0.6]);
  });

  it('#13360 Neon r6 item 3 preserves distinct appearances when Body and Plan fallback share a context and layer set (PRRT_kwDOQ3UF-87Dj5yK)', async () => {
    const sharedLayerIface = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#46),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('Body',.BOTH.,(#45));
#45=IFCSURFACESTYLESHADING(#30,0.2);
#46=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#47));
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCSURFACESTYLE('Plan',.BOTH.,(#49));
#49=IFCSURFACESTYLESHADING(#30,0.7);
#50=IFCPRESENTATIONLAYERASSIGNMENT('SharedLayer',$,(#42,#46),$);`);
    sharedLayerIface.editor.removeEntity(8);
    setMaterialColorInStore(sharedLayerIface.editor, sharedLayerIface.store, 40, '#0f0');
    const reopened = (await open(sharedLayerIface.save())).store;
    const repIds = reopened.getEntity(41)!.attributes[2] as number[];
    expect(repIds).toHaveLength(2);
    const transparencies = repIds.map(repId => {
      const rep = reopened.getEntity(repId)!;
      expect(rep.attributes[0]).toBe(7);
      const item = reopened.getEntity((rep.attributes[3] as number[])[0])!;
      const style = reopened.getEntity((item.attributes[1] as number[])[0])!;
      const shading = reopened.getEntity((style.attributes[2] as number[])[0])!;
      return shading.attributes[1];
    });
    expect(transparencies).toEqual([0.2, 0.7]);
    expect(reopened.getEntity(50)!.attributes[2]).toEqual(repIds);

    // When explicit alpha makes the effective appearance identical, the fallback group still coalesces.
    const coalesced = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#46),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('Body',.BOTH.,(#45));
#45=IFCSURFACESTYLESHADING(#30,0.2);
#46=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#47));
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCSURFACESTYLE('Plan',.BOTH.,(#49));
#49=IFCSURFACESTYLESHADING(#30,0.7);
#50=IFCPRESENTATIONLAYERASSIGNMENT('SharedLayer',$,(#42,#46),$);`);
    coalesced.editor.removeEntity(8);
    setMaterialColorInStore(coalesced.editor, coalesced.store, 40, { red: 0, green: 1, blue: 0, alpha: 0.5 });
    const reopenedCoalesced = (await open(coalesced.save())).store;
    const coalescedReps = reopenedCoalesced.getEntity(41)!.attributes[2] as number[];
    expect(coalescedReps).toHaveLength(1);
    expect(reopenedCoalesced.getEntity(50)!.attributes[2]).toEqual(coalescedReps);
    expect(appearance(reopenedCoalesced, 40).shading.attributes[1]).toBe(0.5);
  });

  it('#13360 Neon r6 item 4 preserves distinct per-item appearance across layers and within one representation (PRRT_kwDOQ3UF-87Dj5yO)', async () => {
    const readRepItems = (reopened: Awaited<ReturnType<typeof open>>['store']) => {
      const repIds = reopened.getEntity(41)!.attributes[2] as number[];
      expect(repIds).toHaveLength(1);
      const itemIds = reopened.getEntity(repIds[0])!.attributes[3] as number[];
      return itemIds.map(itemId => {
        const styleRefIds = reopened.getEntity(itemId)!.attributes[1] as number[];
        expect(styleRefIds).toHaveLength(1);
        const styleId = reopened.schemaVersion === 'IFC2X3'
          ? (reopened.getEntity(styleRefIds[0])!.attributes[0] as number[])[0]
          : styleRefIds[0];
        const style = reopened.getEntity(styleId)!;
        const shading = reopened.getEntity((style.attributes[2] as number[])[0])!;
        const rgb = reopened.getEntity(Number(shading.attributes[0]))!.attributes.slice(1) as number[];
        return { itemId, styleId, side: style.attributes[1], shading, rgb };
      });
    };

    // Two styled items in one representation on distinct layers with distinct Side and transparency.
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('A',.BOTH.,(#46));
#46=IFCSURFACESTYLESHADING(#30,0.2);
#47=IFCSTYLEDITEM($,(#49),$);
#49=IFCSURFACESTYLE('B',.POSITIVE.,(#50));
#50=IFCSURFACESTYLESHADING(#30,0.7);
#51=IFCPRESENTATIONLAYERASSIGNMENT('LayerA',$,(#43),$);
#52=IFCPRESENTATIONLAYERASSIGNMENT('LayerB',$,(#47),$);`);
      const first = setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened1 = (await open(save())).store;
      const items1 = readRepItems(reopened1);
      expect(items1).toHaveLength(2);
      expect(items1[0].styleId).toBe(first.surfaceStyleId);
      expect(items1[0].side).toBe('.BOTH.');
      expect(items1[0].shading.attributes[1]).toBe(0.2);
      expect(items1[0].rgb).toEqual([0, 1, 0]);
      expect(items1[1].styleId).not.toBe(items1[0].styleId);
      expect(items1[1].side).toBe('.POSITIVE.');
      expect(items1[1].shading.attributes[1]).toBe(0.7);
      expect(items1[1].rgb).toEqual([0, 1, 0]);
      expect(reopened1.getEntity(51)!.attributes[2]).toEqual([items1[0].itemId]);
      expect(reopened1.getEntity(52)!.attributes[2]).toEqual([items1[1].itemId]);

      setMaterialColorInStore(editor, store, 40, '#00f');
      const reopened2 = (await open(save())).store;
      for (const item of items1) {
        expect(reopened2.getEntity(item.itemId)).toBeNull();
        expect(reopened2.getEntity(item.styleId)).toBeNull();
      }
      const items2 = readRepItems(reopened2);
      expect(items2).toHaveLength(2);
      expect(items2[0].side).toBe('.BOTH.');
      expect(items2[0].shading.attributes[1]).toBe(0.2);
      expect(items2[0].rgb).toEqual([0, 0, 1]);
      expect(items2[1].side).toBe('.POSITIVE.');
      expect(items2[1].shading.attributes[1]).toBe(0.7);
      expect(items2[1].rgb).toEqual([0, 0, 1]);
      expect(reopened2.getEntity(51)!.attributes[2]).toEqual([items2[0].itemId]);
      expect(reopened2.getEntity(52)!.attributes[2]).toEqual([items2[1].itemId]);
    }

    // Two styled items in one representation on the same (empty) layer set with distinct appearances stay separate.
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('A',.BOTH.,(#46));
#46=IFCSURFACESTYLESHADING(#30,0.2);
#47=IFCSTYLEDITEM($,(#49),$);
#49=IFCSURFACESTYLE('B',.POSITIVE.,(#50));
#50=IFCSURFACESTYLESHADING(#30,0.7);`);
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const items = readRepItems(reopened);
      expect(items).toHaveLength(2);
      expect(items.map(i => [i.side, i.shading.attributes[1]])).toEqual([
        ['.BOTH.', 0.2],
        ['.POSITIVE.', 0.7],
      ]);
    }

    // Two styled items on different layers with identical appearance keep separate items sharing one style.
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#43=IFCSTYLEDITEM($,(#45),$);
#45=IFCSURFACESTYLE('A',.POSITIVE.,(#46));
#46=IFCSURFACESTYLESHADING(#30,0.3);
#47=IFCSTYLEDITEM($,(#49),$);
#49=IFCSURFACESTYLE('B',.POSITIVE.,(#50));
#50=IFCSURFACESTYLESHADING(#30,0.3);
#51=IFCPRESENTATIONLAYERASSIGNMENT('LayerA',$,(#43),$);
#52=IFCPRESENTATIONLAYERASSIGNMENT('LayerB',$,(#47),$);`);
      const res = setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const items = readRepItems(reopened);
      expect(items).toHaveLength(2);
      expect(items[0].styleId).toBe(res.surfaceStyleId);
      expect(items[1].styleId).toBe(res.surfaceStyleId);
      expect(reopened.getEntity(51)!.attributes[2]).toEqual([items[0].itemId]);
      expect(reopened.getEntity(52)!.attributes[2]).toEqual([items[1].itemId]);
    }

    // Shading/rendering over lighting precedence runs within each styled item independently.
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#43=IFCSTYLEDITEM($,(#44,#45),$);
#44=IFCSURFACESTYLE('LitA',.NEGATIVE.,(#48));
#45=IFCSURFACESTYLE('ShadedA',.POSITIVE.,(#46));
#46=IFCSURFACESTYLESHADING(#30,0.2);
#47=IFCSTYLEDITEM($,(#49),$);
#48=IFCSURFACESTYLELIGHTING(#30,#30,#30,#30);
#49=IFCSURFACESTYLE('LitB',.NEGATIVE.,(#48));`);
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const items = readRepItems(reopened);
      expect(items).toHaveLength(2);
      expect(items[0].side).toBe('.POSITIVE.');
      expect(items[0].shading.attributes[1]).toBe(0.2);
      expect(items[1].side).toBe('.NEGATIVE.');
      expect(items[1].shading.attributes[1]).toBe(0);
    }

    // IFC2X3 multi-item representation across two presentation layers preserves both rendering appearances.
    {
      const { editor, store, save } = await fixture('IFC2X3', `
#40=IFCMATERIAL('Mat');
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCPRESENTATIONSTYLEASSIGNMENT((#45));
#45=IFCSURFACESTYLE('A',.BOTH.,(#46));
#46=IFCSURFACESTYLERENDERING(#30,0.2,$,$,$,$,$,$,.NOTDEFINED.);
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCPRESENTATIONSTYLEASSIGNMENT((#49));
#49=IFCSURFACESTYLE('B',.POSITIVE.,(#50));
#50=IFCSURFACESTYLERENDERING(#30,0.7,$,$,$,$,$,$,.NOTDEFINED.);
#51=IFCPRESENTATIONLAYERASSIGNMENT('LayerA',$,(#43),$);
#52=IFCPRESENTATIONLAYERASSIGNMENT('LayerB',$,(#47),$);`);
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const items = readRepItems(reopened);
      expect(items).toHaveLength(2);
      expect(items.map(i => [i.side, i.shading.attributes[1]])).toEqual([
        ['.BOTH.', 0.2],
        ['.POSITIVE.', 0.7],
      ]);
      expect(reopened.getEntity(51)!.attributes[2]).toEqual([items[0].itemId]);
      expect(reopened.getEntity(52)!.attributes[2]).toEqual([items[1].itemId]);
    }
  });

  it('#13360 Neon r6 item 5 ignores truncated source definitions with skipped out-of-range material slot edits (PRRT_kwDOQ3UF-87Dj5yV)', async () => {
    const { editor, store, save } = await fixture('IFC4', [
      "#40=IFCMATERIAL('Unstyled',$,$);",
      '#50=IFCMATERIALDEFINITIONREPRESENTATION($,$,());',
    ].join('\n'));
    editor.setPositionalAttribute(50, 3, '#20');
    setMaterialColorInStore(editor, store, 20, '#0f0');

    editor.setPositionalAttribute(50, 3, '#40');
    const created = setMaterialColorInStore(editor, store, 40, '#00f');
    expect(created.definitionRepresentationId).not.toBe(50);

    const reopened = (await open(save())).store;
    expect(reopened.getEntity(50)?.attributes).toEqual([null, null, []]);
    expect(appearance(reopened, 20).rgb).toEqual([0, 1, 0]);
    expect(appearance(reopened, 40).rgb).toEqual([0, 0, 1]);
  });

  it('#13360 Neon r6 item 6 mutant M4 distinguishes undefined lighting-only transparency from explicit null transparency', async () => {
    const { editor, store, save } = await fixture('IFC4', `
#8=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Model',*,*,*,*,#7,$,.PLAN_VIEW.,$);
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#47),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('LitOnly',.NEGATIVE.,(#45));
#45=IFCSURFACESTYLELIGHTING(#30,#30,#30,#30);
#47=IFCSTYLEDREPRESENTATION(#8,'Style','Material',(#48));
#48=IFCSTYLEDITEM($,(#49),$);
#49=IFCSURFACESTYLE('NullTrans',.NEGATIVE.,(#50));
#50=IFCSURFACESTYLESHADING(#30,$);`);
    setMaterialColorInStore(editor, store, 40, '#0f0');
    const reopened = (await open(save())).store;
    const repIds = reopened.getEntity(41)!.attributes[2] as number[];
    expect(repIds).toHaveLength(2);
    const styles = repIds.map(repId => {
      const itemId = (reopened.getEntity(repId)!.attributes[3] as number[])[0];
      const styleId = (reopened.getEntity(itemId)!.attributes[1] as number[])[0];
      const style = reopened.getEntity(styleId)!;
      const shading = reopened.getEntity((style.attributes[2] as number[])[0])!;
      return { styleId, side: style.attributes[1], transparency: shading.attributes[1] };
    });
    expect(styles[0].styleId).not.toBe(styles[1].styleId);
    expect(styles[0].side).toBe('.NEGATIVE.');
    expect(styles[1].side).toBe('.NEGATIVE.');
    expect(styles[0].transparency).toBe(0);
    expect(styles[1].transparency).toBeNull();
  });

  it('#13360 code review round 19 nit 1 copies a shared styled item once across replacement representations without duplicating layer membership', async () => {
    const readItemAppearance = (reopened: Awaited<ReturnType<typeof open>>['store'], itemId: number) => {
      const styleId = (reopened.getEntity(itemId)!.attributes[1] as number[])[0];
      const style = reopened.getEntity(styleId)!;
      const shading = reopened.getEntity((style.attributes[2] as number[])[0])!;
      return { styleId, side: style.attributes[1], transparency: shading.attributes[1] };
    };

    // Subcase A: detached shared item (#43) in rep A (#42) and rep B (#46)
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#46),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('X',.BOTH.,(#45));
#45=IFCSURFACESTYLESHADING(#30,0.2);
#46=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCSURFACESTYLE('Y',.POSITIVE.,(#49));
#49=IFCSURFACESTYLESHADING(#30,0.7);
#50=IFCPRESENTATIONLAYERASSIGNMENT('SharedRepLayer',$,(#42,#46),$);
#51=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer1',$,(#43),$);
#52=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer2',$,(#47),$);`);
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const repIds = reopened.getEntity(41)!.attributes[2] as number[];
      expect(repIds).toHaveLength(2);
      const [repA, repB] = repIds;
      const repAItems = reopened.getEntity(repA)!.attributes[3] as number[];
      const repBItems = reopened.getEntity(repB)!.attributes[3] as number[];
      expect(repAItems).toHaveLength(1);
      expect(repBItems).toHaveLength(2);
      const [c1] = repAItems;
      const [c1b, c2] = repBItems;
      expect(c1b).toBe(c1);
      expect(reopened.getEntity(50)!.attributes[2]).toEqual([repA, repB]);
      expect(reopened.getEntity(51)!.attributes[2]).toEqual([c1]);
      expect(reopened.getEntity(52)!.attributes[2]).toEqual([c2]);
      expect(readItemAppearance(reopened, c1)).toMatchObject({ side: '.BOTH.', transparency: 0.2 });
      expect(readItemAppearance(reopened, c2)).toMatchObject({ side: '.POSITIVE.', transparency: 0.7 });

      setMaterialColorInStore(editor, store, 40, '#00f');
      const reopened2 = (await open(save())).store;
      expect(reopened2.getEntity(repA)).toBeNull();
      expect(reopened2.getEntity(repB)).toBeNull();
      expect(reopened2.getEntity(c1)).toBeNull();
      expect(reopened2.getEntity(c2)).toBeNull();
      const repIds2 = reopened2.getEntity(41)!.attributes[2] as number[];
      expect(repIds2).toHaveLength(2);
      const repA2Items = reopened2.getEntity(repIds2[0])!.attributes[3] as number[];
      const repB2Items = reopened2.getEntity(repIds2[1])!.attributes[3] as number[];
      expect(repB2Items[0]).toBe(repA2Items[0]);
      expect(reopened2.getEntity(51)!.attributes[2]).toEqual([repA2Items[0]]);
    }

    // Subcase B: shared item also retained by a second material (#60) so original #43 is not detached
    {
      const { editor, store, save } = await fixture('IFC4', `
#40=IFCMATERIAL('Mat',$,$);
#41=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#42,#46),#40);
#42=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));
#43=IFCSTYLEDITEM($,(#44),$);
#44=IFCSURFACESTYLE('X',.BOTH.,(#45));
#45=IFCSURFACESTYLESHADING(#30,0.2);
#46=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43,#47));
#47=IFCSTYLEDITEM($,(#48),$);
#48=IFCSURFACESTYLE('Y',.POSITIVE.,(#49));
#49=IFCSURFACESTYLESHADING(#30,0.7);
#50=IFCPRESENTATIONLAYERASSIGNMENT('SharedRepLayer',$,(#42,#46),$);
#51=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer1',$,(#43),$);
#52=IFCPRESENTATIONLAYERASSIGNMENT('ItemLayer2',$,(#47),$);
#60=IFCMATERIAL('Other',$,$);
#61=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#62),#60);
#62=IFCSTYLEDREPRESENTATION(#7,'Style','Material',(#43));`);
      setMaterialColorInStore(editor, store, 40, '#0f0');
      const reopened = (await open(save())).store;
      const repIds = reopened.getEntity(41)!.attributes[2] as number[];
      expect(repIds).toHaveLength(2);
      const repAItems = reopened.getEntity(repIds[0])!.attributes[3] as number[];
      const repBItems = reopened.getEntity(repIds[1])!.attributes[3] as number[];
      expect(repBItems[0]).toBe(repAItems[0]);
      expect(reopened.getEntity(51)!.attributes[2]).toEqual([43, repAItems[0]]);
    }
  });
});

it('#13360 passes through non-string Description and Category in addMaterialToStore while keeping STEP-like strings literal', async () => {
  const { editor, view } = await fixture('IFC4');
  const input = JSON.parse('{"Name":"#9","Description":42,"Category":7}');
  const { materialId } = addMaterialToStore(editor,
    { schema: 'IFC4', ownerHistoryId: null, lengthUnitScale: 1 }, input);
  expect(view.getNewEntity(materialId)?.attributes).toEqual([stepString('#9'), 42, 7]);
});
