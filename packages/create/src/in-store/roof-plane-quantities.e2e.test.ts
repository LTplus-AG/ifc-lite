/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { generateIfcGuid } from '@ifc-lite/encoding';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, recordCompoundMutation, StoreEditor, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { addRoofToStore } from './roof.js';
import { addOpeningToStore } from './opening.js';
import { resolveHostAnchor } from './resolve-host.js';
import { editFootprintRoofInStore } from './roof-footprint.js';
import { AnchorEntityReader, resolveSpatialAnchor } from './resolve-anchor.js';
import { refId } from './host-geometry-frame.js';
import { deriveAuthoredBaseQuantities } from './base-quantities.js';
import { copyBatchInStore } from './copy-batch.js';
import { exportText, newStorey, parse } from './wall-join-mesh.oracle.js';

const D = Math.PI / 180;
const HIP = { Position: [0, 0, 3] as [number, number, number], Width: 10, Depth: 8, Thickness: .25, EdgeSlopes: Array(4).fill(30 * D) };

type Session = Awaited<ReturnType<typeof newStorey>>;
function parts(s: Pick<Session, 'store' | 'view'>, roof: number): number[] {
  const r = new AnchorEntityReader(s.store, s.view);
  const result: number[] = [];
  for (const id of r.ids('IFCRELAGGREGATES')) {
    const a = r.entity(id)!.attributes;
    if (refId(a[4]) === roof && Array.isArray(a[5])) result.push(...a[5].map(refId).filter((id): id is number => id !== null));
  }
  return result;
}
const quantities = (s: Session, id: number, name: string) => Object.fromEntries(
  s.view.getQuantitiesForEntity(id).find(set => set.name === name)?.quantities.map(q => [q.name, q.value]) ?? []);

async function session(schema: 'IFC4' | 'IFC2X3' | 'IFC4X3' = 'IFC4') {
  const s = await newStorey(schema);
  s.view.setQuantityExtractor((id, view, occurrence) => {
    const own = extractQuantitiesOnDemand(s.store, id);
    return own.length ? own : deriveAuthoredBaseQuantities(s.store, view, occurrence);
  });
  return s;
}

describe('standard footprint roof plane measurements (#9357)', () => {
  it.each(['IFC4', 'IFC2X3', 'IFC4X3'] as const)('%s: aggregated plane slabs own geometry, volume and typed pitch (#9357)', async schema => {
    const s = await session(schema);
    const roof = addRoofToStore(s.editor, s.anchor, HIP);
    const children = parts(s, roof.roofId);
    expect(children).toHaveLength(4);
    const reader = new AnchorEntityReader(s.store, s.view);
    expect(reader.entity(roof.roofId)!.attributes[6]).toBeNull();
    let volume = 0;
    for (const id of children) {
      const part = reader.entity(id)!;
      expect(part.type.toUpperCase()).toBe('IFCSLAB');
      expect(part.attributes[8]).toBe('.ROOF.');
      const placement = refId(part.attributes[5]);
      expect(placement).not.toBeNull();
      expect(refId(reader.entity(placement!)!.attributes[0])).toBe(roof.placementId);
      expect(refId(part.attributes[6])).not.toBeNull();
      const q = quantities(s, id, 'Qto_SlabBaseQuantities');
      expect(q.NetVolume).toBeGreaterThan(0);
      expect(q.GrossVolume).toBe(q.NetVolume);
      volume += q.NetVolume;
      expect(s.view.getPropertyValue(id, 'Pset_SlabCommon', 'PitchAngle')).toBeCloseTo(30 * D, 10);
    }
    expect(volume).toBeCloseTo(80 / Math.cos(30 * D) * .25, 7);
    expect(quantities(s, roof.roofId, 'Qto_RoofBaseQuantities')).toMatchObject({ ProjectedArea: 80 });
    const reopened = await parse(exportText(s));
    const reopenedIds = reopened.entityIndex.byType.get('IFCSLAB') ?? [];
    expect(reopenedIds).toHaveLength(4);
    const reopenedView = new MutablePropertyView(null, 'reopened');
    expect(parts({ store: reopened, view: reopenedView }, roof.roofId)).toEqual(children);
    let exportedVolume = 0;
    for (const id of reopenedIds) {
      const q = extractQuantitiesOnDemand(reopened, id).find(set => set.name === 'Qto_SlabBaseQuantities');
      exportedVolume += q?.quantities.find(q => q.name === 'NetVolume')?.value ?? NaN;
      const pitch = extractPropertiesOnDemand(reopened, id).find(set => set.name === 'Pset_SlabCommon')?.properties.find(p => p.name === 'PitchAngle');
      expect(pitch?.value).toBeCloseTo(30 * D, 10);
      expect(pitch?.dataType?.toUpperCase()).toBe('IFCPLANEANGLEMEASURE');
    }
    expect(exportedVolume).toBeCloseTo(volume, 7);
  });

  it('plane styles follow edge Tags when aggregate order changes, including export/reopen (#9357 review)', async () => {
    const s = await session(), { roofId } = addRoofToStore(s.editor, s.anchor, HIP);
    const reader = new AnchorEntityReader(s.store, s.view), ids = parts(s, roofId);
    for (const [i, id] of ids.entries()) {
      const shape = reader.entity(refId(reader.entity(id)!.attributes[6])!)!;
      const rep = reader.entity(refId((shape.attributes[2] as unknown[])[0])!)!;
      const solid = refId((rep.attributes[3] as unknown[])[0])!;
      const rgb = s.editor.addEntity('IfcColourRgb', [null, i/4, .5, 1]).expressId;
      const shading = s.editor.addEntity('IfcSurfaceStyleShading', [`#${rgb}`, 0]).expressId;
      const style = s.editor.addEntity('IfcSurfaceStyle', [`Edge ${i}`, '.BOTH.', [`#${shading}`]]).expressId;
      s.editor.addEntity('IfcStyledItem', [`#${solid}`, [`#${style}`], null]);
    }
    const edgeStyles = (model: Pick<Session, 'store' | 'view'>) => {
      const r = new AnchorEntityReader(model.store, model.view);
      const styled = new Map([...r.ids('IFCSTYLEDITEM')].map(id => {
        const a = r.entity(id)!.attributes; return [refId(a[0]), Array.isArray(a[1]) ? a[1].map(refId) : []] as const;
      }));
      return parts(model, roofId).map(id => {
        const a = r.entity(id)!.attributes, shape = r.entity(refId(a[6])!)!;
        const rep = r.entity(refId((shape.attributes[2] as unknown[])[0])!)!;
        return [Number(a[7]), styled.get(refId((rep.attributes[3] as unknown[])[0]))] as const;
      }).sort((a,b) => a[0]-b[0]);
    };
    const expected = edgeStyles(s);
    const rel = [...reader.ids('IFCRELAGGREGATES')].find(id => refId(reader.entity(id)!.attributes[4]) === roofId)!;
    s.editor.setPositionalAttribute(rel, 5, [...ids].reverse().map(id => `#${id}`));
    editFootprintRoofInStore(s.store, s.editor, roofId, { Thickness: .3 });
    expect(edgeStyles(s)).toEqual(expected);
    const store = await parse(exportText(s));
    expect(edgeStyles({ store, view: new MutablePropertyView(null, 'saved') })).toEqual(expected);
  });

  it('copy and repeated copy retain deleted saved plane and footprint properties (#9357 review)', async () => {
    const first = await session(), { roofId } = addRoofToStore(first.editor, first.anchor, HIP);
    first.view.setProperty(parts(first, roofId)[0], 'Pset_SlabCommon', 'IsExternal', true, PropertyValueType.Boolean);
    first.view.setProperty(roofId, 'IfcLite_RoofFootprint', 'ReviewNote', 'remove', PropertyValueType.Text);
    const store = await parse(exportText(first)), view = new MutablePropertyView(null, 'copy-properties');
    const editor = new StoreEditor(store, view), s = { ...first, store, view, editor };
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
    view.deleteProperty(parts(s, roofId)[0], 'Pset_SlabCommon', 'IsExternal');
    view.deleteProperty(roofId, 'IfcLite_RoofFootprint', 'ReviewNote');
    const copy = copyBatchInStore(store, editor, [roofId], [{ offset: [20,0,0] }])[0].copyId;
    const again = copyBatchInStore(store, editor, [copy], [{ offset: [20,0,0] }])[0].copyId;
    const copies = [copy, again];
    const saved = await parse(exportText(s));
    for (const id of copies) {
      const plane = parts({ store: saved, view: new MutablePropertyView(null, 'saved') }, id)[0];
      const sets = extractPropertiesOnDemand(saved, plane).filter(set => set.name === 'Pset_SlabCommon');
      expect(sets).toHaveLength(1);
      const props = sets[0].properties;
      expect(props.some(p => p.name === 'IsExternal')).toBe(false);
      expect(props.some(p => p.name === 'PitchAngle')).toBe(true);
      expect(extractPropertiesOnDemand(saved, id).find(set => set.name === 'IfcLite_RoofFootprint')!.properties.some(p => p.name === 'ReviewNote')).toBe(false);
    }
  });

  it('a rebuild replaces owned plane measurements, and Undo restores the original whole roof', async () => {
    const s = await session();
    const { roofId } = addRoofToStore(s.editor, s.anchor, HIP);
    const before = parts(s, roofId);
    expect(before).toHaveLength(4);
    recordCompoundMutation(s.view, view => editFootprintRoofInStore(s.store, new StoreEditor(s.store, view), roofId,
      { EdgeSlopes: [30 * D, 0, 30 * D, 0], Thickness: .4 }));
    expect(parts(s, roofId)).toHaveLength(2);
    const after = await parse(exportText(s));
    expect(after.entityIndex.byType.get('IFCSLAB')).toHaveLength(2);
    const sum = parts(s, roofId).reduce((v, id) => v + quantities(s, id, 'Qto_SlabBaseQuantities').NetVolume, 0);
    expect(sum).toBeCloseTo(80 / Math.cos(30 * D) * .4, 7);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('one compound roof edit expected'); });
    expect(parts(s, roofId)).toEqual(before);
    expect(parts(s, roofId).reduce((v, id) => v + quantities(s, id, 'Qto_SlabBaseQuantities').NetVolume, 0)).toBeCloseTo(80 / Math.cos(30 * D) * .25, 7);
  });

  it.each([false, true])('a later plane opening withholds uncut explicit net values without a roof rebuild (saved=%s, #9357 review)', async saved => {
    const first = await session(), { roofId } = addRoofToStore(first.editor, first.anchor, HIP);
    const store = saved ? await parse(exportText(first)) : first.store;
    const view = saved ? new MutablePropertyView(null, 'opening') : first.view;
    view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    const editor = new StoreEditor(store, view), s = { ...first, store, view, editor };
    const children = parts(s, roofId);
    expect(quantities(s, children[0], 'Qto_SlabBaseQuantities').NetVolume).toBeGreaterThan(0);
    const host = resolveHostAnchor(store, children[0], view);
    expect(host.roofId).toBe(roofId);
    recordCompoundMutation(view, draft => addOpeningToStore(new StoreEditor(store, draft), host,
      { Position: [5,1], Width: 1, Depth: 1, CutDepth: 6 }));
    expect(quantities(s, children[0], 'Qto_SlabBaseQuantities').NetVolume).toBeUndefined();
    expect(quantities(s, children[0], 'Qto_SlabBaseQuantities').NetArea).toBeUndefined();
    expect(quantities(s, roofId, 'Qto_RoofBaseQuantities').NetArea).toBeUndefined();
    const reopened = await parse(exportText(s));
    expect(extractQuantitiesOnDemand(reopened, children[0]).flatMap(set => set.quantities).some(q => q.name === 'NetVolume')).toBe(false);
    expect(quantities(s, children[1], 'Qto_SlabBaseQuantities').NetVolume).toBeGreaterThan(0);
    undoRecordedMutationOperations(view, 1, () => { throw new Error('one opening compound expected'); });
    expect(quantities(s, children[0], 'Qto_SlabBaseQuantities').NetVolume).toBeGreaterThan(0);
    expect(quantities(s, roofId, 'Qto_RoofBaseQuantities').NetArea).toBeGreaterThan(0);
  });

  it('a void on a geometric plane withholds that plane and the aggregate net values after rebuild/reopen (#9357 review)', async () => {
    const s = await session();
    const roof = addRoofToStore(s.editor, s.anchor, HIP);
    const children = parts(s, roof.roofId);
    const owner = s.anchor.ownerHistoryId === null ? null : `#${s.anchor.ownerHistoryId}`;
    const opening = s.editor.addEntity('IfcOpeningElement', [generateIfcGuid(), owner, 'Unmeasured plane opening',
      null, null, null, null, null, '.OPENING.']).expressId;
    s.editor.addEntity('IfcRelVoidsElement', [generateIfcGuid(), owner, null, null, `#${children[0]}`, `#${opening}`]);
    editFootprintRoofInStore(s.store, s.editor, roof.roofId, { Thickness: .3 });
    const reopened = await parse(exportText(s));
    const values = (id: number, name: string) => extractQuantitiesOnDemand(reopened, id).find(q => q.name === name)!.quantities;
    expect(values(roof.roofId, 'Qto_RoofBaseQuantities').find(q => q.name === 'NetArea')).toBeUndefined();
    const cut = values(children[0], 'Qto_SlabBaseQuantities');
    expect(cut.find(q => q.name === 'NetArea')).toBeUndefined();
    expect(cut.find(q => q.name === 'NetVolume')).toBeUndefined();
    expect(cut.find(q => q.name === 'GrossVolume')!.value).toBeGreaterThan(0);
    expect(values(children[1], 'Qto_SlabBaseQuantities').find(q => q.name === 'NetVolume')!.value).toBeGreaterThan(0);
  });

  it('declared millimetres, square centimetres, cubic millimetres and degrees survive export (#9357)', async () => {
    const initial = await session();
    const add = (type: string, attributes: Parameters<StoreEditor['addEntity']>[1]) => `#${initial.editor.addEntity(type, attributes).expressId}`;
    const length = add('IfcSIUnit', ['*', '.LENGTHUNIT.', '.MILLI.', '.METRE.']);
    const area = add('IfcSIUnit', ['*', '.AREAUNIT.', '.CENTI.', '.SQUARE_METRE.']);
    const volume = add('IfcSIUnit', ['*', '.VOLUMEUNIT.', '.MILLI.', '.CUBIC_METRE.']);
    const radians = add('IfcSIUnit', ['*', '.PLANEANGLEUNIT.', null, '.RADIAN.']);
    const dimensions = add('IfcDimensionalExponents', [0, 0, 0, 0, 0, 0, 0]);
    const conversion = add('IfcMeasureWithUnit', [{ typed: { type: 'IfcPlaneAngleMeasure', value: D } }, radians]);
    const degrees = add('IfcConversionBasedUnit', [dimensions, '.PLANEANGLEUNIT.', 'degree', conversion]);
    const reader = new AnchorEntityReader(initial.store, initial.view);
    const assignment = [...reader.ids('IFCUNITASSIGNMENT')][0];
    initial.editor.setPositionalAttribute(assignment, 0, [length, area, volume, degrees]);
    const store = await parse(exportText(initial));
    const view = new MutablePropertyView(null, 'units');
    const editor = new StoreEditor(store, view);
    const anchor = resolveSpatialAnchor(store, initial.storeyId, view);
    const roof = addRoofToStore(editor, anchor, HIP);
    const s = { ...initial, store, view, editor, anchor };
    const children = parts(s, roof.roofId);
    const expectedArea = 80 / Math.cos(30 * D);
    expect(children.reduce((sum, id) => sum + quantities(s, id, 'Qto_SlabBaseQuantities').GrossArea, 0)).toBeCloseTo(expectedArea * 1e4, 4);
    expect(children.reduce((sum, id) => sum + quantities(s, id, 'Qto_SlabBaseQuantities').GrossVolume, 0)).toBeCloseTo(expectedArea * .25 * 1e9, 0);
    for (const id of children) expect(view.getPropertyValue(id, 'Pset_SlabCommon', 'PitchAngle')).toBeCloseTo(30, 10);
    const reopened = await parse(exportText(s));
    expect(extractQuantitiesOnDemand(reopened, roof.roofId).find(set => set.name === 'Qto_RoofBaseQuantities')?.quantities.find(q => q.name === 'ProjectedArea')?.value).toBeCloseTo(80 * 1e4, 5);
    for (const id of reopened.entityIndex.byType.get('IFCSLAB') ?? []) {
      const pitch = extractPropertiesOnDemand(reopened, id).find(set => set.name === 'Pset_SlabCommon')?.properties.find(p => p.name === 'PitchAngle');
      expect(pitch?.value).toBeCloseTo(30, 10);
    }
  });

  it.each([false, true])('copy carries independently editable roof-plane measurements (reopened=%s, #9357)', async reopened => {
    let s = await session();
    const { roofId } = addRoofToStore(s.editor, s.anchor, HIP);
    if (reopened) {
      const store = await parse(exportText(s)), view = new MutablePropertyView(null, 'reopened');
      view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
      view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
      s = { ...s, store, view, editor: new StoreEditor(store, view) };
    }
    const original = parts(s, roofId);
    const [copy] = copyBatchInStore(s.store, s.editor, [roofId], [{ offset: [20, 0, 0] }]);
    const copied = parts(s, copy.copyId);
    expect(copied).toHaveLength(4);
    expect(copied.some(id => original.includes(id))).toBe(false);
    const volume = (ids: number[]) => ids.reduce((sum, id) => sum + quantities(s, id, 'Qto_SlabBaseQuantities').GrossVolume, 0);
    expect(volume(copied)).toBeCloseTo(80 / Math.cos(30 * D) * .25, 7);
    editFootprintRoofInStore(s.store, s.editor, copy.copyId, { EdgeSlopes: [30 * D, 0, 30 * D, 0], Thickness: .4 });
    expect(volume(original)).toBeCloseTo(80 / Math.cos(30 * D) * .25, 7);
    expect(volume(parts(s, copy.copyId))).toBeCloseTo(80 / Math.cos(30 * D) * .4, 7);
    const exported = await parse(exportText(s));
    expect(exported.entityIndex.byType.get('IFCSLAB')).toHaveLength(6);
    expect(exported.entityIndex.byType.get('IFCROOF')).toHaveLength(2);
  });

  it('a copied roof and its planes keep the own units of a saved area and pitch after another quantity of the set was edited (#14672)', async () => {
    const initial = await session(), { roofId } = addRoofToStore(initial.editor, initial.anchor, HIP);
    let areas = 0, pitches = 0;
    const text = exportText(initial)
      .replace(/(IFCQUANTITYAREA\('(?:GrossArea|ProjectedArea)',\$,)\$,[^,)]+/g, (_, head) => { areas++; return `${head}#900001,5000000.`; })
      .replace(/('PitchAngle',\$,IFCPLANEANGLEMEASURE\()[^)]+\),\$/g, (_, head) => { pitches++; return `${head}30.),#900005`; })
      // A DEGREE of another size: its name alone would lead to the standard one.
      .replace('DATA;\n', `DATA;
#900001=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#900002=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#900003=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#900004=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0175),#900003);
#900005=IFCCONVERSIONBASEDUNIT(#900002,.PLANEANGLEUNIT.,'DEGREE',#900004);
`);
    expect(areas).toBeGreaterThanOrEqual(5);
    expect(pitches).toBe(4);
    const store = await parse(text), view = new MutablePropertyView(null, 'own-units');
    view.setOnDemandExtractor(id => extractPropertiesOnDemand(store, id));
    view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    const editor = new StoreEditor(store, view), s = { ...initial, store, view, editor };
    view.setQuantity(parts(s, roofId)[0], 'Qto_SlabBaseQuantities', 'GrossVolume', 2, QuantityType.Volume);
    view.setQuantity(roofId, 'Qto_RoofBaseQuantities', 'Edited', 2, QuantityType.Count);
    const [copy] = copyBatchInStore(store, editor, [roofId], [{ offset: [20, 0, 0] }]);
    const copied = parts(s, copy.copyId), reopened = await parse(exportText(s));
    const saved = (id: number, set: string, name: string) => extractQuantitiesOnDemand(reopened, id).find(q => q.name === set)!.quantities.find(q => q.name === name);
    const own = { value: 5_000_000, explicitUnitSiScale: 1e-6 };
    expect(copied).toHaveLength(4);
    for (const id of [...parts(s, roofId), ...copied]) expect(saved(id, 'Qto_SlabBaseQuantities', 'GrossArea'), `#${id}`).toMatchObject(own);
    for (const id of [...parts(s, roofId), ...copied]) {
      const pitch = extractPropertiesOnDemand(reopened, id).find(set => set.name === 'Pset_SlabCommon')?.properties.find(p => p.name === 'PitchAngle');
      expect(pitch, `#${id}`).toMatchObject({ value: 30, unitSiScale: 0.0175 });
    }
    for (const id of [roofId, copy.copyId]) expect(saved(id, 'Qto_RoofBaseQuantities', 'ProjectedArea'), `#${id}`).toMatchObject(own);
    expect(saved(copied[0], 'Qto_SlabBaseQuantities', 'GrossVolume')?.value).toBe(2);
  });

  it('copy merges saved measurements with unrelated edits and explicit deletions when source extractors are empty (#9357 review)', async () => {
    const original = await session();
    const { roofId } = addRoofToStore(original.editor, original.anchor, HIP);
    const store = await parse(exportText(original)), view = new MutablePropertyView(null, 'no-extractors');
    const editor = new StoreEditor(store, view), source = { ...original, store, view, editor };
    const before = parts(source, roofId);
    const base = extractQuantitiesOnDemand(store, before[0]).find(set => set.name === 'Qto_SlabBaseQuantities')!;
    const gross = base.quantities.find(q => q.name === 'GrossVolume')!.value;
    view.setProperty(roofId, 'Review', 'Note', 'keep saved dimensions', PropertyValueType.Text);
    view.setProperty(before[0], 'Review', 'Note', 'keep saved measures', PropertyValueType.Text);
    view.setQuantity(before[0], 'Qto_SlabBaseQuantities', 'GrossVolume', gross * 2, base.quantities.find(q => q.name === 'GrossVolume')!.type);
    view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    view.deleteQuantity(before[0], 'Qto_SlabBaseQuantities', 'NetVolume');
    // Preserve a real deletion, then copy without a usable source extractor.
    view.setQuantityExtractor(() => []);
    const [copy] = copyBatchInStore(store, editor, [roofId], [{ offset: [20, 0, 0] }]);
    const copied = parts(source, copy.copyId);
    expect(quantities(source, copied[0], 'Qto_SlabBaseQuantities').GrossArea).toBeGreaterThan(0);
    expect(quantities(source, copied[0], 'Qto_SlabBaseQuantities').GrossVolume).toBeCloseTo(gross * 2, 8);
    expect(quantities(source, copied[0], 'Qto_SlabBaseQuantities').NetVolume).toBeUndefined();
    expect(view.getPropertyValue(copied[0], 'Pset_SlabCommon', 'PitchAngle')).toBeCloseTo(30 * D, 10);
    const exported = await parse(exportText(source));
    const copiedQuantities = extractQuantitiesOnDemand(exported, copied[0]).find(set => set.name === 'Qto_SlabBaseQuantities')!.quantities;
    expect(copiedQuantities.find(q => q.name === 'NetVolume')).toBeUndefined();
    expect(copiedQuantities.find(q => q.name === 'GrossArea')!.value).toBeGreaterThan(0);
    expect(copiedQuantities.find(q => q.name === 'GrossVolume')!.value).toBeCloseTo(gross * 2, 8);
    expect(() => editFootprintRoofInStore(store, editor, copy.copyId, { Thickness: .4 })).not.toThrow();
    const edited = await parse(exportText(source));
    const originalQuantities = extractQuantitiesOnDemand(edited, before[0]).find(set => set.name === 'Qto_SlabBaseQuantities')!.quantities;
    expect(originalQuantities.find(q => q.name === 'GrossVolume')!.value).toBeCloseTo(gross * 2, 8);
    expect(originalQuantities.find(q => q.name === 'NetVolume')).toBeUndefined();
  });

  it('a copied roof can be copied again after saved measurement definitions were trimmed (#9357 review)', async () => {
    const initial = await session();
    const { roofId } = addRoofToStore(initial.editor, initial.anchor, HIP);
    const store = await parse(exportText(initial)), view = new MutablePropertyView(null, 'repeat-copy');
    view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    const editor = new StoreEditor(store, view), s = { ...initial, store, view, editor };
    view.deleteQuantity(parts(s, roofId)[0], 'Qto_SlabBaseQuantities', 'NetVolume');
    const [first] = copyBatchInStore(store, editor, [roofId], [{ offset: [20, 0, 0] }]);
    const [second] = copyBatchInStore(store, editor, [first.copyId], [{ offset: [20, 0, 0] }]);
    const copied = parts(s, second.copyId);
    expect(copied).toHaveLength(4);
    expect(quantities(s, copied[0], 'Qto_SlabBaseQuantities').GrossVolume).toBeGreaterThan(0);
    const reopened = await parse(exportText(s));
    const q = extractQuantitiesOnDemand(reopened, copied[0]).find(set => set.name === 'Qto_SlabBaseQuantities')!.quantities;
    expect(q.find(q => q.name === 'NetVolume')).toBeUndefined();
    expect(q.find(q => q.name === 'GrossVolume')!.value).toBeGreaterThan(0);
  });

  it('copies preserve deleted gross quantities on both the roof and its plane parts through reopen (#9357 review)', async () => {
    const initial = await session();
    const { roofId } = addRoofToStore(initial.editor, initial.anchor, HIP);
    const store = await parse(exportText(initial)), view = new MutablePropertyView(null, 'gross-deletions');
    view.setQuantityExtractor(id => extractQuantitiesOnDemand(store, id));
    const editor = new StoreEditor(store, view), s = { ...initial, store, view, editor };
    view.deleteQuantity(roofId, 'Qto_RoofBaseQuantities', 'ProjectedArea');
    view.deleteQuantity(parts(s, roofId)[0], 'Qto_SlabBaseQuantities', 'GrossVolume');
    const [copy] = copyBatchInStore(store, editor, [roofId], [{ offset: [20, 0, 0] }]);
    const copied = parts(s, copy.copyId);
    const reopened = await parse(exportText(s));
    const q = (id: number, name: string) => extractQuantitiesOnDemand(reopened, id).find(set => set.name === name)!.quantities;
    expect(q(copy.copyId, 'Qto_RoofBaseQuantities').find(q => q.name === 'ProjectedArea')).toBeUndefined();
    expect(q(copied[0], 'Qto_SlabBaseQuantities').find(q => q.name === 'GrossVolume')).toBeUndefined();
    expect(q(copied[0], 'Qto_SlabBaseQuantities').find(q => q.name === 'NetVolume')!.value).toBeGreaterThan(0);
  });
});

const python = process.env.IFCOPENSHELL_PYTHON ?? 'python3';
const hasOracle = spawnSync(python, ['-c', 'import ifcopenshell, ifcopenshell.geom'], { encoding: 'utf8' }).status === 0;
// Three complete independent EXPRESS validations exceed Vitest's five-second default.
it.skipIf(!hasOracle)('IfcOpenShell validates all schema exports and independently meshes plane volumes (#9357; set IFCOPENSHELL_PYTHON)', async () => {
  for (const schema of ['IFC4', 'IFC2X3', 'IFC4X3'] as const) {
    const s = await session(schema);
    addRoofToStore(s.editor, s.anchor, HIP);
    const run = spawnSync(python, [fileURLToPath(new URL('./__test__/roof-plane-oracle.py', import.meta.url))],
      { input: exportText(s), encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr || run.stdout).toBe(0);
    expect(JSON.parse(run.stdout).planes).toBe(4);
  }
}, 30_000);
