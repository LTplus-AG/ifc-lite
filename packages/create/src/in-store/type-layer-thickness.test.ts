/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { IfcCreator } from '../index.js';
import { readFile } from 'node:fs/promises';
import { IfcParser, effectiveMetadataRecord, parseModel } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveAuthoringAnchor, readRelatedLists } from './resolve-relations.js';
import { addWallToStore } from './wall.js';
import { joinWallsInStore, resolveWallJoinAnchor } from './wall-join-edit.js';
import { generateSpacesFromWalls } from './generate-spaces.js';
import { roomChainInStore } from './room-store.js';
import { polygonArea } from './polygon-2d.js';
import { addElementTypeToStore, assignTypeInStore } from './element-type.js';
import { addMaterialLayerSetToStore, addMaterialLayerSetUsageToStore, assignMaterialInStore } from './material.js';
import { readWallMetres } from './wall-size-edit.js';
import { applyLayerThicknessInStore, takeLayerThicknessOutcome, typeOccurrencesInStore } from './type-layer-thickness.js';
import { previewTypeLayerImpact } from './type-layer-impact.js';
import { retargetInheritingLayerUsagesInStore, typeLayerScopeInStore } from './type-layer-inheritance.js';
import { addHostedElementInStore } from './hosted-element.js';

/** A 6 x 4 m room of four joined 0.2 m walls, two of them typed by one wall type, and its generated room. */
async function typedRoom(schema: 'IFC4' | 'IFC2X3' = 'IFC4', rewrite: (step: string) => string = step => step) {
  const c = new IfcCreator({ Schema: schema });
  const storey = c.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
  const { store } = await parseModel(new TextEncoder().encode(rewrite(c.toIfc().content)), { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const spatial = resolveSpatialAnchor(store, storey, view);
  const corners = [[0, 0], [6, 0], [6, 4], [0, 4]] as const;
  const walls = corners.map((p, i) => addWallToStore(editor, spatial, { Start: [p[0], p[1], 0], End: [...corners[(i + 1) % 4], 0], Thickness: .2, Height: 3 }).wallId);
  for (let i = 0; i < 4; i++) joinWallsInStore(editor, store, resolveWallJoinAnchor(store, view), walls[i], walls[(i + 1) % 4]);
  addHostedElementInStore(store, editor, walls[0], { kind: 'door', params: { Offset: 3, Width: .9, Height: 2.1 } });
  const room = generateSpacesFromWalls(editor, store, storey, {}, view).emitted[0].result.spaceId;
  const anchor = resolveAuthoringAnchor(store, view);
  const type = addElementTypeToStore(editor, anchor, { Type: 'IfcWallType', Name: 'WT' }).typeId;
  assignTypeInStore(editor, anchor, type, [walls[0], walls[1]], readRelatedLists(store, 'IfcRelDefinesByType', view));
  const target = { dataStore: store, view, editor };
  /** Give the type a fresh layer set of `thickness` and let its occurrences follow, as an Apply to Type does. */
  const layerType = (thickness: number) => {
    const set = addMaterialLayerSetToStore(editor, anchor, { MaterialLayers: [{ LayerThickness: thickness }] }).layerSetId;
    retargetInheritingLayerUsagesInStore(target, type, set);
    assignMaterialInStore(editor, anchor, set, [type], readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
    return applyLayerThicknessInStore(target, typeOccurrencesInStore(target, type));
  };
  const area = () => {
    const chain = roomChainInStore(store, editor, room);
    if (!chain.ok) throw new Error(chain.reason);
    return polygonArea(chain.chain.footprint);
  };
  const net = () => view.getQuantitiesForEntity(room).find(q => q.name === 'Qto_SpaceBaseQuantities')?.quantities.find(q => q.name === 'NetFloorArea')?.value;
  /** Place `layerSet` on a wall through its own usage, centred on its axis, as drawing with a layer default does. */
  const usageOn = (wall: number, layerSet: number, total: number) => {
    const usage = addMaterialLayerSetUsageToStore(editor, anchor, { ForLayerSet: layerSet, LayerSetDirection: 'AXIS2', OffsetFromReferenceLine: -total / 2 }).usageId;
    assignMaterialInStore(editor, anchor, usage, [wall], readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
    return usage;
  };
  return { store, view, editor, anchor, walls, room, type, target, layerType, usageOn, area, net };
}

describe('a layered type drives its occurrences, and what they bound follows (#9296 lane U3)', () => {
  it('re-sizes the typed walls, re-meshes the walls joined to them and refits the generated room in the same edit', async () => {
    const m = await typedRoom();
    expect(m.area()).toBeCloseTo(5.8 * 3.8, 6);
    const remesh = m.layerType(.3);
    expect(m.walls.map(id => readWallMetres(m.target, id)?.thickness)).toEqual([.3, .3, .2, .2]);
    // Inside the faces: 0.15 m off the typed south and east walls, 0.1 m off the plain ones.
    expect(m.area()).toBeCloseTo(5.75 * 3.75, 6);
    expect(m.net()).toBeCloseTo(5.75 * 3.75, 6);
    expect(new Set(remesh)).toEqual(new Set([...m.walls, m.room]));
    const outcome = takeLayerThicknessOutcome(m.editor);
    expect(new Set(outcome.remesh)).toEqual(new Set(remesh));
    expect([...outcome.resized].sort()).toEqual([m.walls[0], m.walls[1]].sort());
    expect(outcome.refused).toEqual([]);
    expect(takeLayerThicknessOutcome(m.editor).remesh, 'a take forgets what it returned').toEqual([]);
  });


  it('previews the same impact without applying it: who resizes, which joins, openings and rooms change, and by how much', async () => {
    const m = await typedRoom();
    const before = JSON.stringify(m.view.getNewEntities()), mutations = m.view.getMutations().length;
    const lease = m.view.prepareAtomic(() => undefined);
    const impact = previewTypeLayerImpact(m.target, m.type, .36);
    expect(() => lease.validate(), 'the preview never touches the live overlay or its allocator').not.toThrow();
    expect(JSON.stringify(m.view.getNewEntities())).toBe(before);
    expect(m.view.getMutations().length).toBe(mutations);
    expect(m.walls.map(id => readWallMetres(m.target, id)?.thickness)).toEqual([.2, .2, .2, .2]);
    expect(impact.occurrences.length).toBe(2);
    expect(impact.resized).toEqual([{ id: m.walls[0], from: .2, to: .36 }, { id: m.walls[1], from: .2, to: .36 }]);
    expect(impact.differing).toEqual([]);
    expect(impact.refused).toEqual([]);
    expect(new Set(impact.joined)).toEqual(new Set([m.walls[2], m.walls[3]]));
    expect(impact.openings.length, 'the door opening (cut 0.3 m deep) is re-cut through 0.36 m').toBe(1);
    expect(impact.rooms.map(r => r.id)).toEqual([m.room]);
    expect(impact.rooms[0].netFloorArea.before).toBeCloseTo(5.8 * 3.8, 6);
    expect(impact.rooms[0].netFloorArea.after).toBeCloseTo(5.72 * 3.72, 6);
    // Applying it changes exactly what the preview said.
    const applied = m.layerType(.36);
    expect(new Set(applied)).toEqual(new Set(impact.remesh));
    expect(m.net()).toBeCloseTo(impact.rooms[0].netFloorArea.after!, 9);
  });

  it('keeps a room in the project area unit through a new wall thickness, and previews it in m² (#14947)', async () => {
    const m = await typedRoom('IFC4', step => {
      const inSquareMillimetres = step.replace(/(IFCSIUNIT\(\*,\.AREAUNIT\.,)\$/, '$1.MILLI.');
      expect(inSquareMillimetres).not.toBe(step);
      return inSquareMillimetres;
    });
    expect(m.net()).toBeCloseTo(5.8 * 3.8 * 1e6, 3);
    const [room] = previewTypeLayerImpact(m.target, m.type, .3).rooms;
    expect(room.netFloorArea.before).toBeCloseTo(5.8 * 3.8, 6);
    expect(room.netFloorArea.after).toBeCloseTo(5.75 * 3.75, 6);
    m.layerType(.3);
    expect(m.net()).toBeCloseTo(5.75 * 3.75 * 1e6, 3);
  });

  it('counts an occurrence with its own material out of the preview', async () => {
    const m = await typedRoom();
    const anchor = resolveAuthoringAnchor(m.store, m.view);
    const own = addMaterialLayerSetToStore(m.editor, anchor, { MaterialLayers: [{ LayerThickness: .2 }] }).layerSetId;
    assignMaterialInStore(m.editor, anchor, own, [m.walls[1]], readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view));
    const impact = previewTypeLayerImpact(m.target, m.type, .3);
    expect(impact.differing).toEqual([m.walls[1]]);
    expect(impact.resized.map(r => r.id)).toEqual([m.walls[0]]);
    expect(() => previewTypeLayerImpact(m.target, m.type, 0)).toThrow(/positive/);
  });

  it('reaches a wall whose own usage places the type\'s set, and leaves one whose layers differ (#9296)', async () => {
    const m = await typedRoom();
    m.layerType(.2);
    const typeSet = typeLayerScopeInStore(m.target, m.type).layerSetId!;
    // walls[1] was drawn with the type while a layer default was active: its usage places the type's own set.
    const inherited = m.usageOn(m.walls[1], typeSet, .2);
    // walls[2] is typed too, but its usage places a set of its own.
    assignTypeInStore(m.editor, m.anchor, m.type, [m.walls[2]], readRelatedLists(m.store, 'IfcRelDefinesByType', m.view));
    const ownSet = addMaterialLayerSetToStore(m.editor, m.anchor, { MaterialLayers: [{ LayerThickness: .2 }] }).layerSetId;
    m.usageOn(m.walls[2], ownSet, .2);
    expect(typeLayerScopeInStore(m.target, m.type)).toEqual({ layerSetId: typeSet, inheriting: [m.walls[0], m.walls[1]], differing: [m.walls[2]] });
    const impact = previewTypeLayerImpact(m.target, m.type, .3);
    expect(impact.resized.map(r => r.id)).toEqual([m.walls[0], m.walls[1]]);
    expect(impact.differing).toEqual([m.walls[2]]);
    takeLayerThicknessOutcome(m.editor);
    m.layerType(.3);
    expect(m.walls.map(id => readWallMetres(m.target, id)?.thickness)).toEqual([.3, .3, .2, .2]);
    const usage = effectiveMetadataRecord(m.store, inherited, m.view)!.attributes;
    expect(usage[0], 'the usage now places the type\'s new set').toBe(typeLayerScopeInStore(m.target, m.type).layerSetId);
    expect(Number(usage[3]), 'and stays centred on the wall axis').toBeCloseTo(-.15, 9);
    expect(typeLayerScopeInStore(m.target, m.type).inheriting).toEqual([m.walls[0], m.walls[1]]);
    expect(takeLayerThicknessOutcome(m.editor).refused).toEqual([]);
  });

  it('a usage the type\'s wall shares with an untyped wall is split: the preview and the edit both move only the typed one (#9296)', async () => {
    const m = await typedRoom();
    m.layerType(.2);
    const typeSet = typeLayerScopeInStore(m.target, m.type).layerSetId!;
    // walls[1] (typed) and walls[2] (untyped) are placed by ONE usage of the type's set.
    const shared = m.usageOn(m.walls[1], typeSet, .2);
    assignMaterialInStore(m.editor, m.anchor, shared, [m.walls[1], m.walls[2]], readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view));
    expect(typeLayerScopeInStore(m.target, m.type).inheriting).toEqual([m.walls[0], m.walls[1]]);
    const planned = previewTypeLayerImpact(m.target, m.type, .3).resized.map(r => r.id);
    takeLayerThicknessOutcome(m.editor);
    m.layerType(.3);
    const applied = takeLayerThicknessOutcome(m.editor);
    expect(applied.resized, 'what was planned is what is applied').toEqual(planned);
    expect(applied.refused).toEqual([]);
    expect(m.walls.map(id => readWallMetres(m.target, id)?.thickness)).toEqual([.3, .3, .2, .2]);
    const newSet = typeLayerScopeInStore(m.target, m.type).layerSetId!;
    const own = (wall: number) => readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view).find(rel => rel.relatedIds.includes(wall))!.relatingId!;
    expect(effectiveMetadataRecord(m.store, own(m.walls[1]), m.view)!.attributes[0], 'the typed wall has a usage of its own on the new set').toBe(newSet);
    expect(own(m.walls[2]), 'the untyped wall keeps the shared usage').toBe(shared);
    expect(effectiveMetadataRecord(m.store, shared, m.view)!.attributes[0], 'on the old set').toBe(typeSet);
  });

  it('a lone occurrence that cannot follow is reported once, in the preview and in the edit (#9296)', async () => {
    const bytes = await readFile(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
    const target = { dataStore: store, view, editor };
    // The sample's WAL100 types one wall, #1222, whose body is an arbitrary outline it cannot resize.
    expect(typeOccurrencesInStore(target, 388)).toEqual([1222]);
    expect(previewTypeLayerImpact(target, 388, .25).refused.map(r => r.id)).toEqual([1222]);
    const anchor = resolveAuthoringAnchor(store, view);
    const set = addMaterialLayerSetToStore(editor, anchor, { MaterialLayers: [{ LayerThickness: .25 }] }).layerSetId;
    assignMaterialInStore(editor, anchor, set, [388], readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
    applyLayerThicknessInStore(target, [1222]);
    expect(takeLayerThicknessOutcome(editor).refused.map(r => r.id)).toEqual([1222]);
  });

  it('a usage offset it cannot read as a number is kept as it is, re-pointed in place or split (#9296)', async () => {
    const m = await typedRoom();
    m.layerType(.2);
    const typeSet = typeLayerScopeInStore(m.target, m.type).layerSetId!;
    // walls[0]'s own usage, and one walls[1] shares with the untyped walls[2]; both offsets in a shape the reader does not parse as a number.
    const alone = m.usageOn(m.walls[0], typeSet, .2);
    const shared = m.usageOn(m.walls[1], typeSet, .2);
    assignMaterialInStore(m.editor, m.anchor, shared, [m.walls[1], m.walls[2]], readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view));
    for (const usage of [alone, shared]) m.editor.setPositionalAttribute(usage, 3, 'IFCLENGTHMEASURE(-0.1)');
    m.layerType(.3);
    const offset = (usage: number) => effectiveMetadataRecord(m.store, usage, m.view)!.attributes[3];
    expect(offset(alone), 'the re-pointed usage keeps its offset').toBe('IFCLENGTHMEASURE(-0.1)');
    const own = readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view).find(rel => rel.relatedIds.includes(m.walls[1]))!.relatingId!;
    expect(own).not.toBe(shared);
    expect(offset(own), 'the split usage carries the original offset').toBe('IFCLENGTHMEASURE(-0.1)');
    expect(offset(shared), 'the shared usage keeps it too').toBe('IFCLENGTHMEASURE(-0.1)');
  });

  for (const schema of ['IFC4', 'IFC2X3'] as const) {
    it(`a split usage carries the original ReferenceExtent where ${schema} has one (#9296)`, async () => {
      const m = await typedRoom(schema);
      m.layerType(.2);
      const typeSet = typeLayerScopeInStore(m.target, m.type).layerSetId!;
      const shared = addMaterialLayerSetUsageToStore(m.editor, m.anchor, {
        ForLayerSet: typeSet, LayerSetDirection: 'AXIS2', OffsetFromReferenceLine: -.1,
        ...(schema === 'IFC4' ? { ReferenceExtent: 2.5 } : {}),
      }).usageId;
      assignMaterialInStore(m.editor, m.anchor, shared, [m.walls[1], m.walls[2]], readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view));
      m.layerType(.3);
      const own = readRelatedLists(m.store, 'IfcRelAssociatesMaterial', m.view).find(rel => rel.relatedIds.includes(m.walls[1]))!.relatingId!;
      expect(own).not.toBe(shared);
      const attrs = (id: number) => effectiveMetadataRecord(m.store, id, m.view)!.attributes;
      expect(attrs(own).length, 'the schema\'s own IfcMaterialLayerSetUsage layout').toBe(attrs(shared).length);
      if (schema === 'IFC4') expect(attrs(own)[4], 'the split usage keeps ReferenceExtent').toBe(attrs(shared)[4]);
      else expect(attrs(own)[4], 'IFC2X3 has no ReferenceExtent slot').toBeUndefined();
    });
  }
});
