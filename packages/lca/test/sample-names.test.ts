/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Authored names from apps/viewer/public/samples (building-architecture.ifc,
 * infra-bridge.ifc) that the lexical matcher used to assign wrong (#13669),
 * and the masonry and binder names around them (#13691). The fixture holds
 * KBOB codes and names only, with invented factors.
 */

import { describe, expect, it } from 'vitest';
import { lexicalMatcher, matchMaterials, parseDataset, type Matcher } from '../src/index.js';
import { admissible, lexicalMatch } from '../src/match.js';
import { readJson } from './helpers.js';
import { allowedChange, assignedAll, SWEEP_NAMES } from './sample-names.sweep.js';

const dataset = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const assigned = async (names: readonly string[]) => Object.fromEntries(await assignedAll(matchMaterials, dataset, names));
const all = (names: readonly string[], code: string | null) => Object.fromEntries(names.map((n) => [n, code]));

describe('sample material names (#13669, #13691)', () => {
  it('reads sand-lime masonry units as Kalksandstein, not Sand', async () => {
    const units = ['stone_sand-lime', 'Sand-lime brick', 'Sand lime bricks', 'Sandlime block', 'Sand lime masonry', 'Sand lime stones', 'Sand-lime brickwork', 'Calcium silicate brick'];
    expect(await assigned(units)).toEqual(all(units, '02.002'));
    // Whole words: limestone is no sand-lime.
    expect(await assigned(['Sand limestone'])).not.toEqual({ 'Sand limestone': '02.002' });
  });

  it('leaves a slab with a conflicting thickness unassigned (#13751)', async () => {
    const unresolved = [
      'Granite slab 150 mm', 'Granite slab 20 mm', 'Granitplatte 2 m',
      'Granitplatte 2 m x 3 m, d=30 mm', 'Granitplatte ep 3 cm',
    ];
    expect(await assigned(unresolved)).toEqual(all(unresolved, null));
    const compatible = [
      'Granite slab 15 mm', 'Granite slab 1,5 cm', 'Granitplatte 60 cm x 60 cm', 'Granitplatte Breite 60 cm',
    ];
    expect(await assigned(compatible)).toEqual(all(compatible, '11.015'));
  });

  it('keeps a sole slab length beside detached bare numbers without inferring a chain axis (#13751)', async () => {
    const conflicts = ['Granitplatte 30 mm 175', 'Granitplatte 175 30 mm', 'Granitplatte 30 mm, 175'];
    const compatible = ['Granitplatte 15 mm 175', 'Granitplatte 175 15 mm', 'Granitplatte 175',
      'Granitplatte 30 mm 175 mm', 'Granitplatte 30 x 175 mm', 'Granitplatte 30 mm x 175'];
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('ignores slab level metadata and retains measurements in separate clauses (#13751)', async () => {
    const conflicts = ['Granite slab 150 mm:Level 2', 'Granite slab 150 mm:123456', 'Granite slab:Level 2:150 mm'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    const compatible = ['Granite slab 15 mm:Level 2', 'Granite slab:150 mm:Level 2:60 cm', 'Granitplatte 2 × 3 m:Level 2'];
    expect(await assigned(compatible)).toEqual(all(compatible, '11.015'));
  });

  it('keeps a label connected across metadata while retaining the clause boundary (#13751)', async () => {
    const conflicts = [
      'Granitplatte 2 m x 3 m, Dicke:Level 2:30 mm',
      'Granitplatte 2 m x 3 m, Dicke:Level 2:OG:30 mm',
      'Granitplatte 2 m x 3 m, Dicke:Level 2:15',
    ];
    const compatible = ['Granitplatte 2 m x 3 m, Dicke:Level 2:15 mm', 'Granitplatte Breite:Level 2:60 cm',
      'Granite slab 2 m x 3 m x 30 mm:Level 2:thick'];
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('reads a trailing thickness label alongside slab dimensions (#13751)', async () => {
    const conflicts = ['Granitplatte 2 × 3 m, 30 mm dick', 'Granitplatte 2 m x 3 m, Dicke 30 mm'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    const compatible = ['Granitplatte 2 × 3 m, 15 mm dick', 'Granitplatte 2 m x 3 m, Dicke 15 mm'];
    expect(await assigned(compatible)).toEqual(all(compatible, '11.015'));
  });

  it('keeps colon-separated slab measurements attached to their labels (#13751)', async () => {
    const conflicts = [
      'Granite slab 2 m x 3 m, thickness:30 mm',
      'Granite slab 2 m x 3 m, thickness=30 mm',
      'Granite slab ohne Mörtel:thickness:30 mm',
    ];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    expect(await assigned(['Granite slab 2 m x 3 m, thickness:15 mm'])).toEqual({ 'Granite slab 2 m x 3 m, thickness:15 mm': '11.015' });
  });

  it('recognizes a colon-separated slab width as a separate dimension (#13751)', async () => {
    expect(await assigned(['Granitplatte Breite:60 cm'])).toEqual({ 'Granitplatte Breite:60 cm': '11.015' });
  });

  it('leaves lone width, length and height adjectives outside thickness matching (#13751)', async () => {
    const measurements = ['wide', 'long', 'high'].flatMap((word) => [
      `Granite slab 600 mm ${word}`, `Granite slab >600 mm ${word}`,
    ]);
    expect(await assigned(measurements)).toEqual(all(measurements, '11.015'));
  });

  it('keeps a slab measurement when its name also contains fire-class digits (#13751)', async () => {
    const conflicts = ['Granite slab 150 mm B-s1, d0', 'Granite slab 150 mm A2-s1,d0', 'Granite slab 150 mm'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    expect(await assigned(['Granite slab 15 mm B-s1, d0'])).toEqual({ 'Granite slab 15 mm B-s1, d0': '11.015' });
  });

  it('keeps a lone slab measurement alongside a type number (#13751)', async () => {
    const conflicts = ['Granite slab 150 mm type 1', 'Granite slab type 30 ± 15 mm', 'Granite slab type 30 mm ± 15'];
    const compatible = ['Granite slab 15 mm type 1', 'Granite slab type 15 ± 1 mm', 'Granite slab type 15 mm ± 1'];
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('keeps a slab measurement alongside an authored type mark (#13751)', async () => {
    const conflicts = ['Granite slab 150 mm T-01', 'Granite slab T-30 mm', 'Granite slab T-30 MM', 'Granite slab T-30 ± 1 mm'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    expect(await assigned(['Granite slab 15 mm T-01'])).toEqual({ 'Granite slab 15 mm T-01': '11.015' });
  });

  it('reads trailing French slab thickness after either apostrophe (#13751)', async () => {
    const conflicts = ["Dalle en pierre naturelle 2 m x 3 m, 30 mm d'épaisseur", 'Dalle en pierre naturelle 2 m x 3 m, 30 mm d’épaisseur'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    const compatible = ["Dalle en pierre naturelle 2 m x 3 m, 15 mm d'épaisseur", 'Dalle en pierre naturelle 2 m x 3 m, 15 mm d’épaisseur'];
    expect(await assigned(compatible)).toEqual(all(compatible, '11.015'));
  });

  it('ranks an authored slab chain without guessing its thickness axis (#13751)', async () => {
    const chains = ['Granite slab 600 x 600 x 150 mm', 'Granite slab 600 x 600 x 150 mm B-s1, d0', 'Granite slab type 600 x 600 x 150 mm'];
    expect(await assigned(chains)).toEqual(all(chains, '11.015'));
    const labelled = ['Granite slab 600 x 600 x 150 mm thick'];
    expect(await assigned(labelled)).toEqual(all(labelled, null));
  });

  it('keeps slab thickness alongside piece counts and reads a labelled axis with a shared unit (#13751)', async () => {
    const names = (thickness: number) => [
      `Granitplatte ${thickness} mm 2 St`,
      `Granitplatte ${thickness} mm 2 St.`,
      `Granitplatte 2 St. ${thickness} mm`,
      `Granitplatte ${thickness} mm 2 Stück`,
      `Granitplatte Dicke ${thickness} x 600 x 600 mm`,
      `Granitplatte Dicke ${thickness} × 600 × 600 mm`,
      `Granitplatte Dicke ${thickness} mm x 600 cm x 600 mm`,
      `Granitplatte Breite 600 mm Dicke ${thickness} x 600 x 600 mm`,
    ];
    expect(await assigned(names(30))).toEqual(all(names(30), null));
    expect(await assigned(names(15))).toEqual(all(names(15), '11.015'));
    // An unlabelled chain does not identify the thickness axis, so it retains the generic slab assignment.
    const unlabelled = ['Granitplatte 30 x 600 x 600 mm'];
    expect(await assigned(unlabelled)).toEqual(all(unlabelled, '11.015'));
    // A labelled thickness in a mixed-unit or unitless chain has an unknown unit and stays for review.
    const unitlessChain = [
      'Granitplatte Dicke 30 x 600 cm x 600 mm',
      'Granitplatte Dicke 15 x 600 cm x 600 mm',
      'Granitplatte Dicke 30 x 600 x 600',
      'Granite slab 600 x 600 x 150 thick',
    ];
    expect(await assigned(unitlessChain)).toEqual(all(unitlessChain, null));
    const steel = ['Granitplatte 15 mm 2 St 37', 'Granitplatte 30 mm 2 St 37'];
    expect(await assigned(steel)).toEqual(all(steel, null));
  });

  it('keeps a lone slab thickness alongside unrelated quantities (#13751)', async () => {
    const names = (thickness: number) => [
      `Granitplatte ${thickness} mm 25 kg`,
      `Granitplatte 2,5kg ${thickness} mm`,
      `Granitplatte ${thickness} mm, 5 kN`,
      `Granitplatte ${thickness} mm 2 m²`,
      `Granitplatte ${thickness} mm 25 kg/m2`,
      `Granitplatte ${thickness} mm 25 MPa`,
      `Granitplatte ${thickness} mm 25000 Pa`,
      `Granitplatte 25 kPa ${thickness} mm`,
      `Granitplatte ${thickness} mm 2GPa`,
    ];
    expect(await assigned([...names(30), ...names(15)])).toEqual({ ...all(names(30), null), ...all(names(15), '11.015') });
    const chains = ['Granitplatte 30 x 600 x 600 mm 25 kg', 'Granitplatte 30 x 600 x 600 mm 25 MPa'];
    expect(await assigned(chains)).toEqual(all(chains, '11.015'));
    const materialCode = 'Granitplatte 15 mm 25 PA';
    expect(await assigned([materialCode])).toEqual(all([materialCode], null));
  });

  it('keeps a lone slab thickness alongside a percentage (#13751)', async () => {
    const conflicts = ['Granite slab 150 mm 5%', 'Granitplatte 5 % 30 mm'];
    const compatible = ['Granite slab 15 mm 5%', 'Granitplatte 5 % 15 mm', 'Granite slab 30 x 600 x 600 mm 5%'];
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('keeps a lone slab thickness alongside thermal conductivity (#13751)', async () => {
    const names = (thickness: number) => [
      `Granitplatte ${thickness} mm λ 0.99 W/mK`,
      `Granitplatte λ 0,99 W/(m·K) ${thickness} mm`,
    ];
    expect(await assigned([...names(30), ...names(15)])).toEqual({ ...all(names(30), null), ...all(names(15), '11.015') });
    const chain = 'Granitplatte 30 x 600 x 600 mm λ 0.99 W/mK';
    expect(await assigned([chain])).toEqual(all([chain], '11.015'));
  });

  it('checks the direction and units of authored thickness bounds (#13751)', async () => {
    const prefix = 'Granitplatte 2 m x 3 m, Dicke ';
    const conflicts = ['≥ 30 mm', '> 15 mm', '< 15 mm', '<= 14 mm', '≥ 10'].map((name) => prefix + name);
    conflicts.push(
      'Granitplatte 2 m x 3 m, Dicke: ≥ 10',
      'Granitplatte 2 m x 3 m, Dicke=>30 mm',
      'Granitplatte 2 m x 3 m, Dicke=≥30 mm',
      'Granitplatte 2 m x 3 m, d=>30 mm',
      'Granitplatte 2 m x 3 m, Dicke=>10',
    );
    const compatible = ['≥ 10 mm', '>= 15 mm', '≤ 15 mm', '< 20 mm', '≥ 1 cm'].map((name) => prefix + name);
    compatible.push(
      'Granitplatte 2 m x 3 m, Dicke=>10 mm',
      'Granitplatte 2 m x 3 m, Dicke=<=15 mm',
      'Granitplatte 2 m x 3 m, d=<=15 mm',
    );
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('keeps comma-separated bounds on the same slab thickness (#13751)', async () => {
    const prefix = 'Granitplatte Dicke ';
    const conflicts = [
      '≥10 mm, ≤14 mm', '≥10 mm, Dicke ≤14 mm', '≥10 mm, <15 mm', '≥10 mm, ≤14',
      '≥10 mm, ≤14 mm Breite 600 mm', '≥10 mm, ≤14 mm Länge:600 mm', '≥10 mm, ≤14 mm Höhe 600 mm',
      '≥10 mm, ≤14 mm Breite 600', '≥10 mm, ≤14 mm Länge 600', '≥10 mm, ≤14 mm Höhe 600',
    ];
    const compatible = [
      '≥10 mm, ≤15 mm', '≥10 mm, Dicke ≤15 mm', '≤15 mm, ≥10 mm',
      '≥10 mm, Breite ≤14 mm', '≥10 mm, Länge ≤14 mm', '≥10 mm, ≤14 mm wide',
      '≥10 mm, ≤15 mm Breite 600 mm', '≥10 mm, ≤15 mm Länge:600 mm', '≥10 mm, ≤15 mm Höhe 600 mm',
      '≥10 mm, ≤15 mm Breite 600', '≥10 mm, ≤15 mm Länge 600', '≥10 mm, ≤15 mm Höhe 600',
      '≥10 mm, ≤14 mm wide, Länge 600 mm', '≥10 mm, ≤14 mm wide, Länge 600',
      '≥10 mm:≤14 mm', '≥10 mm; ≤14 mm',
    ];
    const names = (bounds: readonly string[]) => bounds.map((bound) => prefix + bound);
    expect(await assigned(names([...conflicts, ...compatible]))).toEqual({
      ...all(names(conflicts), null), ...all(names(compatible), '11.015'),
    });
  });

  it('compares an isolated slab range with one or two length units (#13751)', async () => {
    const conflicts = ['Granitplatte 2− 3 cm', 'Granitplatte 2-3 cm', 'Granitplatte 2 – 3 cm', 'Granitplatte 1–1,4 cm',
      'Granitplatte Dicke 20 mm - 30 mm', 'Granitplatte 2 cm - 30 mm'];
    const compatible = ['Granitplatte 1–2 cm', 'Granitplatte 1,5–2 cm', 'Granitplatte Dicke 1–2 cm',
      'Granitplatte Dicke 10 mm - 20 mm', 'Granitplatte Dicke 1 cm - 15 mm', 'Granitplatte 10 mm - 20 mm'];
    const other = [
      'Granitplatte -2–3 cm', 'Granitplatte 2− −3 cm', 'Granitplatte -15 mm',
      'Granitplatte 2 x 3 cm', 'Granitplatte Breite 2–3 cm', 'Granitplatte 2–3 cm wide',
      'Granitplatte Dicke 15 mm - Breite 20 mm', 'Granitplatte Breite 20 mm - 30 mm', 'Granitplatte 20 mm - 30 mm wide',
    ];
    expect(await assigned([...conflicts, ...compatible, ...other])).toEqual({
      ...all(conflicts, null), ...all([...compatible, ...other], '11.015'),
    });
    expect(await assigned(['Beton C30-37', 'MDF Platte 2-3 cm'])).toEqual({ 'Beton C30-37': '01.002', 'MDF Platte 2-3 cm': '07.012' });
  });

  it('keeps an explicit slab range beside independent dimensions (#13751)', async () => {
    const conflicts = [
      'Granitplatte Dicke 20-30 mm Breite 600 mm', 'Granitplatte Breite 600 mm Dicke 20-30 mm',
      'Granitplatte Dicke 10-14 mm Breite 600 mm', 'Granitplatte Dicke 10-20 mm Breite 600 mm, Dicke >15 mm',
      'Granitplatte Dicke 10-20 mm, >15 mm Breite 600 mm', 'Granitplatte Dicke 10-20 mm, ≤14 mm Breite 600',
      'Granitplatte Dicke 10-20 mm, >15',
    ];
    const compatible = [
      'Granitplatte Dicke 10-20 mm Breite 600 mm', 'Granitplatte Breite 600 mm Dicke 10-20 mm',
      'Granitplatte Dicke 1 cm - 15 mm, Länge 600 mm', 'Granitplatte Dicke 10-20 mm Höhe 600',
      'Granitplatte Dicke 10-20 mm, <=15 mm Breite 600 mm', 'Granitplatte Dicke 10-20 mm, >15 mm wide',
      'Granitplatte Dicke 10-20 mm, >15 mm breit', 'Granitplatte Dicke 10-20 mm, Breite >15 mm',
      'Granitplatte 20-30 mm Breite 600 mm', 'Granitplatte 20 x 600 x 600 mm',
    ];
    expect(await assigned([...conflicts, ...compatible])).toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
  });

  it('treats a comparator-prefixed lone length as a bound only when it can be thickness (#13751)', async () => {
    const conflicts = ['Granite slab >15 mm', 'Granite slab ≤14 mm', 'Granite slab >15 mm thick'];
    const compatible = ['Granite slab >=15 mm', 'Granite slab >14 mm', 'Granite slab <20 mm', 'Granite slab <20 mm thick'];
    const other = ['Granitplatte 600 mm breit', 'Granitplatte >600 mm breit', 'Granitplatte Breite >600 mm', 'Granitplatte Länge: ≥600 mm', 'Granite slab >600 mm wide',
      'Granitplatte >600 mm Breite', 'Granite slab >15 x 600 x 600 mm'];
    expect(await assigned([...conflicts, ...compatible, ...other])).toEqual({
      ...all(conflicts, null), ...all([...compatible, ...other], '11.015'),
    });
  });

  it('leaves a standalone labelled slab thickness without units for review (#13751)', async () => {
    const unitless = [
      'Granite slab thickness 30', 'Granite slab thickness 15', 'Granite slab thickness:15',
      'Granitplatte Dicke=15', 'Granitplatte 15 mm, 30 dick', 'Dalle en pierre naturelle 15 d’épaisseur',
    ];
    expect(await assigned(unitless)).toEqual(all(unitless, null));
  });

  it('leaves explicit slab thickness for review when the dataset only lists unlabelled dimensions (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    const unlabelled = parseDataset({
      ...dataset,
      materials: [{
        ...slab,
        name: { de: 'Natursteinplatte 15 mm x 600 mm x 1200 mm', fr: 'Dalle en pierre naturelle 15 mm x 600 mm x 1200 mm' },
      }],
    });
    const names = ['Granite slab 15 mm', 'Granite slab 600 mm', 'Granite slab thickness 30', 'Granite slab'];
    expect(Object.fromEntries(await assignedAll(matchMaterials, unlabelled, names))).toEqual({
      'Granite slab 15 mm': null, 'Granite slab 600 mm': null, 'Granite slab thickness 30': null, 'Granite slab': '11.015',
    });
  });

  it('leaves requested slab thickness for review when the reference gives no comparable measurement (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    const names = ['Granitplatte Dicke 30 mm', 'Granitplatte Dicke 15 mm', 'Granitplatte Dicke ≥ 10 mm', 'Granite slab'];
    for (const name of [
      { de: 'Natursteinplatte 30 x 600 x 1200', fr: 'Dalle en pierre naturelle 30 x 600 x 1200' },
      { de: 'Natursteinplatte Dicke 15', fr: 'Dalle en pierre naturelle épaisseur 15' },
      { de: 'Natursteinplatte Dicke ≥ 15 mm', fr: 'Dalle en pierre naturelle épaisseur ≥ 15 mm' },
      { de: 'Natursteinplatte >15 mm', fr: 'Dalle en pierre naturelle >15 mm' },
      { de: 'Natursteinplatte 1–2 cm', fr: 'Dalle en pierre naturelle 1–2 cm' },
      { de: 'Natursteinplatte', fr: 'Dalle en pierre naturelle' },
    ]) {
      const reference = parseDataset({ ...dataset, materials: [{ ...slab, name }] });
      expect(Object.fromEntries(await assignedAll(matchMaterials, reference, names))).toEqual({
        'Granitplatte Dicke 30 mm': null, 'Granitplatte Dicke 15 mm': null, 'Granitplatte Dicke ≥ 10 mm': null, 'Granite slab': '11.015',
      });
    }
    const comparable = parseDataset({ ...dataset, materials: [{ ...slab, name: {
      de: 'Natursteinplatte Dicke 15', fr: 'Dalle en pierre naturelle épaisseur 15 mm',
    } }] });
    expect(Object.fromEntries(await assignedAll(matchMaterials, comparable, names))).toEqual({
      'Granitplatte Dicke 30 mm': null, 'Granitplatte Dicke 15 mm': '11.015', 'Granitplatte Dicke ≥ 10 mm': '11.015', 'Granite slab': '11.015',
    });
  });

  it('reads a trailing thickness noun and a nominal thickness with tolerance (#13751)', async () => {
    const conflicts = [
      'Granite slab 2 m x 3 m, 30 mm thickness', 'Granitplatte 30 ± 1 mm', 'Granitplatte 2 m x 3 m, Dicke:30 ± 1 mm',
      'Granite slab 30 mm thickness, thickness 15 mm',
      'Granitplatte 30 mm ± 1',
    ];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    const compatible = ['Granite slab 2 m x 3 m, 15 mm thickness', 'Granitplatte 15 ± 1 mm', 'Granitplatte 1,5 cm ± 1 mm', 'Granitplatte 15 mm ± 1'];
    expect(await assigned(compatible)).toEqual(all(compatible, '11.015'));
  });

  it('checks thickness for granite and limestone slabs in both dataset languages (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    for (const name of [
      { de: 'Granitplatte, Dicke 15 mm', fr: 'Dalle en granit, épaisseur 15 mm' },
      { de: 'Granitplatte, Dicke 15 x 600 x 600 mm', fr: 'Dalle en granit, épaisseur 15 × 600 × 600 mm' },
    ]) {
      const granite = parseDataset({ ...dataset, materials: [{ ...slab, name }] });
      const conflicts = ['Granitplatte Dicke 30 mm', 'Dalle en granit épaisseur 30 mm'];
      const compatible = ['Granitplatte Dicke 15 mm', 'Dalle en granit épaisseur 15 mm'];
      expect(Object.fromEntries(await assignedAll(matchMaterials, granite, [...conflicts, ...compatible])))
        .toEqual({ ...all(conflicts, null), ...all(compatible, '11.015') });
    }
    const limestone = parseDataset({
      ...dataset,
      materials: [{ ...slab, name: { de: 'Kalksteinplatte, Dicke 15 mm', fr: 'Dalle en calcaire, épaisseur 15 mm' } }],
    });
    const names = ['Kalksteinplatte 30 mm', 'Dalle en calcaire 30 mm', 'Kalksteinplatte 15 mm', 'Dalle en calcaire 15 mm',
      'Kalksteinplatte Arbeitsplatte Dach', 'Kalksteinplatte'];
    expect(Object.fromEntries(await assignedAll(matchMaterials, limestone, names))).toEqual({
      'Kalksteinplatte 30 mm': null, 'Dalle en calcaire 30 mm': null,
      'Kalksteinplatte 15 mm': '11.015', 'Dalle en calcaire 15 mm': '11.015',
      'Kalksteinplatte Arbeitsplatte Dach': null, Kalksteinplatte: '11.015',
    });

    const worktop = dataset.materials.find((entry) => entry.code === '21.007');
    if (!worktop) throw new Error('Expected synthetic natural stone worktop');
    const worktops = parseDataset({ ...dataset, materials: [{
      ...worktop, name: { de: 'Granitarbeitsplatte, Dicke 15 mm', fr: 'Plan de travail en granit, épaisseur 15 mm' },
    }] });
    const worktopName = 'Granitarbeitsplatte 30 mm';
    expect(Object.fromEntries(await assignedAll(matchMaterials, worktops, [worktopName]))).toEqual(all([worktopName], '21.007'));
  });

  it('compares a slab measurement with the dataset thickness only (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    const names = ['Granite slab 600 mm', 'Granite slab 1200 mm', 'Granite slab 15 mm'];
    const labels = [
      { de: 'Natursteinplatte, Dicke 15 mm, 600 mm x 1200 mm', fr: 'Dalle en pierre naturelle, 600 mm de largeur' },
      { de: 'Natursteinplatte, Dicke 15 mm, 600 mm x 1200 mm', fr: 'Dalle en pierre naturelle, 600 mm' },
      { de: 'Natursteinplatte, Breite 600 mm Dicke 15 mm', fr: 'Dalle en pierre naturelle, épaisseur 15 mm' },
      { de: 'Natursteinplatte, Breite 600 mm Dicke 15 x 600 x 1200 mm', fr: 'Dalle en pierre naturelle, épaisseur 15 mm' },
    ];
    for (const name of labels) {
      const mixed = parseDataset({
        ...dataset,
        materials: [{ ...slab, name }],
      });
      expect(Object.fromEntries(await assignedAll(matchMaterials, mixed, names))).toEqual({
        'Granite slab 600 mm': null, 'Granite slab 1200 mm': null, 'Granite slab 15 mm': '11.015',
      });
    }
  });

  it('leaves an exact slab match for review when comparable translations disagree (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    const names = ['Granite slab 15 mm', 'Granite slab 30 mm', 'Granite slab ≥10 mm', 'Granite slab'];
    for (const { name, measured } of [
      { name: { de: 'Natursteinplatte 15 mm', fr: 'Dalle en pierre naturelle 30 mm' }, measured: null },
      { name: { de: 'Natursteinplatte Dicke 15 mm', fr: 'Dalle en pierre naturelle épaisseur 30 mm' }, measured: null },
      { name: { de: 'Natursteinplatte 15 mm', fr: 'Dalle en pierre naturelle' }, measured: '11.015' },
      { name: { de: 'Natursteinplatte Dicke 15 mm', fr: 'Dalle en pierre naturelle 600 mm' }, measured: '11.015' },
      { name: { de: 'Natursteinplatte 15 mm', fr: 'Dalle en pierre naturelle 1,5 cm' }, measured: '11.015' },
    ]) {
      const reference = parseDataset({ ...dataset, materials: [{ ...slab, name }] });
      expect(Object.fromEntries(await assignedAll(matchMaterials, reference, names))).toEqual({
        'Granite slab 15 mm': measured, 'Granite slab 30 mm': null,
        'Granite slab ≥10 mm': '11.015', 'Granite slab': '11.015',
      });
    }
  });

  it('checks measured slab thickness against comparable bounds in the reference translations (#13751)', async () => {
    const slab = dataset.materials.find((entry) => entry.code === '11.015');
    if (!slab) throw new Error('Expected synthetic natural stone slab');
    const names = ['Granite slab 15 mm', 'Granite slab ≥10 mm', 'Granite slab'];
    for (const [label, code] of [
      ['épaisseur ≥30 mm', null], ['épaisseur >15 mm', null], ['épaisseur ≤15 mm', '11.015'],
      ['épaisseur ≥1 cm', '11.015'], ['largeur ≥30 mm', '11.015'], ['≥30 mm', '11.015'],
    ] as const) {
      const reference = parseDataset({ ...dataset, materials: [{ ...slab, name: {
        de: 'Natursteinplatte Dicke 15 mm', fr: `Dalle en pierre naturelle ${label}`,
      } }] });
      expect(Object.fromEntries(await assignedAll(matchMaterials, reference, names))).toEqual({
        'Granite slab 15 mm': code, 'Granite slab ≥10 mm': code, 'Granite slab': '11.015',
      });
    }
  });

  it('leaves a worktop paired with a roof or ceiling unassigned regardless of the candidate (#13751)', async () => {
    const conflicts = ['Naturstein Arbeitsplatte Dach', 'Natursteinarbeitsplatte Decke'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    expect(await assigned(['Ground Floor:Granite worktop'])).toEqual({ 'Ground Floor:Granite worktop': '21.007' });
    const worktop = dataset.materials.find((entry) => entry.code === '21.007');
    if (!worktop) throw new Error('Expected synthetic natural stone worktop');
    const limestone = parseDataset({ ...dataset, materials: [{
      ...worktop, name: { de: 'Kalkstein Arbeitsplatte', fr: 'Plan de travail en calcaire' },
    }] });
    const plain = ['Kalkstein Arbeitsplatte', 'Plan de travail en calcaire'];
    const roof = ['Kalkstein Arbeitsplatte Dach', 'Plan de travail en calcaire toiture'];
    expect(Object.fromEntries(await assignedAll(matchMaterials, limestone, [...plain, ...roof]))).toEqual({
      ...all(plain, '21.007'), ...all(roof, null),
    });
    const marble = parseDataset({ ...dataset, materials: [{
      ...worktop, name: { de: 'Marmor Arbeitsplatte', fr: 'Plan de travail en marbre' },
    }] });
    const marblePlain = ['Marmor Arbeitsplatte', 'Plan de travail en marbre'];
    const marbleRoof = ['Marmor Arbeitsplatte Dach', 'Plan de travail en marbre toiture'];
    expect(Object.fromEntries(await assignedAll(matchMaterials, marble, [...marblePlain, ...marbleRoof]))).toEqual({
      ...all(marblePlain, '21.007'), ...all(marbleRoof, null),
    });
    for (const [name, expected] of [
      ['Kalksteinarbeitsplatte', null],
      ['Marmorarbeitsplatte', null],
      ['Holzarbeitsplatte', '21.007'],
    ] as const) {
      const compound = parseDataset({ ...dataset, materials: [{
        ...worktop, name: { de: name, fr: name },
      }] });
      const withRoof = `${name} Dach`;
      expect(Object.fromEntries(await assignedAll(matchMaterials, compound, [name, withRoof]))).toEqual({
        [name]: '21.007', [withRoof]: expected,
      });
    }
  });

  it('leaves masonry unassigned when a second material follows a completed negation (#13751)', async () => {
    const conflicts = ['Kalksandstein ohne Mörtel, Steinwolle', 'Kalksandstein ohne Mörtel, mit Steinwolle',
      'Kalksandstein ohne Mörtel:Steinwolle', 'Kalksandstein ohne Mörtel:Level 2:mit Steinwolle'];
    expect(await assigned(conflicts)).toEqual(all(conflicts, null));
    expect(await assigned(['Kalksandstein ohne Mörtel, grau'])).toEqual({ 'Kalksandstein ohne Mörtel, grau': '02.002' });

    // An ordinary concrete block reaches the masonry path without a decisive sand-lime key.
    const entry = dataset.materials.find((material) => material.code === '02.006');
    if (!entry) throw new Error('Expected synthetic masonry unit');
    const masonry = parseDataset({ ...dataset, materials: [{
      ...entry, name: { de: 'Betonstein', fr: 'Bloc en béton' },
    }] });
    const incompatible = ['Betonstein ohne Mörtel:Steinwolle', 'Betonstein ohne Mörtel:Level 2:mit Steinwolle:123456'];
    const compatible = ['Betonstein ohne Mörtel:grau', 'Betonstein ohne Mörtel:Level 2', 'Betonstein ohne Mörtel:123456',
      'Betonstein ohne Mörtel:Basic Wall', 'Betonstein ohne Mörtel:ohne Steinwolle', 'Betonstein ohne:Steinwolle'];
    expect(Object.fromEntries(await assignedAll(matchMaterials, masonry, [...incompatible, ...compatible]))).toEqual({
      ...all(incompatible, null), ...all(compatible, '02.006'),
    });
  });

  it('leaves a masonry unit beside a binder unassigned, wherever the binder stands', async () => {
    const binders = [
      'Sandlime blocks thin bed mortar', 'Sandlime blocks cement mortar', 'Sandlime blocks joint mortar', 'Sandlime blocks bedding mortar',
      'Sandlime blocks tile adhesive', 'Sandlime blocks glue', 'Sandlime blocks Klebemörtel', 'Sandlime blocks Mörtelbett',
      'mortar Sand lime brick', 'Sand lime brick mortar Platte', 'Sand lime brick mortar panneau', 'Sandlime masonry mortar white',
      'Calcium silicate masonry plaster façade', 'Kalksandstein Klebemörtel', 'Brick mortar', 'Masonry mortar',
    ];
    expect(await assigned(binders)).toEqual(all(binders, null));
    // A negated or privative binder says the units come without it; a participle is a laid unit (Astra on 945ac921a5).
    const units = ['Kalksandstein ohne Mörtel', 'Sand lime brick without mortar', 'Mortar-free sand lime masonry', 'Kalksandstein vermörtelt'];
    expect(await assigned(units)).toEqual(all(units, '02.002'));
    // A word that only resembles a binder is no qualifier either: left to the user.
    const unknown = ['Sandlime blocks mortarboard', 'Sandlime blocks rendering', 'Sandlime blocks plasterwork'];
    expect(await assigned(unknown)).toEqual(all(unknown, null));
  });

  it('lets a unit key decide only beside known qualifiers', async () => {
    // Any word that is not a known qualifier: a second material, a binder, a look.
    // A word the entry only contains counts too (`sand` and `Kalk` in Kalksandstein).
    const undecided = ['Sandlime blocks Platte', 'Sand lime brick Steinwolle', 'Steinwolle Sand lime brick', 'Sandlime blocks bedding sand', 'Sand lime brick jointing sand', 'Sand lime blocks Kalk'];
    expect(await assigned(undecided)).toEqual(all(undecided, null));
    // A word that names the entry itself (`Stein`) leaves it decided.
    const decided = ['Sandlime blocks Stein', 'Sand lime brick wall'];
    expect(await assigned(decided)).toEqual(all(decided, '02.002'));
  });

  it('reads granite and natural stone by their form, never by the other words', async () => {
    expect(await assigned(['Granite slab', 'Granite tiles', 'dalle Pierre naturelle', 'Granite worktop', 'Natursteinplatte (granite)', 'Natursteinplatte Granit poliert', 'Naturstein Granit'])).toEqual({
      'Granite slab': '11.015', 'Granite tiles': '11.015', 'dalle Pierre naturelle': '11.015', 'Granite worktop': '21.007',
      // A gloss beside the family's own word ranks as main does, and decides only when the name gives the form (Opus on 8f0b696101).
      // `poliert` names KBOB's polished slab (11.017), which the fixture lacks (Opus on 71ce31fac4).
      'Natursteinplatte (granite)': '11.015', 'Natursteinplatte Granit poliert': null, 'Naturstein Granit': null,
    });
    // Quartzite and `druckfest` are no stone look (hosted Claude on 951ac2560b).
    const stone = ['Natursteinplatte Quarzit', 'Naturstein druckfest', 'Natursteinplatte druckfest', 'Natursteinplatte druckbeständig'];
    expect(await assigned(stone)).toEqual(all(stone, '11.015'));
    // A look word inside a quartzite compound is still a look.
    // Nor does a quartzite beside granite pick the granite (/code-review on 943912e6bd).
    const other = ['Natursteinplatte Quarzitoptik', 'Granit Arbeitsplatte Quarzit', 'Granitplatte Quarzit poliert'];
    expect(await assigned(other)).toEqual(all(other, null));
    // A negation does not empty a key that names no entry: the gloss keeps its slab.
    expect(await assigned(['Natursteinplatte granite ohne Beton'])).toEqual({ 'Natursteinplatte granite ohne Beton': '11.015' });
    // KBOB has no stone masonry and no granite product: the other words do not pick one.
    const none = [
      'stone_granite_masonry', 'White granite masonry', 'Granite façade', 'Granite composite', 'Granite steel', 'Granite pavers jointing sand',
      'Granite pavers sealer', 'Granite tiles adhesive', 'Sand lime plasterboard', 'Sand lime Kies', 'Calcium silicate board',
      // Nor do the stem's own words, nor a word the family entry only contains (`sand` in Kalksandstein).
      'Pierre naturelle steel', 'Pierre naturelle façade', 'Sand lime paint', 'Sandlime sand steel', 'Sandlime pavers jointing sand',
    ];
    expect(await assigned(none)).toEqual(all(none, null));
    // Not even as a suggestion: the ranking offers no entry (mutation on 742d76a3af).
    expect(['Sandlime sand steel', 'Granit Stein', 'Natural stone Stein', 'Granit Küche'].flatMap((name) => lexicalMatch({ name }, dataset, 3))).toEqual([]);
    // Ranking reads the normalized name: full-width letters rank as plain ones (mutation on 09d6ad68a9).
    expect(lexicalMatch({ name: 'ＭＤＦ' }, dataset, 1)[0]?.code).toBe('07.012');
    // The model matcher's admissible list reads the name as ranking does: an invisible mark keeps the negation (/code-review on bc967a0a58).
    // Fixed ids, not one admissible list against another (CodeRabbit on 715ad158c7): the reinforcing steel is out, plain concrete in.
    for (const n of ['Beton ohne Bewehrung', 'Beton ohne Bew\u200behrung', 'Beton ohne Bew\ufeffehrung']) {
      const codes = admissible(n, dataset).map((m) => m.code);
      expect([n, codes.includes('06.003'), codes.includes('01.002')]).toEqual([n, false, true]);
    }
    expect(admissible('Beton mit Bewehrung', dataset).map((m) => m.code)).toContain('06.003');
    // Every final check reads that name too: a hidden or wide spelling assigns what the plain one does (Astra and Opus on 88a8b55094).
    const spellings = [['Stahl\u00adbeton', 'Stahlbeton'], ['Ｂｅｔｏｎ ｍｉｔ Ｂｅｗｅｈｒｕｎｇ', 'Beton mit Bewehrung'], ['Beton mit Bew\u200behrung', 'Beton mit Bewehrung'],
      ['EPS ２００', 'EPS 200'], ['oh\u00adne Putz: Kalksandstein', 'ohne Putz: Kalksandstein'], ['Kalk\u00adsandstein', 'Kalksandstein']];
    const read = await assigned(spellings.flat());
    // Fixed codes for both spellings (CodeRabbit on 715ad158c7); on the synthetic fixture only Kalksandstein is assigned.
    const expected: Record<string, string | null> = { Stahlbeton: null, 'Beton mit Bewehrung': null, 'EPS 200': null, 'ohne Putz: Kalksandstein': null, Kalksandstein: '02.002' };
    expect(spellings.map(([odd, plain]) => [odd, read[odd], read[plain]])).toEqual(spellings.map(([odd, plain]) => [odd, expected[plain], expected[plain]]));
    const reversed = ['brick sand lime', 'block Calcium silicate', 'Silico-calcaire brique', 'Calcium silicate Mauerwerk', 'maçonnerie Silico-calcaire'];
    expect(await assigned(reversed)).toEqual(all(reversed, '02.002'));
  });

  it('leaves a name with no lexical entry to other matchers', async () => {
    const sand: Matcher = { match: async () => [{ code: '03.013', score: 0.9 }] };
    const shares = [{ elementId: 1, materialName: 'Granite sand', quantities: { kg: 1 } }];
    expect((await matchMaterials(shares, dataset, { matcher: sand })).assignments.get('Granite sand')).toEqual({ code: '03.013' });
    expect((await matchMaterials(shares, dataset)).assignments.has('Granite sand')).toBe(false);
    // The vetoes read the lexical matcher's pick: another matcher's mortar for a unit beside a binder stands.
    const mortar: Matcher = { match: async () => [{ code: '04.008', score: 0.9 }] };
    const klebe = [{ elementId: 1, materialName: 'Sandlime blocks Klebemörtel', quantities: { kg: 1 } }];
    expect((await matchMaterials(klebe, dataset, { matcher: mortar })).assignments.get('Sandlime blocks Klebemörtel')).toEqual({ code: '04.008' });
  });

  it('reads MDF as MDF beside a wood word anywhere, not Brettschichtholz', async () => {
    const mdf = ['wood_mdf_plate', 'Bois MDF', 'Panneau de bois MDF', 'MDF Holz', 'MDF Platte Holz', 'Wood board MDF', 'Panneau de fibres à densité moyenne (MDF), colle UF', 'MDF (colle-UF)'];
    expect(await assigned(mdf)).toEqual(all(mdf, '07.012'));
    // Negating the wood the name also affirms leaves it unclear, as on main.
    const negated = ['Wood MDF ohne Holz', 'bois MDF without wood', 'MDF wood sans bois', 'Wood MDF without timber'];
    expect(await assigned(negated)).toEqual(all(negated, null));
    // Another material beside MDF leaves it undecided, also a wood product that shares the family (`plywood`).
    expect(await assigned(['MDF Sand', 'MDF plywood'])).toEqual({ 'MDF Sand': null, 'MDF plywood': null });
  });

  it('leaves sealers, German binder compounds and MDF adhesives unassigned (Astra on 92d046a3af)', async () => {
    const binders = [
      'Sealing compound for granite tiles', 'Versiegelung für Granit-Platten', 'Sandlime blocks Dünnbettmörtelmischung', 'Adhesive for wood MDF',
      'Sandlime blocks colle', 'Granit dalle crépi', 'Kalksandstein colle', 'Backstein crépi', 'MDF colle', 'colle pour MDF', 'MDF colle U', 'Sand lime brick joint compound', 'Sand lime masonry Steinwolle', 'Sand lime masonry Sand', 'Pierre naturelle',
    ];
    expect(await assigned(binders)).toEqual(all(binders, null));
    // A qualifier that names nothing keeps the masonry; one that names the entry itself, too.
    const masonry = ['Sand lime grey masonry', 'Sand lime 115 mm masonry', 'Sand lime load bearing masonry', 'Sand lime blocks masonry', 'Kalksandstein mörtelfrei', 'Kalksandstein mörtelfreies Mauerwerk',
      // Beside the stem, a word counts as another material only as strongly as a synonym (`Wand`, `weiss`, `fine`).
      'Sand lime weiss masonry', 'Sand lime Wand masonry', 'Sand lime fine masonry', 'Sand lime Dach masonry',
      // After the key too, whatever compound the qualifier appears in (Opus on f3d4c3b564).
      'Sand lime brick weiss', 'Sand lime brick white', 'Sand lime masonry Wand', 'Sand lime masonry weiss', 'Sand lime masonry massiv', 'Sand lime masonry intérieur',
      // A treated unit is the unit: a participle is no binder.
      'Kalksandstein beschichtet', 'Kalksandstein gespachtelt', 'Kalksandstein hydrofugé'];
    expect(await assigned(masonry)).toEqual(all(masonry, '02.002'));
  });

  it('reads stone slabs in German compounds and French phrases, and a stone look as no stone (Opus on 92d046a3af)', async () => {
    expect(await assigned(['Granitplatte', 'Granitfliese', 'Granitarbeitsplatte', 'carrelage granit', 'revêtement granit', 'dalles en pierre naturelle'])).toEqual({
      Granitplatte: '11.015', Granitfliese: '11.015', Granitarbeitsplatte: '21.007',
      'carrelage granit': '11.015', 'revêtement granit': '11.015', 'dalles en pierre naturelle': '11.015',
    });
    const looks = [
      'Ceramic tiles granite', 'Steinzeug Platte Granit', 'Kunstharz Arbeitsplatte Granit', 'Arbeitsplatte Granit Dekor',
      'Vinyl floor granite', 'Laminate flooring granite', 'granite worktop laminate', 'Laminate worktop granite', 'Granitoptik Fliesen',
      'Granitplatte Dekor', 'Granitarbeitsplatte Dekor', 'Natursteinplatte Dekor', 'Granitplatte Feinsteinzeugbelag', 'Granitplatten Hochglanzdekorfolie',
    ];
    expect(await assigned(looks)).toEqual(all(looks, null));
    // Ranked without the stone, as main ranks it, but never assigned (Astra on 1e9915bcbf).
    const top = async (name: string) => (await lexicalMatcher.match({ name }, dataset, 1))[0]?.code;
    const plain = await top('Kunstharz Arbeitsplatte');
    expect(plain).toBeDefined();
    expect(await top('Kunstharz Arbeitsplatte Granit')).toBe(plain);
  });

  it('reads every look word and treatment as no stone, unless negated (Astra and Opus on 1e9915bcbf)', async () => {
    // Loaded here, not at the top, so the revert oracle sees these assertions fail instead of the file failing to load.
    const { lexicalName } = (await import('../src/clean.js')) as { lexicalName?: (name: string) => string };
    const { isBinder } = (await import('../src/decide.js').catch(() => ({}))) as { isBinder?: (word: string) => boolean };
    expect(lexicalName).toBeTypeOf('function');
    expect(isBinder).toBeTypeOf('function');
    // Typed out rather than read from synonyms.ts, so dropping a word fails here.
    const lookWords = [
      'dekor', 'decor', 'look', 'effect', 'effekt', 'optik', 'imitation', 'faux', 'effet', 'aspect', 'façon', 'laminate', 'Schichtstoff', 'HPL', 'résine', 'vinyl', 'ceramic', 'céramique', 'cérame', 'keramik', 'steinzeug',
      'porcelain', 'porzellan', 'stoneware', 'kunstharz', 'kunststein', 'melamine', 'komposit', 'composite', 'quarz', 'quartz', 'engineered',
      'mineralwerkstoff', 'acryl', 'simulated', 'Nachbildung', 'solid surface', 'sintered', 'agglomerated', 'Corian', 'Dekton', 'Silestone', 'solid-surface', 'HPLplatte', 'Druck', 'printed', 'foliert',
    ];
    const treatments = [
      'mastic', 'sealing', 'Fliesenkleber', 'Dichtmasse', 'Dichtstoff', 'grouting', 'joint', 'waterproofing',
      'impregnation', 'Imprägnierung', 'primer', 'coating', 'hydrofugeant', 'imperméabilisant', 'Dichtmittel', 'Impregnator', 'water repellent', 'Caulk', 'Adhésif', 'Fugendichtung', 'Feinspachtel', 'Fuge', 'Fugen', 'Grundierfarbe', 'Imprägnat', 'Fugenkitt', 'Fugensand', 'Imprägnierlasur', 'Silikonfuge', 'Fugenfüller', 'Grundierung', 'Beschichtung', 'Abdichtung', 'Anstrich', 'Spachtelmasse', 'primaire', 'étanchéité',
    ];
    const names = [...[...lookWords, ...treatments].map((w) => `Granite tiles ${w}`), 'Dalle pierre naturelle décor', 'Natursteinplatte ohne Fase Dekor', 'Granitplatte keine Kante Optik', 'MDF colle UF colle pour bois', 'Kalksandstein Freimörtel'];
    expect(await assigned(names)).toEqual(all(names, null));
    expect(await assigned(['Natursteinplatte ohne Dekor', 'Natursteinplatte ohne Laminat', 'plaque de granit'])).toEqual(
      all(['Natursteinplatte ohne Dekor', 'Natursteinplatte ohne Laminat', 'plaque de granit'], '11.015'),
    );
    expect(await assigned(['Kalksandstein mörtellos'])).toEqual({ 'Kalksandstein mörtellos': '02.002' });
    // Each word on its own, since a name like `Granite tiles faux` is also vetoed by `faux` naming Faux plafond.
    // Only the word after the keyword is negated (code-review on 60856a6ea6).
    expect(['Granit Platte ohne Dekor', 'Granit Platte keine Optik', 'Granit Platte ohne Fase Dekor', 'Granit Platte ohne, Dekor'].map((n) => lexicalName!(n))).toEqual(['Granit Platte ohne Dekor', 'Granit Platte keine Optik', 'Platte ohne Fase Dekor', 'Platte ohne, Dekor']);
    for (const w of lookWords) expect(lexicalName!(`Granit Platte ${w}`), w).toBe(`Platte ${w}`);
    const binders = [
      'mortar', 'render', 'adhesive', 'plaster', 'glue', 'grout', 'sealer', 'sealant', 'sealing', 'compound', 'mastic', 'grouting', 'joint', 'jointing',
      'waterproofing', 'impregnation', 'primer', 'coating', 'putz', 'leim', 'mortier', 'enduit', 'colle', 'crepi', 'hydrofugeant', 'impermeabilisant', 'impregnator', 'repellent', 'caulk', 'caulking', 'adhesif',
      'klebemoertel', 'fliesenkleber', 'fugenversiegelung', 'dichtmasse', 'dichtstoff', 'impraegnierung', 'silikon', 'silikonfuge', 'fugenmasse', 'fugenfueller', 'dichtmittel', 'impraegniermittel', 'grundiermittel', 'spachtelung', 'fuge', 'fugen', 'feinspachtel', 'grundierfarbe', 'impraegnat', 'impraegnieroel', 'fugenband', 'fugendicht', 'fugensand', 'kitt', 'lasur', 'impraegnierlasur', 'impraegniergrund', 'impraegnierfarbe', 'abdichtband', 'primaire', 'etancheite', 'grundierung', 'beschichtung', 'abdichtung', 'anstrich', 'spachtelmasse',
    ];
    expect(binders.filter((w) => !isBinder!(w))).toEqual([]);
    const notBinders = ['mortarboard', 'rendering', 'moertelfrei', 'fugenlose', 'beschichtet', 'melaminbeschichtet', 'grundiert', 'impraegniert', 'gespachtelt', 'hydrofuge', 'dehnfuge', 'kreuzfuge', 'fugenbild', 'refuge', 'feuchtesperrender', 'fuehrender'];
    expect(notBinders.filter((w) => isBinder!(w))).toEqual([]);
    // `hpl` only whole, not inside `Dachplatte`; any dash joins `natural stone` (Astra on f3d4c3b564).
    expect(['Natursteinplatte als Dachplatte', 'Ceramic natural\u2011stone tiles'].map((n) => lexicalName!(n))).toEqual(['Natursteinplatte als Dachplatte', 'Ceramic tiles']);
    // A second material that scores as a compound does is another material too.
    const competing = [
      'Sand lime masonry Kunstharz', 'Sand lime masonry Steinzeug', 'Sand lime brick Kunstharz', 'Sand lime brick Porenbeton', 'Granite tiles Ziegel', 'MDF Porenbeton',
      'Sand lime brick Marmor', 'Sand lime brick marble', 'MDF Kunststoff', 'MDF plastic', 'Sandlime blocks clay', 'Sand lime brick polystyrene', 'Sand lime brick asphalt',
      'Sand lime brick wool', 'MDF Gummi', 'MDF cork', 'Sand lime brick Hanf', 'MDF Blech',
    ];
    expect(await assigned(competing)).toEqual(all(competing, null));
    // Every listed material on its own, whatever else in KBOB it names (code-review on 6e9658fdde).
    const materials = [
      'kunstharz', 'steinzeug', 'keramik', 'ziegel', 'backstein', 'porenbeton', 'gasbeton', 'beton', 'lehm', 'gips', 'glas', 'stahl', 'aluminium', 'kupfer', 'zink',
      'bitumen', 'marmor', 'marble', 'marbre', 'kunststoff', 'plastic', 'plastique', 'clay', 'polystyrene', 'asphalt', 'wool', 'gummi', 'rubber', 'caoutchouc', 'cork',
      'terracotta', 'tuile', 'hanf', 'hemp', 'chanvre', 'blech', 'copper', 'cuivre', 'zinc', 'gypsum', 'wolle', 'steel', 'acier', 'concrete', 'glass', 'verre',
    ];
    expect(await assigned(materials.map((m) => `Sand lime brick ${m}`))).toEqual(all(materials.map((m) => `Sand lime brick ${m}`), null));
    // Also for a caller stricter than the default score (Astra on f3d4c3b564).
    const strict = Object.fromEntries(await assignedAll((m, d) => matchMaterials(m, d, { minScore: 0.9 }), dataset, [...competing, 'Sand lime brick']));
    expect(strict).toEqual({ ...all(competing, null), 'Sand lime brick': '02.002' });
  });

  it('never vetoes another matcher\'s pick (Astra and Opus on 92d046a3af)', async () => {
    const picks: [string, string][] = [
      ['Sandlime blocks mortar white', '04.008'], ['Sand lime brick mortar Platte', '04.008'], ['Kalksandstein Mörtel', '02.002'],
      ['Brick mortar', '02.001'], ['MDF Tür', '07.012'], ['Granite tiles white', '11.015'], ['Granit Platte Mörtelbett', '11.015'],
    ];
    for (const [materialName, code] of picks) {
      const model: Matcher = { match: async () => [{ code, score: 0.95 }] };
      const { assignments } = await matchMaterials([{ elementId: 1, materialName, quantities: { kg: 1 } }], dataset, { matcher: model });
      expect(assignments.get(materialName), materialName).toEqual({ code });
    }
  });

  it('moves no sweep name from main except as the fix allows', async () => {
    const main = readJson('./fixtures/sample-names-main.json') as Record<string, string | null>;
    expect(Object.keys(main)).toEqual(SWEEP_NAMES);
    const now = await assignedAll(matchMaterials, dataset, SWEEP_NAMES);
    const moved = SWEEP_NAMES.filter((n) => now.get(n) !== main[n]);
    expect(moved.filter((n) => !allowedChange(n, main[n], now.get(n) ?? null)).map((n) => [n, main[n], now.get(n)])).toEqual([]);
    // The fix moves names at all: the sand-lime units, the binders and the wood MDF phrases.
    for (const code of ['02.002', '07.012', null]) expect(moved.some((n) => now.get(n) === code), String(code)).toBe(true);
  }, 60_000);

  it('decides a stone, sand-lime or MDF key only beside known qualifiers (Astra on 945ac921a5)', async () => {
    const unknown = [
      'Bonding agent for granite tiles', 'Waterproofer for granite tiles', 'Dichtschlämme für Granitplatten', 'Fliesenklebstoff für Granitplatten',
      'Hydrofuge pour carrelage en granit', 'Artificial granite worktop', 'SolidSurface granite worktop', 'Synthetic granite tiles', 'Granitplatte Nachahmung',
      'Kunstgranit Granitplatte', 'Cement backer board for granite tiles', 'Sand lime brick stoneware', 'Sand lime brick ceramic',
      // Opus on 945ac921a5: materials, prints and treatments no list named.
      'Sandlime blocks Bims', 'Granite slab Hartfaser', 'Granite worktop Stroh', 'Granite slab chipboard', 'Sand lime brick Sandstein', 'MDF Eisen',
      'Granite slab cement', 'Granit Arbeitsplatte Druck', 'Granit Arbeitsplatte foliert', 'Granite worktop printed', 'Sand lime brick Acrylfuge',
      'Granitplatte Hydrophobierung', 'Granitplatte Tiefgrund', 'Granitplatte Haftbrücke', 'Granitplatte Mastix', 'Granitplatte Dichtband',
      // /code-review on 15b402f2c4: a second key, another family's form, a French entry word, a two-letter material code, a binder compound.
      'MDF Granitplatte', 'Granitplatte MDFplatte', 'MDF Stein', 'MDF stone', 'Granitplatte PU', 'MDF PE', 'Sand lime brick PS',
      'Backstein Thinbedmortar',
      // /code-review on c985c42afa: a slab key beside a worktop word and back.
      'Granitplatte Arbeitsplatte', 'Granite worktop tiles',
      // Astra on 8f0b696101: a no-entry stem beside a treatment, spelled or non-Latin codes, the adhesive itself, a family prefix.
      'Mastic pour plan de travail en granit', 'Nettoyant pour plan de travail en granit', 'Hydrofuge pour dalle extérieure en granit',
      'Mastic pour dalle de sol en granit', 'Sand lime Kalksandstein + PU', 'H.P.L. granite worktop', 'P.V.C. granite tiles', 'Granite tiles + P‑U',
      'Granite tiles + ＰＵ', 'Granite tiles + бетон', 'Colle UF pour MDF brut', 'MDF + Timbercrete',
      // Opus on 8f0b696101: a stem beside its family word and a third word, a code after a negation.
      'Natursteinmörtel Granit', 'Granit Natursteinkleber', 'Sand lime Kalksandstein Beton', 'Calcium silicate Kalksandstein insulation',
      'Kalksandstein sand lime Holz', 'Sand lime brick ohne Mörtel PU', 'Granit gestockt', 'Naturstein Granit poliert',
      // /code-review on 4ccba9b211: a stem beside a non-form word, a code spelled with a slash or a minus sign.
      'Granit Küche', 'Granite kitchen', 'Granit Stein', 'Granite tiles + P/U', 'Granite tiles + P−U', 'MDF Graphit',
      // Astra on 71ce31fac4: spaced, lowercase or invisible-split codes, a lone `plan` or `travail`, a detail after a colon, a combining accent.
      'Granite tiles + P. U.', 'H. P. L. granite worktop', 'P. V. C. granite tiles', 'p.v.c. granite tiles', 'Granite tiles P\u00adU',
      'Granite tiles \u200bP\u200bU', '\ufeffGranite tiles + P\u00adU', 'Plan de façade en granit', 'Plan de sol en granit', 'Travail du granit',
      'MDF Holz: mit PVC', 'MDF Holz: PU-Kleber', 'MDF Holz: HPL-Beschichtung', 'Ceramic natural\u0301stone tiles',
      // Opus on 71ce31fac4: a finish naming another KBOB variant, a sand-lime format beside stone, any lone letter, a second form.
      'Granitplatte cut', 'Granite tiles gloss', 'Granite slab hochglanz', 'Granitplatte high gloss', 'Granite tiles KS', 'Granite tiles K-S',
      'Granite tiles NF', 'Granite tiles 2DF', 'Granite worktop KS', 'h.p.l. granite worktop', 'H.-P.-L. granite worktop', 'Granite tiles p.u.',
      'Granite tiles P U', 'Granite tiles p-u', 'm.d.f. granite tiles', 'Granite worktop floor',
      // /code-review on bc967a0a58: a binder before the colon.
      'PU-Kleber: MDF Holz',
      // Astra and Opus on 88a8b55094: letters in pairs, unreadable letters, a broken key, a negation across `:`, a split phrase, a ceiling.
      'Granite slab Typ P U', 'Granite slab 2 P U', 'Granite slab p=u', "Granite slab P'U", 'Granite tiles 60 P.U.', 'Granite tiles B-s1, d0 P U',
      'Granitplatte 3 P.A.', 'Granite tiles + ᴘ.ᴠ.ᴄ.', 'MDF Holz: ʜᴘʟ', 'Granitplatte Ł', 'M\u1ab0DF Holz PVC', 'MDF Holz ohne Lack: mit PVC',
      'Granite plan;de;travail', 'Granite plan:de:travail', 'Granite worktop Decke', 'Granite worktop roof',
      // Mutations on 09d6ad68a9: either half of the split phrase.
      'Granite plan;de travail', 'Granite plan de;travail',
      // /simplify on a9b3a36ae4: one unknown letter alone.
      'Granite tiles P', 'MDF Platte E',
      // /code-review on f54827b7fe: an elision or a unit letter in a spelled code.
      "Granite slab L'U", 'Granite slab 2 S U',
      // Astra and Opus on a28d8566f1: a bare `EP`, a letter glued to a number, a rough finish, an abbreviation eating a code, doubled marks,
      // characters outside the closed set.
      'Granite tiles + EP', 'Granitplatte EP', 'Granite tiles 2K', 'EP 2K Granitplatte', 'Granite tiles 60P.U.', 'Granite tiles B-s1,d0P U',
      'Dalle granit brut', 'Granite slab raw', 'Granitplatte gestockt', 'Granite worktop leathered', 'Granitplatte geschliffen u. geflammt', 'Granite slab split', 'Granite slab flamed', 'Granitplatte geflammt', "Dalle en granit type P.U. à l'extérieur",
      'Granite plan;;de;;travail', 'Granite plan::de::travail', 'Granite plan//de//travail', 'MDF Holz: ρU', '🅟🅤 MDF Platte', 'M\u0336D\u0336F\u0336 Holz',
      'MDF Platte \ufff9PU', 'Granitplatte \u00adPU',
      // Mutations on 8552e5b9a6: an undotted abbreviation, one doubled mark.
      'Granitplatte U A.', 'Granite plan;;de travail',
      // /code-review on 340e12e41b: `EP` before a dot or a weight.
      'Granite tiles + EP.', 'Granite tiles EP 25 kg',
      // Second /code-review on 74d0c0a9d7: only `o.ä` may drop its last dot; a unit inside a code.
      'Granitplatte U. A', 'MDF Platte I.A', 'MDF Platte 0,1 W/m KU',
      // CodeRabbit on 5442a61500: a privative across a `:` part.
      'Sand lime brick mortar: free',
      // Astra and Opus on 5442a61500: a material in a wrapper part, a rough finish, `EP` before an area or volume.
      'Kalksandstein Mörtel: frei', 'MDF board PU 20', 'MDF board PU-20', 'Granitplatte EP 20', 'MDF Platte ohne Formaldehyd', 'MDF Platte formaldehydfrei', 'M_Granite:MDF board',
      'MDF board PU20', 'Granitplatte EP20', 'MDF Platte GK 12.5', 'MDF board CW 50', 'Granitplatte GF 30', 'Pannello MDF senza formaldeide',
      'Stairs:St 37-2:Granitplatte 30 mm', 'MDF Platte 19 mm:Schicht St 37-2 2 mm', 'Panneau MDF sans formol', 'MDF Platte:Eiche', 'Granite slab MR',
      'Granite slab:lackiert', 'Calsitherm calcium silicate 50 mm', 'MDF Platte 19 St 37-2', 'MDF board 4 St 52-3', 'MDF Platte ST9', 'MDF Platte 2 St-37 2 mm', 'MDF Platte 19 St S 235', 'MDF Platte 19 St W 23', 'MDF Platte 19 St S235',
      'MDF Platte 2 St x 50', 'MDF Platte 19 St E 355', 'MDF Platte 2 St 37.4', 'MDF Platte 19 St 37, lackiert',
      'MDF Platte U100 ST37', 'MDF Platte 19 St 37 m2', 'MDF Platte 2 St 37 x 50', 'Granitplatte plaqué', 'Plaqué granit',
      'Backstein compound wall', 'Backstein compound: Wall', 'Compound: Ceiling:MDF board', 'MDF board T 01',       'Compound:MDF board', 'MDF board compound: Ceiling', 'Doors:MDF board:Oak', 'Ground Floor:Granite worktop floor',
      'EG PVC:MDF Platte', 'Level EPS:Granite slab', 'MDF Platte:2 kg PU', 'OG PU:MDF board:123456',
      'Basic Wall:Granite slab:Marble', 'Granite slab:Marmorplatte', 'Plastic:Granite slab:123456', 'Granite slab:Kupfer', 'Granite worktop:Plastic',
      'Granite slab:Oak', 'MDF board: PU', 'Floors:Granite worktop', 'Granitplatte rau', 'Granite slab sandblasted', 'Granite slab textured',
      'Granite worktop sandblasted', 'Granite worktop textured', 'Granite slab + EP 20 m²', 'Granite slab + EP 20 m³',
      'Granite plan;2;de travail', 'Granite plan ½ de travail', 'Granitplatte Typ P.U.A.', 'Granitplatte 2U·A',
    ];
    expect(await assigned(unknown)).toEqual(all(unknown, null));
    const strict = Object.fromEntries(await assignedAll((m, d) => matchMaterials(m, d, { minScore: 0.9 }), dataset, unknown));
    expect(strict).toEqual(all(unknown, null));
    const kept = ['Granitplatte geschliffen', 'Granite slab honed', 'Sand lime masonry standard', 'Granitplatte gebürstet'];
    expect(await assigned(kept)).toEqual({ ...all(kept, '11.015'), 'Sand lime masonry standard': '02.002' });
    expect(await assigned(['Granitplatte geschliffen grau 15 mm', 'dalle en pierre naturelle collée', 'Sand lime brick 115 mm', 'MDF Platte 19 mm'])).toEqual({
      'Granitplatte geschliffen grau 15 mm': '11.015', 'dalle en pierre naturelle collée': '11.015', 'Sand lime brick 115 mm': '02.002', 'MDF Platte 19 mm': '07.012',
    });
    // /code-review on c985c42afa: a wall is a place for every family, and abbreviations and articles are no material codes.
    const placed = { 'MDF wall': '07.012', 'MDF Wand': '07.012', 'MDF wall cladding': '07.012', 'Granitplatte Wand': '11.015', 'Granitplatte ca. 1,5 cm': '11.015',
      'Dalle de granit, ép. 1,5 cm': '11.015', 'Sand lime blocks KS XL': '02.002', 'Kalksandstein feuchtesperrender': '02.002' };
    expect(await assigned(Object.keys(placed))).toEqual(placed);
    // Astra on 8f0b696101: a qualifier between a no-entry stem and its form, and a stem pick of known words.
    const stemmed = { 'Sand lime white masonry': '02.002', 'Sand lime blanc masonry': '02.002', 'Plan de travail en granit': '21.007', 'Dalle de sol en granit': '11.015' };
    expect(await assigned(Object.keys(stemmed))).toEqual(stemmed);
    // Opus on 8f0b696101: status, type, matching thickness, stone finishes, colours and places keep the material.
    const said = { 'Granitplatte neu': '11.015', 'Sand lime brick Bestand': '02.002', 'MDF Typ A': '07.012',
      'Granitplatte Dicke 15 mm': '11.015', 'Granitplatte hellgrau': '11.015', 'Sand lime brick Innenwand': '02.002',
      'MDF Platte 25 kg': '07.012', 'Calcium silicate Stein': '02.002', 'Stein Silico-calcaire': '02.002', 'Granitplatte 3 x 4 cm': '11.015', 'Granitplatte Z.B. geschliffen': '11.015', 'Granitplatte d=15 mm': '11.015',
      // /code-review on bc967a0a58: units, dimensions, sand-lime types, fire classes, `u.`, a dashed `plan-de-travail`.
      'Granitplatte 60 cm x 60 cm': '11.015', 'Granitplatte 3 x 4 x 2 cm': '11.015', 'MDF Platte B-s1, d0': '07.012',
      'Sand lime brick KS-L 2DF': '02.002', 'Plan-de-travail en granit': '21.007', 'Plan\u2011de\u2011travail en granit': '21.007',
      // /code-review on df4caf2707: plain letters beside one another, units after a number, a modifier apostrophe.
      "Dalle en granit à l'extérieur": '11.015', 'Granitplatte 2 m x 3 m': '11.015', 'Kalksandstein λ 0.99 W/mK': '02.002', 'MDF Platte 0.1 W/mK': '07.012',
      'Dalle d\u02bcextérieur en granit': '11.015', 'Granitplatte geschliffen o.ä.': '11.015', 'Sand lime brick z.B. KS XL': '02.002', 'MDF Platte 80 µm': '07.012',
      // Mutation on 09d6ad68a9: a capital sharp s is readable.
      'Granitplatte GROẞ': '11.015',
      // /code-review on f54827b7fe: a space after an elision.
      "Dalle d' extérieur en granit": '11.015',
      // Opus and Astra on a28d8566f1: Revit `Category:Type:id` wrappers, a dimension before a symbol or fire class, `ep` before a number.
      'Casework:MDF board:123456': '07.012', 'Furniture:MDF:123456': '07.012', 'Basic Wall:MDF Partition:123456': '07.012', 'Möbel: MDF': '07.012',
      'Basic Wall:Sand lime brick 175:349051': '02.002', 'Granitplatte 2 m x 3 m, d=15 mm': '11.015', 'MDF Platte 2 m x 3 m B-s1, d0': '07.012',
      'Granitplatte ep 1,5 cm': '11.015', 'Granitplatte 1\u2212 2 cm': '11.015',
      // Opus and Astra on 715ad158c7: trademark signs, spelled-out levels, Revit categories and families, IFC layers, type marks, MDF
      // treatments and uses, Italian boards, engineering units.
      'MDF™ Platte 19 mm': '07.012', 'Erdgeschoss:MDF Platte': '07.012', '1. Obergeschoss:MDF Platte': '07.012', 'Rez-de-chaussée:Panneau MDF': '07.012',
      'Sous-sol:Brique silico-calcaire': '02.002', 'Ground Floor:Granite worktop': '21.007', 'Doors:MDF board': '07.012',
      'M_Single-Flush:MDF 0915 x 2134mm': '07.012', 'Compound Ceiling:MDF board 19mm': '07.012', 'Core:MDF board': '07.012',
      'Belag:Granite slab': '11.015', 'Granite slab:Belag': '11.015', 'T-01:MDF board': '07.012', 'MDF board T-01': '07.012', 'IW 175 MDF board': '07.012',
      'AW 01:MDF board': '07.012', 'F-02 MDF Platte': '07.012', 'MDF Platte lackiert': '07.012', 'Panneau MDF hydrofuge': '07.012',
      'MDF Sockelleiste': '07.012', 'Lastra in MDF 19 mm': '07.012', 'Pannello MDF 19 mm': '07.012', 'MDF board 15MPa': '07.012',
      'MDF board 5kN/m²': '07.012', '1er étage:Panneau MDF': '07.012',
      // Astra and Opus on 03964789a0.
      'EGGER MDF™ Platte 19 mm': '07.012', 'SWISS KRONO MDF Platte 19 mm': '07.012', 'Silka Sand lime brick 175': '02.002', 'Panneau MDF plaqué': '07.012',
      // Astra on bf6aa23f95: an EGGER texture after its décor, Stück before a dimension.
      'MDF Platte 19 mm W1000 ST9': '07.012', 'MDF Platte 19 mm:10 St. 2800 × 2070 mm': '07.012', 'MDF Platte 10 St 12 mm': '07.012', 'MDF Platte 10 St, lackiert': '07.012', 'MDF Platte 10 St lackiert': '07.012', 'MDF Platte 10 St. lackiert': '07.012', 'MDF Platte 10 St': '07.012',
      'Doors:M_Single-Flush:MDF board 19 mm': '07.012', 'EG:Türen:T-01 MDF 40 mm:lackiert': '07.012', 'Panneau MDF peint 19 mm': '07.012',
      'Piano terra:Pannello MDF laccato 19 mm': '07.012', 'MDF Türblatt': '07.012', 'MDF MR': '07.012', 'MDF CARB2': '07.012', 'MDF Eiche furniert': '07.012', 'TW 3:MDF board': '07.012',
      // Mutation on 8552e5b9a6: `λ` is in the closed set.
      'MDF Platte λ 0.1 W/mK': '07.012', 'Sand lime brick λ 0.99 W/mK': '02.002',
      // Mutation on 8552e5b9a6: a rough finish stays a qualifier beside MDF or sand-lime.
      'MDF Platte brut': '07.012', 'Sand lime brick roh': '02.002',
      // Mutation on f5af88d345: units after a number besides m, l, t, g.
      'MDF Platte 500 N': '07.012', 'Sand lime brick 230 V': '02.002',
      // Astra on 5442a61500: level and category wrappers, units glued to a number, a symbol before `≤`.
      'EG:MDF Platte:123456': '07.012', 'Étage B:MDF board:123456': '07.012', 'Level 2:Sand lime brick 175': '02.002', '1.OG:Granitplatte': '11.015', 'Level 2a:MDF Platte': '07.012',
      'Curtain Panel:Granite cladding': '11.015', 'Generic Models:MDF board': '07.012', 'MDF board 18mmx1220mmx2440mm': '07.012',
      'MDF board 20°C': '07.012', 'MDF board 2kg/m': '07.012', 'MDF board d≤20 mm': '07.012',
      // Mutations on 95a7fde020: a rough finish beside MDF or sand-lime, a plural category wrapper.
      'Sand lime brick rau': '02.002', 'MDF Platte strukturiert': '07.012', 'Floors:Granite slab': '11.015', 'Roofs:Sand lime brick': '02.002',
      // /code-review on 340e12e41b: unit and tolerance signs, `o.ä` at the end.
      'Sand lime brick λ 0.99 W/(m·K)': '02.002', 'Granitplatte geschliffen o.ä': '11.015',
      // Out of scope, as on main: no decisive key, so no character check (Opus on a28d8566f1).
      'Kalksandstein Wienerberger Łódź': '02.002', 'Brettschichtholz Fichte č': '07.002', 'Beton ΔT 20': '01.002', 'Stahl α': '06.012',
      'EPS ε': '10.004.03', 'МDF Holz PVC': '07.002' };
    expect(await assigned(Object.keys(said))).toEqual(said);
    // Opus on 8f0b696101: a key whose entry the dataset lacks decides no other entry.
    const lacking = parseDataset({ ...(readJson('./fixtures/synthetic-matcher.json') as object), materials: dataset.materials.filter((m) => !['21.007', '07.012'].includes(m.code)) });
    expect(Object.fromEntries(await assignedAll(matchMaterials, lacking, ['Granite worktop', 'MDF Platte 19 mm']))).toEqual({ 'Granite worktop': null, 'MDF Platte 19 mm': null });
  });

  it('has an oracle that rejects a look, a binder or the wrong stone form (Astra and Opus on f3d4c3b564)', () => {
    const wrong: [string, string][] = [
      ['MDF Platte GK 12.5', '07.012'], ['MDF board PU20', '07.012'], ['Pannello MDF senza formaldeide', '07.012'], ['EG PVC:MDF Platte', '07.012'], ['Granite slab:PU', '11.015'],
      ['Granite tiles without resin, ceramic', '11.015'], ['Granite tiles sealant', '11.015'], ['Granite tiles', '21.007'],
      ['Granite worktop', '11.015'], ['Granitplatte Fuge', '11.015'], ['Granite tiles mastic', '11.015'], ['Granite tiles Fugenversiegelung', '11.015'],
      ['Granitplatte Dichtmasse', '11.015'], ['Bonding agent for granite tiles', '11.015'], ['Artificial granite worktop', '21.007'],
      ['Cement backer board for granite tiles', '11.015'], ['Sand lime brick stoneware', '02.002'],
      ['MDF Sand', '07.012'], ['Granitplatte MDF', '11.015'], ['Granite tiles Holz', '11.015'], ['Granite tiles colle UF', '11.015'], ['Sand lime brick Stahlfrei', '02.002'],
      ['Granitplatte PU', '11.015'], ['Granite tiles sealant, grey', '11.015'], ['MDF colle UF Silikon', '07.012'], ['Laminat Arbeitsplatte Granit ohne Dekor', '21.007'], ['Sand lime brick mortar', '02.002'],
      // Astra on 8f0b696101: spelled abbreviations and the adhesive itself.
      ['H.P.L. granite worktop', '21.007'], ['Granite tiles + P‑U', '11.015'], ['Granite tiles + ＰＵ', '11.015'], ['Colle UF pour MDF brut', '07.012'],
      ['Granite tiles + P. U.', '11.015'], ['Granite slab Typ P U', '11.015'], ['Granite tiles + ᴘ.ᴠ.ᴄ.', '11.015'], ['Granite worktop Decke', '21.007'],
      // Opus and Astra on a28d8566f1: the oracle shared the matcher's slips.
      ['Granitplatte geflammt', '11.015'], ['Granite slab raw', '11.015'], ['Granite worktop flamed', '21.007'], ['Granite tiles + EP', '11.015'], ['Granite tiles 2K', '11.015'],
      ['Granite tiles 60P.U.', '11.015'], ["Dalle en granit type P.U. à l'extérieur", '11.015'], ['Granite plan;;de;;travail', '21.007'], ['M\u0336D\u0336F\u0336 Holz', '07.012'],
      ['🅟🅤 MDF Platte', '07.012'], ['MDF Holz: ρU', '07.012'], ['Casework:MDF board:Beton', '07.012'], ['MDF Platte \ufff9PU', '07.012'],
      ['Granite slab geflammt poliert', '11.017'], ['Granite tiles EP 25 kg', '11.015'], ['Granitplatte U. A', '11.015'],
      ['Granite plan;de;travail', '21.007'], ['Granite slab poliert', '11.015'], ['Granite slab Travail', '21.007'], ['p.v.c. granite tiles', '11.015'], ['Granite tiles P\u00adU', '11.015'],
      // Opus on 71ce31fac4: a variant finish, a sand-lime format beside stone, a lowercase code, a second form.
      ['Granitplatte cut', '11.015'], ['Granite slab polished', '11.015'], ['Granite tiles KS', '11.015'], ['h.p.l. granite worktop', '21.007'], ['Granite worktop floor', '21.007'],
    ];
    expect(wrong.filter(([n, now]) => allowedChange(n, null, now))).toEqual([]);
    const right: [string, string][] = [['Natursteinplatte ohne Dekor', '11.015'], ['Granite worktop', '21.007'], ['Natursteinarbeitsplatte', '21.007'], ['MDF colle UF', '07.012'], ['Sand lime brick ohne Mörtel', '02.002'], ['Mortar-free sand lime masonry', '02.002'], ['Sand lime brick 2DF', '02.002'], ['Sand lime brick z.B. KS XL', '02.002'], ['Granitplatte 3 x 4 cm', '11.015'], ['Granitplatte d=15 mm', '11.015'],
      ['Dalle d\'extérieur en granit', '11.015'], ['MDF Typ A', '07.012'], ['Granitplatte 60 cm x 60 cm', '11.015'], ['Granitplatte 3 x 4 x 2 cm', '11.015'],
      ['MDF Platte B-s1, d0', '07.012'], ['Sand lime brick KS-L 2DF', '02.002'], ['Plan-de-travail en granit', '21.007'], ["Dalle en granit à l'extérieur", '11.015'], ['Granitplatte 2 m x 3 m', '11.015'], ['Granite slab poliert', '11.017'], ['Granitplatte geschnitten', '11.016'], ['Panneau de fibres à densité moyenne (MDF), colle UF', '07.012'],
      // Opus and Astra on a28d8566f1: wrappers, a dimension before a symbol or fire class, `ep` before a number, a rough MDF.
      ['Casework:MDF board:123456', '07.012'], ['Basic Wall:Sand lime brick 175:349051', '02.002'], ['Granitplatte 2 m x 3 m, d=15 mm', '11.015'],
      ['MDF Platte 2 m x 3 m B-s1, d0', '07.012'], ['Granitplatte ep 1,5 cm', '11.015'], ['MDF Platte brut', '07.012'],
      ['Sand lime brick λ 0.99 W/(m·K)', '02.002'], ['Granitplatte geschliffen o.ä', '11.015']];
    expect(right.filter(([n, now]) => !allowedChange(n, null, now))).toEqual([]);
  });
});
