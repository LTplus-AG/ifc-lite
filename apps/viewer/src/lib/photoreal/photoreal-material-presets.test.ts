/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { photorealPresetForNames, type PhotorealPresetId } from './photoreal-material-presets';
import { PHOTOREAL_EMISSION_LUMINANCE, photorealMaterialKey, photorealMaterialParams } from './photoreal-materials';
import { collectPhotorealScene, isFreshGroup } from './photoreal-scene';

describe('photorealPresetForNames (#12436)', () => {
  // Names copied from the ara3d fixtures (Revit, Archicad, a Dutch model) plus the traps around them.
  const cases: Array<[string, PhotorealPresetId | undefined]> = [
    ['Concrete - Cast In Situ', 'concrete'],
    ['Stahlbeton 65690', 'concrete'],
    ['Leichtbeton 102890359', 'concrete'],
    ['220 gewapend beton - prefab (01)', 'concrete'],
    ['Béton armé', 'concrete'],
    ['Glass', 'glass'],
    ['Glas - Sicherheitsverglasung', 'glass'],
    ['Isolierglas', 'glass'],
    ['Low emission glass', 'glass'],
    ['Metal - Aluminium', 'metal'],
    ['Metall - Edelstahl, poliert', 'metal'],
    ['Metaal - Aluminium', 'metal'],
    ['Steel clamp', 'metal'],
    ['Wood - Sheathing - plywood', 'timber'],
    ['305 loofhout (02)', 'timber'],
    ['Douglas Fir', 'timber'],
    ['Brettschichtholz', 'timber'],
    ['Masonry - Brick', 'brick'],
    ['Ziegel', 'brick'],
    ['Pool water', 'water'],
    ['LED panel', 'emissive'],
    ['Emissive', 'emissive'],
    ['Insulated Glazing Unit', 'glass'],
    ['Insulation glass', 'glass'],
    ['Isolatie glas', 'glass'],
    ['Double vitrage isolant', 'glass'],
    ['Fire resistant glass', 'glass'],
    ['Corrosion resistant steel', 'metal'],
    // No preset: insulation and boards that merely name another material, and lookalike words.
    ['99 Isolatie - Glaswol 70mm', undefined],
    ['Glass wool insulation', undefined],
    ['Wärmedämmung - weich', undefined],
    ['Water resistant plasterboard', undefined],
    ['Glass Fibre Reinforced Concrete', 'concrete'],
    ['Steel fibre reinforced concrete', 'concrete'],
    ['FOAMGLAS T4+', undefined],
    ['Fiberglass door', undefined],
    ['Fiberglas Tür', undefined],
    ['Wood fibre insulation board', undefined],
    ['Alu-kaschierte Dämmplatte', undefined],
    ['Aluminium faced PIR insulation', undefined],
    ['Alu-kaschierte Dämmplatten', undefined],
    ['Isolatieplaat aluminium', undefined],
    ['Hot water pipe insulation', undefined],
    ['GRP water tank', undefined],
    ['Vibration isolation steel', 'metal'],
    ['Isolierglas Wärmedämmung', 'glass'],
    ['Glas, Wärmedämmung Ug 0.6', 'glass'],
    ['Wärmedämmplatte Alu-kaschiert', undefined],
    ['Dämmstoffplatte Alu-kaschiert', undefined],
    ['Dämmmatten Alu', undefined],
    ['Schaumglas-Dämmplatte', undefined],
    ['Spouwisolatie aluminium', undefined],
    ['Isolierplatte Alu', undefined],
    ['Dammbalken Stahl', 'metal'],
    ['Dammbalkenverschluss Stahl', 'metal'],
    ['Dammkrone Beton', 'concrete'],
    ['Eiche, Dammarlack', 'timber'],
    ['Wärmedämmverbundsystem Alu', undefined],
    ['WAERMEDAEMMPUTZ ALU', undefined],
    ['Isolation thermique aluminium', undefined],
    ['Wärmeisolierung Alu', undefined],
    ['Glas-Faser Dämmplatte', undefined],
    ['Isolation valve - Brass', 'metal'],
    ['Isolation valves - Brass', 'metal'],
    ['Isolation mount - Steel', 'metal'],
    ['Valve insulation jacket aluminium', undefined],
    ['Rohrdämmung für Valve Alu', undefined],
    ['Warmedammung Alu', undefined],
    ['Schwingungs-Isolierung Stahl', 'metal'],
    ['Holzfaser Alu', 'metal'],
    ['Glasfaser Stahl', undefined],
    ['Dämmerungsschalter LED', 'emissive'],
    ['Schwingungsisolierung Stahl', 'metal'],
    ['Clamp', undefined],
    ['Plasterboard', undefined],
    ['Standard, extra solar gain (--50)', undefined],
    ['', undefined],
  ];
  for (const [name, want] of cases) it(`${JSON.stringify(name)} → ${want ?? 'none'}`, () => {
    assert.equal(photorealPresetForNames([name]), want);
  });

  it('reads the names in order and takes the first that matches', () => {
    assert.equal(photorealPresetForNames(['Concrete', 'Glass fibre reinforced concrete']), 'concrete');
    assert.equal(photorealPresetForNames([undefined, 'Paint', 'Glass']), 'glass');
    assert.equal(photorealPresetForNames([]), undefined);
  });

  it('lets mineral wool in any name cancel every preset, and other insulation all but glass', () => {
    assert.equal(photorealPresetForNames(['Glass', 'Glass wool insulation']), undefined);
    assert.equal(photorealPresetForNames(['Glass wool insulation', 'Glass']), undefined);
    assert.equal(photorealPresetForNames(['Metal', 'Steinwolle 100mm']), undefined);
    assert.equal(photorealPresetForNames(['Wood', 'Holzfaserdämmung']), undefined);
    assert.equal(photorealPresetForNames(['Insulation', 'Aluminium']), undefined);
    assert.equal(photorealPresetForNames(['Insulation', 'Glass']), 'glass');
  });

  it('lets a composite in any name rule out only the look of its fibres', () => {
    assert.equal(photorealPresetForNames(['Glass', 'Glass fibre board']), undefined);
    assert.equal(photorealPresetForNames(['Concrete', 'Fibre reinforced concrete C30/37']), 'concrete');
    assert.equal(photorealPresetForNames(['Fibre reinforced concrete C30/37']), 'concrete');
    assert.equal(photorealPresetForNames(['Wood fibre board']), 'timber');
  });
});

describe('photorealMaterialParams with presets (#12436)', () => {
  const grey = [0.5, 0.5, 0.5, 1] as const;

  it('makes an opaque glass-named surface thin-walled glass', () => {
    const params = photorealMaterialParams({ color: grey, preset: 'glass' });
    assert.equal(params.transmissionWeight, 1);
    assert.equal(params.geometryThinWalled, true);
    assert.equal(params.baseMetalness, 0);
    assert.equal(params.specularRoughness, 0.05);
    assert.equal(params.specularIor, 1.5);
  });

  it('gives water its own IOR', () => {
    const params = photorealMaterialParams({ color: grey, preset: 'water' });
    assert.equal(params.transmissionWeight, 1);
    assert.equal(params.specularIor, 1.33);
  });

  it('fills a metal finish but keeps each authored field', () => {
    assert.deepEqual(pick(photorealMaterialParams({ color: grey, preset: 'metal' })), { metal: 1, rough: 0.35, transmission: 0 });
    assert.deepEqual(pick(photorealMaterialParams({ color: grey, preset: 'metal', roughness: 0.2 })), { metal: 1, rough: 0.2, transmission: 0 });
    assert.deepEqual(pick(photorealMaterialParams({ color: grey, preset: 'metal', metallic: 0 })), { metal: 0, rough: 0.35, transmission: 0 });
  });

  it('keeps authored transparency as glass whatever the name says', () => {
    const params = photorealMaterialParams({ color: [0.5, 0.5, 0.5, 0.4], preset: 'metal' });
    assert.equal(params.transmissionWeight, 1);
    assert.equal(params.baseMetalness, 0);
    assert.equal(params.specularRoughness, 0.05);
  });

  it('does not make an authored metal transmissive because it is named glass', () => {
    const params = photorealMaterialParams({ color: grey, preset: 'glass', metallic: 1 });
    assert.deepEqual(pick(params), { metal: 1, rough: 0.9, transmission: 0 });
    assert.equal(params.specularIor, 1.5);
  });

  it('lights emissive surfaces in their own colour', () => {
    const params = photorealMaterialParams({ color: [1, 0.5, 0, 1], preset: 'emissive' });
    assert.equal(params.emissionLuminance, PHOTOREAL_EMISSION_LUMINANCE);
    assert.deepEqual(params.emissionColor, params.baseColor);
    assert.equal(photorealMaterialParams({ color: [1, 0.5, 0, 1] }).emissionLuminance, 0);
  });

  it('roughens the diffuse lobe of mineral presets only', () => {
    assert.equal(photorealMaterialParams({ color: grey, preset: 'concrete' }).baseDiffuseRoughness, 0.5);
    assert.equal(photorealMaterialParams({ color: grey, preset: 'brick' }).baseDiffuseRoughness, 0.6);
    assert.equal(photorealMaterialParams({ color: grey }).baseDiffuseRoughness, 0);
  });

  it('keys presets apart so they never share a merged group', () => {
    assert.notEqual(photorealMaterialKey({ color: grey, preset: 'metal' }), photorealMaterialKey({ color: grey }));
    assert.notEqual(photorealMaterialKey({ color: grey, preset: 'metal' }), photorealMaterialKey({ color: grey, preset: 'timber' }));
  });
});

describe('collectPhotorealScene material presets (#12436)', () => {
  const piece = (expressId: number, extra: Partial<MeshData> = {}): MeshData => ({
    expressId, color: [0.5, 0.5, 0.5, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    ...extra,
  });

  it('splits same-coloured pieces by preset and never asks about merged batches', () => {
    const asked: number[] = [];
    const presets = new Map<number, PhotorealPresetId>([[1, 'metal'], [2, 'concrete']]);
    const scene = collectPhotorealScene(
      { iterateMeshData: () => [piece(1), piece(2), piece(3, { entityIds: new Uint32Array([3, 3, 4]) })] },
      { materialPreset: (md) => { asked.push(md.expressId); return presets.get(md.expressId); } },
    );
    assert.deepEqual(asked, [1, 2]);
    assert.deepEqual(scene.groups.filter(isFreshGroup).map((group) => group.material.preset).sort(), ['concrete', 'metal', undefined]);
  });

  it('changes the scene signature when only the preset changes', () => {
    const source = { iterateMeshData: () => [piece(1)] };
    const plain = collectPhotorealScene(source, {}).signature;
    assert.equal(collectPhotorealScene(source, { materialPreset: () => undefined }).signature, plain);
    assert.notEqual(collectPhotorealScene(source, { materialPreset: () => 'metal' }).signature, plain);
  });
});

function pick(params: ReturnType<typeof photorealMaterialParams>) {
  return { metal: params.baseMetalness, rough: params.specularRoughness, transmission: params.transmissionWeight };
}
