/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getEventListeners } from 'node:events';
import { isMainThread } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { calculate, matchMaterials, type Matcher, type MaterialQuantity } from '../src/index.js';
import { lexicalMatch } from '../src/match.js';
import { cleanMaterialName } from '../src/clean.js';
import { IMPLIES, SYNONYMS } from '../src/synonyms.js';
import { groupHintsFor } from '../src/hints.js';
import { expandSynonyms, nameAffirms, nameImplies, nameNegations, negated } from '../src/normalize.js';
import { tokens } from '../src/words.js';
import { numbers, valueGroups } from '../src/numbers.js';
import { material, synthetic } from './helpers.js';

/**
 * CPU milliseconds `run` takes, the least of three runs. The wall clock also
 * counts the time a loaded runner did not schedule us, which failed
 * merge-queue batches at 217 ms; CPU time measures the work, and the minimum
 * drops one-off GC and JIT cost (see @ifc-lite/timing-ladder for the
 * measurements). The counter is process-wide, so this needs Vitest's
 * default `forks` pool, one test file per process; a `threads` pool would
 * share the counter, and refuses here.
 */
function cpuMs(run: () => void): number {
  if (!isMainThread) throw new Error('cpuMs reads process-wide CPU time; run lca tests in the forks pool');
  let least = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(start);
    least = Math.min(least, (user + system) / 1000);
  }
  return least;
}

/** The linear-time budget, as in @ifc-lite/timing-ladder: a quadratic slip still costs seconds. */
const BUDGET_MS = 500;

const ds = synthetic();

describe('cleanMaterialName', () => {
  it.each([
    ['_Beton_C30-37_wg', 'Beton C30-37'],
    ['Stahlbeton 2816491304', 'Stahlbeton'],
    ['Holz - generisch 140-100-70', 'Holz - generisch'],
    ['h2_staal_ S235', 'staal S235'],
    ['DD staal Jordahl', 'staal Jordahl'],
    ['Floor:STB 25cm, Beton C30/37 Bodenplatte 2:2515405', 'STB 25cm, Beton C30/37 Bodenplatte 2'],
    ['Holz_140-100-70_Fichte', 'Holz Fichte'],
    ['Beton_1234567_C25', 'Beton C25'],
    ['   ', '   '],
  ])('%s -> %s', (raw, cleaned) => {
    expect(cleanMaterialName(raw)).toBe(cleaned);
  });
});

function top(name: string, ifcType?: string): string | undefined {
  return lexicalMatch({ name, ifcType }, ds, 3)[0]?.code;
}

describe('expandSynonyms', () => {
  const terms = (name: string) => expandSynonyms(name).concepts.flatMap((c) => c.terms.flat());

  it('lets a longer key consume the generic key inside it', () => {
    expect(terms('semi-rigid insulation')).not.toContain('xps');
    expect(terms('waermedaemmung weich')).not.toContain('eps');
    expect(terms('waermedaemmung weich')).toContain('glaswolle');
  });

  it('marks a name complete only when the keys explain every token', () => {
    expect(expandSynonyms('stahl').complete).toBe(true);
    expect(expandSynonyms('beton tragend').complete).toBe(false);
    expect(expandSynonyms('porenbeton').concepts).toEqual([]);
  });
});

describe('lexicalMatch', () => {
  it.each([
    ['Ortbeton - bewehrt', 'IfcSlab', '01.002'],
    ['Concrete - Cast In Situ', 'IfcSlab', '01.002'],
    ['Kalksandstein 268899148', 'IfcWallStandardCase', '02.002'],
    ['Dämmung - weich', 'IfcWall', '10.001'],
    ['Wärmedämmung weich', 'IfcWall', '10.001'],
    ['Insulation / Thermal Barriers - Semi-rigid insulation', 'IfcSlab', '10.001'],
    ['_Wärmedaemmung_druckfest_wg', 'IfcSlab', '10.004'],
    ['Steinwolle (Rockwool Fixrock033 VS)', 'IfcWall', '10.008'],
    ['h2_staal_ S235', 'IfcBeam', '06.004'],
    ['Plasterboard', 'IfcWall', '03.006'],
    ['Wood - Sheathing - plywood', 'IfcSlab', '07.012'],
    ['Dachdeckung - Bitumenbahn', 'IfcRoof', '09.003'],
  ])('%s (%s) -> %s', (name, ifcType, code) => {
    expect(top(name, ifcType)).toBe(code);
  });

  it('folds umlauts both ways, precomposed or decomposed', () => {
    expect(top('Dichtungsbahn bituminoes')).toBe('09.003');
    expect(top('D\u0061\u0308mmung - weich', 'IfcWall')).toBe('10.001');
  });

  it('treats the element type as a hint, not a filter (#13356)', () => {
    // IfcWall hints exclude metals (group 06), yet the exact steel entry still wins.
    const [best] = lexicalMatch({ name: 'Stahlprofil, blank', ifcType: 'IfcWall' }, ds, 1);
    expect(best.code).toBe('06.004');
    expect(best.score).toBeCloseTo(0.9);
  });

  it('reads numbers with lengths in mm, units ignored (#13361 review)', () => {
    expect(numbers('Beton 25 cm')).toEqual([{ value: '25', mm: '250' }]);
    expect(numbers('Beton C25/30')).toEqual([{ value: '25' }, { value: '30' }]);
    for (const eps of ['EPS200', 'EPS 200']) expect(numbers(eps), eps).toEqual([{ value: '200' }]);
    expect(numbers('Recyclingbeton 30 %')).toEqual([{ value: '30%' }]);
    // A grade is one group; a length after a slash, a word index or a repeat is not part of it.
    expect(valueGroups('Beton C25/E30')).toEqual(['25/e30']);
    expect(valueGroups('EPS 200/100mm')).toEqual(['200']);
    expect(valueGroups('EPS 200/Lage2')).toEqual(['200', '2']);
    expect(valueGroups('Beton 30/40%')).toEqual(['30', '40%']);
    expect(valueGroups('C30/37 Platte 30')).toEqual(['30/37', '30']);
    expect(valueGroups('C30/37 C30/37 EPS 200')).toEqual(['30/37', '200']);
    expect(valueGroups('Beton C30/37/XC4')).toEqual(['30/37', '4']);
    expect(valueGroups('EPS 200 / 2 Lagen')).toEqual(['200', '2']);
    expect(valueGroups('Holz 60/120')).toEqual(['60', '120']);
    // Spacing does not decide a grade; only a concrete class opens one.
    expect(valueGroups('EPS200/2 Lagen')).toEqual(['200', '2']);
    expect(valueGroups('BSH60/120')).toEqual(['60', '120']);
    expect(valueGroups('Beton C 30/37')).toEqual(['30/37']);
    expect(valueGroups('LC25/28')).toEqual(['25/28']);
    expect(valueGroups('Beton C-30/37')).toEqual(['30/37']);
    expect(valueGroups('Beton C30-37')).toEqual(['30/37']);
    expect(valueGroups('Beton C30–37')).toEqual(['30/37']);
    // A spaced dash joins no grade (`C25` stays a one-number class), nor does a dimension run.
    expect(valueGroups('Beton C25 - 30')).toEqual(['25/', '30']);
    // A class with one number keeps its slash; `RC` opens no class (Neon r9 on #13361).
    expect(valueGroups('Beton C25 XC4')).toEqual(['25/', '4']);
    expect(valueGroups('Recyclingbeton RC 25')).toEqual(['25']);
    expect(valueGroups('Kalksandstein B 150')).toEqual(['150']);
    expect(valueGroups('Kalksandstein B150')).toEqual(['150']);
    expect(valueGroups('C30')).toEqual(['30/']);
    expect(valueGroups('Leichtbeton LC25')).toEqual(['25/']);
    expect(valueGroups('Einbau 20 °C 50')).toEqual(['20', '50']);
    expect(valueGroups('Einbau 20°C50')).toEqual(['20', '50']);
    expect(valueGroups('Einbau 20° C50')).toEqual(['20', '50']);
    expect(valueGroups('Beton C-30')).toEqual(['30/']);
    expect(valueGroups('Wand Typ C 200')).toEqual(['200']);
    expect(valueGroups('Kalksandstein B 140-100-70')).toEqual(['140', '100', '70']);
    // A run that ends in a length is still a run (#13361 Neon r4).
    expect(valueGroups('Kalksandstein B 140-100-70mm')).toEqual(['140', '100']);
    expect(valueGroups('Kalksandstein B 140-100-70mm', true)).toEqual(['140', '100', '70']);
    expect(valueGroups('B 100-200-300 mm')).toEqual(['100', '200']);
    expect(valueGroups('Beton C25-30-40mm')).toEqual(['25', '30']);
    expect(valueGroups('Beton C25-30-5%')).toEqual(['25/30', '5%']);
    // A slashed grade stays whole before a dash (#13356).
    expect(valueGroups('Beton C25/E30-40')).toEqual(['25/e30', '40']);
    expect(valueGroups('Beton C25/30-40')).toEqual(['25/30', '40']);
    expect(valueGroups('Beton B 35/25')).toEqual(['35/25']);
    expect(valueGroups('Holz 18mm 60/120')).toEqual(['60', '120']);
    expect(valueGroups('Holz 40 mm 60/120')).toEqual(['60', '120']);
    expect(valueGroups('Kantholz 2x60/120')).toEqual(['2', '60', '120']);
    expect(valueGroups('Holz ca 60/120')).toEqual(['60', '120']);
    expect(valueGroups('Beton C25 / E 30')).toEqual(['25/e30']);
    // An exposure class or a second steel grade is no part of the grade.
    expect(valueGroups('Beton C30/XC4')).toEqual(['30/', '4']);
    expect(valueGroups('S235/S355')).toEqual(['235', '355']);
    // An entry's lengths count by value, so `900 mm` answers a bare `900`.
    expect(valueGroups('Ortbetonbohrpfahl, 900 mm', true)).toEqual(['900']);
    expect(valueGroups('Ortbetonbohrpfahl, 900 mm')).toEqual([]);
    for (const name of ['Platte 50m²', 'Platte 50 cm²', 'Platte 50 dm³', 'Daemmung 50 m²K/W', 'Platte 50cm2', 'Platte 50 dm3', 'Daemmung 50 m2K/W']) {
      expect(numbers(name), name).toEqual([{ value: '50' }]);
    }
    expect(numbers('Platte 120m² 2 m³')).toEqual([{ value: '120' }, { value: '2' }]);
    expect(numbers('XPS 30 kg/m3, CO2-reduziert, Platte 120m2')).toEqual([{ value: '30' }, { value: '120' }]);
    expect(numbers('Gipsplatte 12,5 mm')).toEqual([{ value: '12.5', mm: '12.5' }]);
    expect(numbers('Gipsplatte 12.50')).toEqual([{ value: '12.5' }]);
    // de/fr names use the decimal comma, so `1,000 mm` is 1 mm, not a thousand.
    expect(numbers('Rohr 1,000 mm')).toEqual([{ value: '1', mm: '1' }]);
  });

  it('ends a negation only at ;() or a comma or spaced dash between words (#13356)', () => {
    expect(numbers('Daemmung ohne Kaschierung, EPS 200')).toEqual([{ value: '200' }]);
    expect(numbers('Beton C25/30 (ohne Bewehrung 10 cm)')).toEqual([{ value: '25' }, { value: '30' }]);
    expect(tokens('Beton ohne, EPS')).toEqual(['beton', 'eps']);
    // Anything else continues it: too much stripped costs precision, too little picks what is lacking.
    expect(numbers('Beton ohne 2,5% Bewehrung C25/30')).toEqual([]);
    expect(tokens('Beton ohne 2%, EPS')).toEqual(['beton']);
    expect(tokens('Beton ohne zus. Bewehrung & Putz')).toEqual(['beton']);
    expect(tokens('Beton ohne Bewehrung 25 - Kalksandstein')).toEqual(['beton']);
    expect(tokens('Beton ohne 10cm - 20cm Bewehrung')).toEqual(['beton']);
    expect(tokens('Mauerwerk ohne Putz -Kalksandstein')).toEqual(['mauerwerk']);
    expect(tokens('Mauerwerk ohne Putz/Gips')).toEqual(['mauerwerk']);
    expect(tokens('Beton ohne10cm Bewehrung')).toEqual(['beton']);
    expect(tokens('Beton_ohne_Bewehrung')).toEqual(['beton']);
    expect(tokens('Sansevieria')).toEqual(['sansevieria']);
  });

  it('cleans and matches a long authored name in linear time (Astra round 2 on #13361)', () => {
    const n = 40_000;
    for (const name of [`x${'_'.repeat(n)}x`, `x${' '.repeat(n)}x`, `Beton ${'/'.repeat(n)}x`, `${'1'.repeat(n)}-`, `x,${' '.repeat(n)}x`, 'nix '.repeat(n / 4), 'ohne:'.repeat(n / 5), `${'('.repeat(n)}1234567${')'.repeat(n)}`, `Beton:${'ohne:'.repeat(n / 10)}${'Putz '.repeat(n / 10)}`, 'A'.repeat(n)]) {
      expect(cpuMs(() => lexicalMatch({ name }, ds)), name.slice(0, 12)).toBeLessThan(BUDGET_MS);
    }
    // Cleaning drops long digit runs as ids, so read them directly.
    for (const name of ['1'.repeat(n), 'c1 / '.repeat(n / 5), `c1${' '.repeat(n)}/2`, `c1 /${' '.repeat(n)}q2`]) {
      expect(cpuMs(() => valueGroups(name)), name.slice(0, 12)).toBeLessThan(BUDGET_MS);
    }
  });

  it('strips a long negated phrase in linear time (/simplify on #13361)', () => {
    const ms = cpuMs(() => {
      expect(numbers(`Beton ohne ${'1.'.repeat(20_000)})`)).toEqual([]);
      negated(`Beton ohne Putz 10 und 2${' '.repeat(40_000)}x`);
    });
    expect(ms).toBeLessThan(1000);
  });

  it('breaks a word tie on the numbers in the name (#13361 review)', () => {
    const variant = (base: string, code: string, name: string) => ({ ...material(ds, base), code, name: { de: name, fr: name } });
    const top1 = (name: string, ifcType: string, ...extra: ReturnType<typeof variant>[]) =>
      lexicalMatch({ name, ifcType }, { ...ds, materials: [...ds.materials, ...extra] }, 1)[0].code;
    const eps = [variant('10.004', '10.901', 'EPS 100'), variant('10.004', '10.902', 'EPS 200')];
    expect(top1('EPS 200', 'IfcSlab', ...eps)).toBe('10.902');
    expect(top1('EPS 100', 'IfcSlab', ...eps)).toBe('10.901');
    expect(top1('EPS200', 'IfcSlab', ...eps)).toBe('10.902');
    // A shared number beats a shorter name, in any language (#13361 review).
    expect(top1('EPS 200', 'IfcSlab', variant('10.004', '10.901', 'EPS 100'), variant('10.004', '10.902', 'EPS 200 recycle'))).toBe('10.902');
    expect(top1('EPS 200', 'IfcSlab', variant('10.004', '10.901', 'EPS 100'), { ...variant('10.004', '10.902', 'EPS 200'), name: { de: 'EPS 200', fr: 'EPS 200 panneau' } })).toBe('10.902');
    // A grade counts only as a whole: `C30/37` shares nothing with a `C25/E30` mix (#13368 review).
    expect(top1('Hochbaubeton C30/37', 'IfcSlab', variant('01.002', '01.940', 'Hochbaubeton NovoCon C25/E30'))).toBe('01.002');
    // Entries are grouped too: neither a lone 30 nor C25/30 is the E30 of that mix (KBOB 9.0 01.002.08).
    for (const name of ['Concrete C30', 'Beton C30-37', 'Hochbaubeton C25/30']) {
      expect(top1(name, 'IfcSlab', variant('01.002', '01.940', 'Hochbaubeton NovoCon Light C25/E30')), name).toBe('01.002');
    }
    expect(top1('Hochbaubeton C25/E30', 'IfcSlab', variant('01.002', '01.940', 'Hochbaubeton NovoCon Light C25/E30'))).toBe('01.940');
    // A stray index does not cancel the fit: `Lage 2`, `Bodenplatte 2`.
    expect(top1('EPS 200 Lage 2', 'IfcSlab', ...eps)).toBe('10.902');
    for (const name of ['EPS 200/100mm', 'EPS 200/Lage2']) expect(top1(name, 'IfcSlab', ...eps), name).toBe('10.902');
    const grades = [variant('01.002', '01.941', 'Hochbaubeton C25/30'), variant('01.002', '01.942', 'Hochbaubeton C30/37')];
    expect(top1('Hochbaubeton C30/37 Bodenplatte 2', 'IfcSlab', ...grades)).toBe('01.942');
    expect(top1('Hochbaubeton C30-37', 'IfcSlab', ...grades)).toBe('01.942');
    // Spec figures of its own do not cost an entry its shared number, in either language.
    expect(top1('EPS 200', 'IfcSlab', variant('10.004', '10.901', 'EPS 100'), variant('10.004', '10.902', 'EPS 200 30 kg/m3 0.033'))).toBe('10.902');
    expect(top1('EPS 200', 'IfcSlab', variant('10.004', '10.901', 'EPS 100'), { ...variant('10.004', '10.902', 'EPS 200'), name: { de: 'EPS 200', fr: 'EPS 200 2 couches 30 mm' } })).toBe('10.902');
    expect(top1('Hochbaubeton C25/30', 'IfcSlab', variant('01.002', '01.943', 'Hochbaubeton C30/37'), variant('01.002', '01.944', 'Hochbaubeton C25/30 mit 2% Fasern 10 cm'))).toBe('01.944');
    // With no number in the query, the shorter name still wins (`Parkett Eiche` on KBOB 9.0).
    expect(top1('Silikatstein', 'IfcWall', variant('02.002', '02.901', 'Silikatstein 2-Schicht'), variant('02.002', '02.902', 'Silikatstein weiss gross'))).toBe('02.901');
    // A percentage only matches a percentage: C25/30 is no 30% recycled share.
    const recycled = [variant('01.002', '01.931', 'Hochbaubeton 30% Recycling'), variant('01.002', '01.932', 'Hochbaubeton 50% Recycling')];
    expect(top1('Hochbaubeton C25/30', 'IfcSlab', recycled[0])).toBe('01.002');
    expect(top1('Hochbaubeton 50 %', 'IfcSlab', ...recycled)).toBe('01.932');
    expect(top1('Hochbaubeton 30 %', 'IfcSlab', variant('01.002', '01.933', 'Hochbaubeton C25/30'), recycled[0])).toBe('01.931');
    // Siblings with more numbers still win when they share them.
    const boards = [variant('03.006', '03.901', 'Gipskartonplatte 12.5'), variant('03.006', '03.902', 'Gipskartonplatte 2x12.5')];
    expect(top1('Gipskartonplatte 2x12.5', 'IfcWall', ...boards)).toBe('03.902');
    // A bare number finds the same value with a unit; lengths compare in mm.
    const piles = [variant('01.002', '00.914', 'Bohrpfahl 900 mm'), variant('01.002', '00.915', 'Bohrpfahl 1200 mm')];
    expect(top1('Bohrpfahl 1200', 'IfcPile', ...piles)).toBe('00.915');
    expect(top1('Bohrpfahl 1.2 m', 'IfcPile', ...piles)).toBe('00.915');
    // A length never matches a grade: `Beton 25cm` keeps the plain entry over a C25/30 variant.
    // (A bare `Beton 25` may pick the variant: 25 is a common grade.)
    const plain = material(ds, '01.002');
    const graded = { ...plain, code: '01.902', name: { de: `${plain.name.de} C25/30`, fr: `${plain.name.fr} C25/30` } };
    expect(top1('Beton 25cm', 'IfcSlab', graded)).toBe('01.002');
    // An explicit length outranks a bare number from a grade (Astra round 2 on #13361).
    const slabs = [variant('01.002', '01.920', `${plain.name.de} 25 cm`), variant('01.002', '01.925', `${plain.name.de} 20 cm`)];
    for (const name of ['Beton C25/30 200 mm', 'Beton C25/30 20 cm', 'Beton C25/30 0.2 m']) expect(top1(name, 'IfcSlab', ...slabs), name).toBe('01.925');
  });

  it('reads element types in STEP case and ignores prototype keys (#13361 review)', () => {
    expect(groupHintsFor('IFCWALLSTANDARDCASE')).toEqual(groupHintsFor('IfcWall'));
    expect(groupHintsFor('IfcStairFlight')).toEqual(groupHintsFor('IfcStair'));
    expect(groupHintsFor('IfcWall')).not.toEqual([]);
    expect(groupHintsFor('constructor')).toEqual([]);
  });

  it('rejects a negative or fractional topK (#13361 review)', async () => {
    const shares: MaterialQuantity[] = [{ elementId: 1, materialName: 'Beton', quantities: { m3: 1 } }];
    await expect(matchMaterials(shares, ds, { topK: -1 })).rejects.toThrow(RangeError);
    await expect(matchMaterials(shares, ds, { topK: 1.5 })).rejects.toThrow(RangeError);
  });

  it('returns nothing for a name with no usable tokens', () => {
    expect(lexicalMatch({ name: '12 - 3' }, ds)).toEqual([]);
  });

  it('scores stay in 0..1 and come sorted', () => {
    const c = lexicalMatch({ name: 'Beton Betonfertigteil Werk Normalbeton' }, ds, 16);
    expect(c.every((x) => x.score > 0 && x.score <= 1)).toBe(true);
    expect(c.map((x) => x.score)).toEqual(c.map((x) => x.score).sort((a, b) => b - a));
  });
});

describe('matchMaterials', () => {
  it('feeds calculate through the default lexical matcher (Astra on #13361)', async () => {
    const authored: MaterialQuantity[] = [
      { elementId: 1, materialName: 'Beton', quantities: { m3: 1 } },
      { elementId: 2, materialName: 'Brettschichtholz', quantities: { m3: 1 } },
    ];
    const { assignments } = await matchMaterials(authored, ds);
    const result = calculate(authored, ds, assignments);
    expect(result.rows.map((r) => r.code)).toEqual(['01.002', '07.003']);
    // 2300 kg x 0.1 + 470 kg x 0.3 kg CO2-eq/kg.
    expect(result.totals.gwp.total).toBeCloseTo(371);
    expect(result.incompleteRows).toBe(0);
  });

  const matched = async (materialName: string) => {
    const result = await matchMaterials([{ elementId: 1, materialName, quantities: { kg: 100 } }], ds);
    return { code: result.assignments.get(materialName)?.code, listed: result.matches[0].candidates.map((c) => c.code) };
  };
  const assigned = async (materialName: string) => (await matched(materialName)).code;

  it('never matches a material on what it lacks (Astra on #13361)', async () => {
    // "Hochbaubeton (ohne Bewehrung)" names no reinforcement, so rebar goes to the steel entry.
    expect(await assigned('Bewehrung B500B')).toBe('01.050');
    expect(await assigned('Bewehrungsstahl')).toBe('01.050');
    expect(await assigned('Beton ohne Bewehrung')).toBe('01.002');
    expect(await assigned('Mauerwerk ohne Putz - Kalksandstein')).toBe('02.002');
    expect(await assigned('Mauerwerk ohne Putz — Kalksandstein')).toBe('02.002');
    expect(await assigned('Daemmung ohne Kaschierung, EPS')).toBe('10.005');
    expect(await assigned('Beton sans l’armature')).toBe('01.002');
    expect(await assigned('Beton ohne-Bewehrung')).toBe('01.002');
    // A plain `und` may join an affirmed word: both are excluded, but the name is only listed.
    expect(await matched('Beton ohne Daemmung und Bewehrung')).toEqual({ code: undefined, listed: expect.arrayContaining(['01.002']) });
    expect(await assigned('Beton ohne 2,5% Bewehrung')).toBe('01.002');
    expect(await assigned('Ohne Material')).toBeUndefined();
    expect(await assigned('Material')).toBeUndefined();
  });

  it('excludes Bitumenbahn by its synonym (Neon r12 on #13361)', async () => {
    const epdm = { ...ds, materials: [...ds.materials, { ...material(ds, '09.003'), code: '09.901', name: { de: 'Dichtungsbahn EPDM', fr: 'Lé d’étanchéité EPDM' } }] };
    const roof = async (materialName: string, dataset = ds) =>
      (await matchMaterials([{ elementId: 1, materialName, ifcType: 'IfcRoof', quantities: { kg: 1 } }], dataset)).assignments.get(materialName)?.code;
    for (const name of ['Dachdeckung ohne Bitumenbahn', 'Dichtungsbahn ohne Bitumenbahn']) {
      expect(nameNegations(name).excluded, name).toContain('dichtungsbahn bituminoes');
      expect(await roof(name), name).not.toBe('09.003');
    }
    expect(await roof('Dichtungsbahn ohne Bitumenbahn', epdm)).toBe('09.901');
  });

  it('excludes Rigipsplatte by its synonym (Neon r12 on #13361)', async () => {
    expect(nameNegations('Wand ohne Rigipsplatte').excluded).toContain('gipskartonplatte');
    // `Trockenbau` has two alternatives and affirms neither, so it spares no Gipskartonplatte.
    for (const [name, word] of [['Trockenbau ohne Rigipsplatte', 'rigipsplatte'], ['Trockenbau ohne Rigips', 'rigips']]) {
      expect(nameNegations(name), name).toEqual({ excluded: [word, 'gipskartonplatte'], swallowed: [], unclear: false });
      expect(await assigned(name), name).not.toBe('03.006');
    }
  });

  it('excludes only what the name lacks, in every spelling (Neon r3 on #13361)', async () => {
    // A negated synonym never drops what the rest of the name affirms.
    expect((await matched('Dichtungsbahn ohne EPDM')).listed).toContain('09.003');
    expect(nameNegations('Mauerwerk ohne Brick').excluded).toEqual(['brick', 'backstein']);
    // Synonyms come from the negated word, not from the words it may have swallowed.
    expect(nameNegations('Mauerwerk ohne Putz / Concrete').excluded).toEqual(['putz']);
    // A line break reads like a space, also inside `:` parts.
    expect(negated('Beton ohne\nBewehrung').excluded).toContain('bewehrung');
    expect(await assigned('Wall:Waermedaemmung ohne Kaschierung\nund EPS')).toBeUndefined();
    // What one `:` part affirms holds in the others.
    expect((await matched('Wall:Dichtungsbahn:ohne EPDM')).listed).toContain('09.003');
    expect(nameNegations('Kalksandstein ohne Putz:Dichtungsbahn ohne EPDM').excluded).not.toContain('dichtungsbahn');
    expect(nameNegations('Kalksandstein ohne Putz:Dichtungsbahn ohne EPDM').excluded).toEqual(expect.arrayContaining(['putz', 'epdm']));
    // A negated `:` part is never kept as the material.
    expect((await matched('Wall:Polystyrol:ohne Glaswolle')).listed.length).toBeGreaterThan(0);
    expect((await matched('Mauerwerk ohne: Beton')).listed).not.toContain('01.002');
    expect((await matched('Mauerwerk ohne:#1234567:Beton')).listed).not.toContain('01.002');
    // A negation ends at `;`, so the material after it still names the part.
    expect(cleanMaterialName('Wall:Ohne Putz; Beton:Exterior')).toBe('Ohne Putz; Beton');
    expect(cleanMaterialName('Wall:Ohne Putz - Beton:Exterior')).toBe('Ohne Putz - Beton');
    // A decimal comma does not end it.
    expect(cleanMaterialName('Wall:Ohne 2,5 cm Daemmung:Exterior')).toBe('Wall:Ohne 2,5 cm Daemmung:Exterior');
    // Parts a dangling keyword joins affirm only as one text.
    expect(nameNegations('Holz ohne Putz und:Steel').excluded).toEqual(expect.arrayContaining(['steel', 'stahlprofil']));
    expect(nameNegations('Mauerwerk ohne: Putz; Beton')).toMatchObject({ excluded: ['putz'], unclear: false });
    // Every German declension of kein; French `pas` stays a noun (`pas de vis`).
    expect(await assigned('Beton mit keiner Bewehrung')).toBe('01.002');
    expect(negated('Vis acier pas de vis').excluded).toEqual([]);
    // An excluded word also drops the compounds that contain it.
    expect((await matched('Beton ohne Stahl')).listed).not.toContain('01.050');
  });

  it('reads a negated synonym from its head and carries over conjunctions (Neon r4 on #13361)', async () => {
    // Synonyms start at the negated head: the swallowed `cast in situ` adds none, `timber` keeps `holz` next to `wood`.
    expect(nameNegations('Beton ohne Putz / cast in situ').excluded).toEqual(['putz']);
    expect(nameNegations('Beton ohne Timber / Wood').excluded).toEqual(expect.arrayContaining(['timber', 'holz']));
    expect(nameNegations('Holz ohne cast in situ').excluded).toEqual(expect.arrayContaining(['hochbaubeton']));
    // Only a key that heads the negated compound counts: rebar for `Stahlbetonbewehrung`, nothing for
    // the modifier of `Bewehrungsmatten` or `Stahlbeton…` (Neon r11 on #13361).
    expect(negated('Holz ohne Stahlbetonbewehrung').excluded).toContain('armierungsstahl');
    expect(negated('Holz ohne Stahlbetonbewehrung').excluded).not.toContain('hochbaubeton');
    expect(negated('Stahlbeton ohne Bewehrungsmatten').excluded).not.toContain('armierungsstahl');
    // Rebar named as steel or iron is the rebar itself (/code-review on c7ff89b9a2).
    for (const authored of ['Beton ohne Bewehrungsstahl', 'Stahlbeton ohne Bewehrungseisen']) {
      expect(negated(authored).excluded, authored).toContain('armierungsstahl');
      expect(nameAffirms(authored), authored).not.toContain('armierungsstahl');
    }
    // Cleaning and the reader agree on what dangles (/code-review on 35f6382667).
    expect(cleanMaterialName('Wall:Mauer ohne ø:Glaswolle')).toBe('Glaswolle');
    expect(cleanMaterialName('Wall:EPS200ohne:Glaswolle')).toBe('Glaswolle');
    // Both split an abbreviation off a case join the same way: `Beton` is negated here (/code-review on 96b9fe0691).
    expect(cleanMaterialName('Wall:Mauer ohneXPSBeton:Glaswolle')).toBe('Glaswolle');
    // A part ending on a conjunction inside a negation carries it into the next part, so that part is never kept.
    for (const name of ['Wall:Polystyrol sans XPS ni:Glaswolle', 'Wall:Polystyrol ohne XPS noch:Glaswolle', 'Wall:Polystyrol ohne XPS und:Glaswolle']) {
      expect(cleanMaterialName(name), name).not.toBe('Glaswolle');
      expect((await matched(name)).listed, name).not.toContain('10.001');
    }
    // A carried part affirms nothing, even when it carries on itself.
    expect(nameNegations('Kalksandstein ohne:Brick ohne:Beton').excluded).toEqual(expect.arrayContaining(['brick', 'backstein']));
    expect((await matched('Kalksandstein ohne:Brick ohne:Beton')).listed).not.toContain('02.001');
    // `rebar` names reinforcement, so a model matcher cannot return it for `without rebar`.
    expect(negated('Concrete without rebar').excluded).toContain('armierungsstahl');
    // A line break inside a `:` part still negates, and every case of kein counts.
    expect(cleanMaterialName('Wall:Polystyrol:ohne\nGlaswolle')).toBe('Wall:Polystyrol:ohne Glaswolle');
    expect(negated('Beton mit keinem Stahl').excluded).toContain('stahl');
    expect(negated('Beton keines Stahls').excluded).toContain('stahls');
  });

  it('bounds a negated head to its word, at any length (Neon r5 on #13361)', async () => {
    // A 40k-character head neither throws nor builds a regex from the name.
    expect(() => negated(`Beton ohne ${'a'.repeat(40_000)}`)).not.toThrow();
    // A digit ends the head: what follows was swallowed and adds no synonyms.
    expect(nameNegations('Beton ohne Putz200cast in situ').excluded).toEqual(['putz']);
    expect(nameNegations('Beton ohne Putz10mmStahlbeton').excluded).toEqual(['putz']);
    expect((await matched('Beton ohne Putz200Concrete')).listed).toContain('01.002');
    // Digits separate words since #13368, in the head and in expandSynonyms alike: `2hout` reads `hout`.
    expect(negated('Beton ohne 2hout').excluded).toContain('holz');
    // `;` closes the negation, so the part after `und:` is affirmed; a French `, ni:` carries.
    expect(cleanMaterialName('Wall:Mauer ohne XPS; und:Glaswolle')).toBe('Glaswolle');
    expect(cleanMaterialName('Wall:Mauerwerk sans armature, ni:Beton')).not.toBe('Beton');
    expect((await matched('Wall:Mauerwerk sans armature, ni:Beton')).listed).not.toContain('01.002');
  });

  it('excludes an abbreviation glued into a product name (Neon r5 on #13361)', async () => {
    const glued = { ...material(ds, '10.004'), code: '10.904', name: { de: 'Polystyrol XPSDämmplatte', fr: 'Polystyrène XPSpanneau' } };
    const withGlued = { ...ds, materials: [...ds.materials, glued] };
    const listed = (name: string) => lexicalMatch({ name }, withGlued, 20).map((c) => c.code);
    expect(listed('Polystyrol ohne XPS')).not.toContain('10.904');
    // Only a known abbreviation glued to a word: `Ton` is no part of `Beton`, `eps` no part of `Steps`.
    const steps = { ...material(ds, '10.001'), code: '10.906', name: { de: 'Glaswolle Steps', fr: 'Laine de verre Steps' } };
    expect(lexicalMatch({ name: 'Glaswolle ohne EPS' }, { ...ds, materials: [...ds.materials, steps] }, 20).map((c) => c.code)).toContain('10.906');
    expect(listed('Beton ohne Ton')).toContain('01.002');
  });

  // A matcher that always offers `code` first, so only the assignment checks decide.
  const forced = (code: string, materialName: string, dataset = ds) =>
    matchMaterials([{ elementId: 1, materialName, quantities: { kg: 1 } }], dataset, { matcher: { match: () => Promise.resolve([{ code, score: 1 }]) } });
  const run = (materialName: string) => forced('01.002', materialName);
  const lacking = (name: string) => ({ ...material(ds, '02.001'), code: '02.905', name: { de: name, fr: name } });
  const lackRun = async (entry: string, materialName: string) =>
    (await forced('02.905', materialName, { ...ds, materials: [...ds.materials, lacking(entry)] })).assignments.get(materialName);
  const plain = { ...material(ds, '10.001'), code: '10.905', name: { de: 'Daemmung (ohne XPS)', fr: 'Isolation (sans XPS)' } };
  const xpsRun = async (materialName: string) => (await forced('10.905', materialName, { ...ds, materials: [...ds.materials, plain] })).assignments.get(materialName);
  const assignedTo = async (materialName: string) => (await run(materialName)).assignments.get(materialName);
  /** The synthetic dataset plus concrete entries named `[code, de, fr = de]`. */
  const concrete = (...entries: [code: string, de: string, fr?: string][]) =>
    ({ ...ds, materials: [...ds.materials, ...entries.map(([code, de, fr = de]) => ({ ...material(ds, '01.002'), code, name: { de, fr } }))] });

  it('never auto-assigns an entry that lacks what the name affirms (Neon r5 on #13361)', async () => {
    // `Hochbaubeton (ohne Bewehrung)` is listed for reinforced concrete, since KBOB books the rebar apart, but not assigned.
    const reinforced = await run('Beton mit Bewehrung');
    expect(reinforced.assignments.get('Beton mit Bewehrung')).toBeUndefined();
    expect(reinforced.matches[0].candidates.map((c) => c.code)).toEqual(['01.002']);
    expect(await assignedTo('Beton')).toEqual({ code: '01.002' });
    // A compound affirms the word it contains; a key with alternatives lacks none of them (/code-review on 3882c99b6a).
    expect(await lackRun('Backstein (ohne Putz)', 'Backstein mit Kalkputz')).toBeUndefined();
    expect(await lackRun('Mauerwerk (ohne Waermedaemmung)', 'Mauerwerk Polystyrol extrudiert')).toEqual({ code: '02.905' });
    // A negated word that names an Object.prototype key is a word like any other (/code-review on 00d04efedc).
    expect(negated('Beton ohne constructor').excluded).toEqual(['constructor']);
    expect(await lackRun('Backstein (ohne constructor)', 'Backstein')).toEqual({ code: '02.905' });
    // A synonym affirms too (/code-review on 8d4ac361f0).
    expect(await assignedTo('Concrete with rebar')).toBeUndefined();
    // A spelled-out lack needs all its words: `ohne XPS` lacks `polystyrol extrudiert`.
    expect(await xpsRun('Polystyrol extrudiert')).toBeUndefined();
    expect(await assigned('Hochbaubeton')).toBe('01.002');
  });

  it('reads what every `:` part affirms before assigning (Neon r6 on #13361)', async () => {
    for (const name of ['Beton:Bewehrung', 'Beton:mit Bewehrung', 'Wall:Beton:mit Bewehrung', 'Slab:Concrete with rebar:Beton', 'Beton ohne Putz:Bewehrung']) {
      expect(await assignedTo(name), name).toBeUndefined();
    }
    // A part a dangling keyword carries into affirms nothing, nor does a negation.
    for (const name of ['Wall:Beton ohne:Bewehrung', 'Wall:Beton:ohne Bewehrung', 'Wall:Beton ohne Bewehrung:Exterior', 'Beton ohne (1234567) Bewehrung']) {
      expect(await assignedTo(name), name).toEqual({ code: '01.002' });
    }
  });

  it('keeps what a carried part affirms past its own keyword (Neon r7 on #13361)', async () => {
    // Single carries, and chained ones: `Putz ohne:Farbe, Bewehrung` still affirms Bewehrung.
    for (const name of ['Beton ohne:Putz, Bewehrung', 'Beton mit Bewehrung ohne:Putz', 'Beton ohne:Putz ohne:Farbe, Bewehrung', 'Beton ohne:Putz ohne:Farbe; mit Bewehrung', 'Beton ohne:Putz ohne:Farbe - Bewehrung', 'Beton ohne:Putz ohne:Farbe (mit Bewehrung)', 'Wall:Beton:ohne:Putz ohne:Farbe, Bewehrung']) {
      expect(await assignedTo(name), name).toBeUndefined();
    }
    expect(await assignedTo('Beton ohne:Putz ohne:Bewehrung')).toEqual({ code: '01.002' });
    // A carry that dangles on a conjunction keeps its object negated (/code-review on 9a52983495); a plain `und` list stays unclear, as in one part.
    expect(await assignedTo('Beton ohne:Putz ohne Farbe noch:Bewehrung')).toEqual({ code: '01.002' });
    expect(await assignedTo('Beton ohne:Putz ohne Farbe und:Bewehrung')).toBeUndefined();
    // A carried keyword's trailing mark is no delimiter (Neon r8 on #13361).
    for (const name of ['Beton ohne:Putz ohne,:Bewehrung', 'Beton ohne:Putz ohne -:Bewehrung']) expect(await assignedTo(name), name).toEqual({ code: '01.002' });
    expect(nameNegations('Beton ohne:Putz ohne,:EPDM, Dichtungsbahn').excluded).not.toContain('dichtungsbahn');
    // An affirmed Dichtungsbahn spares the synonym a negated EPDM implies.
    for (const name of ['Dichtungsbahn ohne:EPDM', 'Beton ohne:Putz ohne:EPDM, Dichtungsbahn']) expect(nameNegations(name).excluded, name).not.toContain('dichtungsbahn');
  });

  it('reads rebar in Stahlbeton, and spares a synonym in a compound but not the word itself (Neon r7 on #13361)', async () => {
    expect(Object.keys(IMPLIES).filter((k) => !Object.hasOwn(SYNONYMS, k))).toEqual([]);
    expect(await assignedTo('Stahlbeton')).toBeUndefined();
    expect((await run('Stahlbeton')).matches[0].candidates.map((c) => c.code)).toEqual(['01.002']);
    expect(nameNegations('Kunststoffdichtungsbahn ohne EPDM').excluded).not.toContain('dichtungsbahn');
    // Only a compound headed by the synonym spares it, and an implied word never does; a negated implied word is not affirmed (/code-review on 9a52983495).
    expect(nameNegations('Stahlbeton without steel').excluded).toContain('stahl');
    expect(nameNegations('Stahlbeton ohne Bewehrung').excluded).toContain('armierungsstahl');
    expect(await assignedTo('Stahlbeton ohne Bewehrung')).toEqual({ code: '01.002' });
    // A reinforced participle implies rebar as a whole word only (thread Divr0 on #13361).
    for (const name of ['Ortbeton - bewehrt', 'Beton bewehrter', 'Beton, bewehrtes', 'Reinforced concrete', 'Low-carbon reinforced concrete', 'Armierter Beton', 'Beton, stahlbewehrt', 'Beton Stahlgewebe-armiert', 'Baustahlgewebe-bewehrter Beton', 'Putz Drahtgewebe bewehrt', 'Beton, stahlarmiert', 'Ortbeton armiert']) expect(await assignedTo(name), name).toBeUndefined();
    for (const name of ['Unbewehrter Beton', 'Ortbeton - unbewehrt', 'Unreinforced concrete', 'Ortbeton unarmiert', 'Beton un-bewehrt', 'GFK-bewehrter Beton', 'Ortbeton - bewehrt ohne Bewehrung', 'Beton CO2-arme Rezeptur']) expect(await assignedTo(name), name).toEqual({ code: '01.002' });
    // A denial or a fibre before the word cancels it.
    for (const name of ['Beton nicht bewehrt', 'Non-reinforced concrete', 'Fibre-reinforced concrete', 'Textile-reinforced concrete', 'Fiberglass reinforced concrete', 'Glasfaser bewehrter Beton', 'Beton Glasvlies-armiert', 'Beton Gewebe-armiert', 'Stahlfaser bewehrter Beton', 'Glasfasern-bewehrter Beton']) expect(await assignedTo(name), name).toEqual({ code: '01.002' });
    // Only across spaces or a hyphen: a comma, a number or a negated span ends the reach (Neon r10 on #13361).
    // Any whitespace is a space, in a `:` part too, which cleaning does not collapse (/code-review on 8ccc27262f).
    for (const name of ['Beton nicht\u202fbewehrt', 'Wall:Beton nicht\u202fbewehrt', 'Wall:Beton nicht\nbewehrt']) expect(nameImplies(name), name).toEqual([]);
    for (const name of ['Beton nicht-bewehrt', 'Beton Glasfaser-bewehrt', 'Non–reinforced concrete', 'GFK‑bewehrter Beton', 'Beton nicht−bewehrt', 'Beton nicht\u00adbewehrt', 'Fibreglass reinforced concrete']) expect(await assignedTo(name), name).toEqual({ code: '01.002' });
    for (const name of ['Beton nicht, bewehrt', 'Beton sichtbar: nicht, bewehrt', 'Beton nicht; bewehrt', 'Beton (nicht), bewehrt', 'Beton nicht 200 bewehrt', 'Beton nicht ohne Putz, bewehrt', 'Beton nicht ohne:Putz, bewehrt', 'Beton nicht ohne Putz - bewehrt', 'Beton nicht - bewehrt', 'Beton sichtbar: nicht - bewehrt', 'Beton nicht — bewehrt']) {
      expect(await assignedTo(name), name).toBeUndefined();
    }
    // Any part that affirms the negated word makes the name unclear, a dropped wrapper label too.
    for (const name of ['Beton ohne Stahl:Stahl', 'Steel Frame:Beton ohne Steel']) expect(nameNegations(name).unclear, name).toBe(true);
    // An inflected compound head spares too (/code-review on e7a31f998b).
    expect(nameNegations('Kunststoffdichtungsbahnen ohne EPDM').excluded).not.toContain('dichtungsbahn');
    // A word too short for a compound spares nothing it ends (Neon r8 on #13361).
    expect(nameNegations('Steps ohne rigid insulation').excluded).toContain('polystyrol expandiert eps');
    const compound = { ...material(ds, '10.001'), code: '09.901', name: { de: 'Kunststoffdichtungsbahn', fr: 'Kunststoffdichtungsbahn' } };
    expect(lexicalMatch({ name: 'Kunststoffdichtungsbahn ohne EPDM' }, { ...ds, materials: [...ds.materials, compound] }, 20).map((c) => c.code)).toContain('09.901');
    // A name that negates a word it affirms spares nothing and never assigns.
    for (const [name, word] of [['EPDM ohne EPDM', 'dichtungsbahn gummi epdm'], ['Stainless steel without steel', 'stahl'], ['Beton ohne Beton', 'beton'], ['Stahl ohne Stahl', 'stahl']]) {
      const n = nameNegations(name);
      expect(n.excluded, name).toContain(word);
      expect(n.unclear, name).toBe(true);
    }
  });

  it('never assigns an entry whose numbers all differ from the name (thread DiVzh on #13361)', async () => {
    const eps = (code: string, de: string) => ({ ...material(ds, '10.004'), code, name: { de, fr: de } });
    const grades = { ...ds, materials: [...ds.materials, eps('10.910', 'EPS 100 Dämmplatte'), eps('10.911', 'EPS 200')] };
    const offered = async (materialName: string, code: string, dataset = grades) =>
      (await forced(code, materialName, dataset)).assignments.get(materialName);
    const lexicalRun = (dataset: typeof grades) => matchMaterials([{ elementId: 1, materialName: 'EPS 200 Dämmplatte', quantities: { kg: 1 } }], dataset);
    // The lexical matcher ranks EPS 100 Dämmplatte first; the name stays unresolved with EPS 200 listed.
    const lexical = await lexicalRun(grades);
    expect(lexical.assignments.size).toBe(0);
    expect(lexical.matches[0]?.candidates.map((c) => c.code)).toContain('10.911');
    // A conflict never hands the name to another material that ranked below it.
    const fibre = { ...grades, materials: [...grades.materials.filter((m) => m.code !== '10.911'), eps('10.920', 'Holzfaser Dämmplatte')] };
    const promoted = await lexicalRun(fibre);
    expect(promoted.matches[0]?.candidates.map((c) => c.code)).toContain('10.920');
    expect(promoted.assignments.size).toBe(0);
    expect(await offered('EPS 200 Dämmplatte', '10.910')).toBeUndefined();
    expect(await offered('EPS 200 Dämmplatte', '10.911')).toEqual({ code: '10.911' });
    // An entry's length is no class: `200 mm` does not answer the class of `EPS 200`.
    expect(await offered('EPS 200 Dämmplatte', '10.912', { ...grades, materials: [...grades.materials, eps('10.912', 'EPS 100 Dämmplatte 200 mm')] })).toBeUndefined();
    // An entry without a grade or value never conflicts.
    expect(await offered('Beton C25/30', '01.002')).toEqual({ code: '01.002' });
    const slabs = concrete(['01.925', 'Beton 20 cm'], ['01.926', 'Beton 30 cm']);
    expect(await offered('Beton C25/30 200 mm', '01.925', slabs)).toEqual({ code: '01.925' });
    // Lengths alone never conflict: a grade or a thickness against a thickness.
    expect(await offered('Beton C25/30', '01.925', slabs)).toEqual({ code: '01.925' });
    expect(await offered('Beton 20 cm', '01.926', slabs)).toEqual({ code: '01.926' });
    // A shared length does not settle a grade that differs.
    const graded = concrete(['01.950', 'Beton C30/37 20 cm']);
    expect(await offered('Beton C25/30 200 mm', '01.950', graded)).toBeUndefined();
    // A bare number and a percentage are kinds apart and never conflict.
    const recycled = concrete(['01.952', 'Recyclingbeton 25 %']);
    expect(await offered('Recyclingbeton RC 25', '01.952', recycled)).toEqual({ code: '01.952' });
    expect(await offered('Recyclingbeton RC 50', '01.952', recycled)).toEqual({ code: '01.952' });
    expect(await offered('Recyclingbeton 50 %', '01.952', recycled)).toBeUndefined();
    // Only the same kind of number conflicts: a grade against a grade, a bare value against a bare value.
    expect(await offered('Recyclingbeton C25/30', '01.952', recycled)).toEqual({ code: '01.952' });
    const exposed = concrete(['01.953', 'Beton C30/37 XC4']);
    expect(await offered('Beton C25/30 XC4', '01.953', exposed)).toBeUndefined();
    expect(await offered('Beton C30', '01.953', exposed)).toEqual({ code: '01.953' });
    expect(await offered('Beton C25/30 200', '01.950', graded)).toBeUndefined();
  });

  it('excludes an entry by what it implies (thread DjKfQ on #13361)', async () => {
    const reinforced = concrete(['01.970', 'Stahlbeton'], ['01.971', 'Beton, bewehrt'], ['01.972', 'Beton, nicht bewehrt'], ['01.973', 'Stahlbeton (ohne Bewehrung)'], ['01.974', 'Beton', 'Reinforced concrete'], ['01.975', 'Stahlbeton', 'Concrete']);
    const name = 'Beton ohne Bewehrung';
    const listed = lexicalMatch({ name }, reinforced, 50).map((c) => c.code);
    const offered = async (code: string, authored = name) => (await forced(code, authored, reinforced)).assignments.get(authored);
    for (const code of ['01.970', '01.971']) expect(listed).not.toContain(code);
    // Either language's name counts (01.974, 01.975).
    for (const code of ['01.970', '01.971', '01.974', '01.975']) expect(await offered(code), code).toBeUndefined();
    // A wrapper label states nothing for the material part (`Family:Type`).
    for (const authored of ['Stahlbetonwand:Beton ohne Bewehrung', 'Stahlbetonwand ohne Putz:Beton ohne Bewehrung', 'Stahlbetonwand ohne Bewehrungsmatten:Beton ohne Bewehrung']) {
      for (const code of ['01.970', '01.971']) expect(await offered(code, authored), `${authored} ${code}`).toBeUndefined();
    }
    // A word inside the implied one excludes too, as it does inside a name's own words.
    for (const code of ['01.970', '01.971', '01.974']) expect(await offered(code, 'Beton ohne Stahl'), code).toBeUndefined();
    for (const code of ['01.002', '01.972', '01.973']) expect(await offered(code), code).toEqual({ code });
    // Leaving out one rebar product keeps the rebar: the reinforced entries stay, the unreinforced one is refused (Neon r11).
    for (const kept of ['Stahlbeton ohne Bewehrungsmatten', 'Stahlbeton ohne:Bewehrungsmatten', 'Beton bewehrt, ohne Bewehrungskorb']) {
      expect(lexicalMatch({ name: kept }, reinforced, 50).map((c) => c.code), kept).toEqual(expect.arrayContaining(['01.970', '01.971']));
      expect(nameAffirms(kept), kept).toContain('armierungsstahl');
      expect(await offered('01.002', kept), kept).toBeUndefined();
    }
    // Leaving out the rebar itself excludes every reinforced entry, whatever the name says beside it.
    for (const authored of ['Stahlbeton ohne Bewehrung', 'Ortbeton - bewehrt ohne Bewehrung', 'Reinforced concrete without rebar', 'Stahlbeton ohne Armierungsstahl', 'Stahlbeton ohne:Bewehrung', 'Beton, bewehrt ohne Stahl']) {
      for (const code of ['01.970', '01.971', '01.974']) expect(await offered(code, authored), `${authored} ${code}`).toBeUndefined();
    }
    // A contained negated word takes the implied one too (R11-2): `ohne Stahl` has no armierungsstahl.
    for (const authored of ['Stahlbeton ohne Stahl', 'Beton, bewehrt ohne Stahl']) expect(nameImplies(authored), authored).toEqual([]);
    expect(await offered('01.002', 'Beton, bewehrt ohne Stahl')).toEqual({ code: '01.002' });
    // `Stahlbeton` contains the negated `stahl`, so the name contradicts itself and is only listed (Neon r2 B4 on #13368).
    expect(nameNegations('Stahlbeton ohne Stahl').unclear).toBe(true);
    const steelless = concrete(['01.976', 'Stahlbeton (ohne Stahl)'], ['01.977', 'Beton, bewehrt (ohne Stahl)']);
    for (const code of ['01.976', '01.977']) expect((await forced(code, name, steelless)).assignments.get(name), code).toEqual({ code });
  });

  it('weighs every number of a kind against the entry (Neon r9 on #13361)', async () => {
    const offered = async (materialName: string, ...entries: [code: string, de: string, fr?: string][]) =>
      (await forced(entries[0][0], materialName, concrete(...entries))).assignments.get(materialName);
    // Only the graded entries, so the generic `Hochbaubeton` a bare `Beton` explains does not outrank them.
    const graded = (...entries: [code: string, de: string, fr?: string][]) => ({ ...ds, materials: concrete(...entries).materials.slice(ds.materials.length) });
    // A one-number class is a grade: it agrees with the full grade it opens, and only that one.
    for (const name of ['Beton C25', 'Beton C3', 'Beton C37', 'Beton C25 XC4']) {
      expect(await offered(name, ['01.960', 'Beton C30/37 XC4']), name).toBeUndefined();
    }
    expect(await offered('Beton C25', ['01.960', 'Beton C30/37'])).toBeUndefined();
    expect(await offered('Beton C30 XC4', ['01.960', 'Beton C30/37 XC4'])).toEqual({ code: '01.960' });
    expect(await offered('Beton C30/37', ['01.960', 'Beton C30'])).toEqual({ code: '01.960' });
    expect(await offered('EPS 10', ['01.960', 'EPS 100'])).toBeUndefined();
    // Ranking reads the same agreement: `C30` ranks `C30/37` over `C25/30`.
    expect(lexicalMatch({ name: 'Beton C30' }, graded(['01.960', 'Beton C25/30'], ['01.961', 'Beton C30/37']), 1)[0]?.code).toBe('01.961');
    expect(lexicalMatch({ name: 'Beton C30/37' }, graded(['01.960', 'Beton C30'], ['01.961', 'Beton C30/37']), 1)[0]?.code).toBe('01.961');
    expect(lexicalMatch({ name: 'Beton C30/37' }, graded(['01.960', 'Beton C25/30'], ['01.961', 'Beton C30']), 1)[0]?.code).toBe('01.961');
    expect(await offered('Beton C30/37', ['01.960', 'Beton C30, C25/30'])).toEqual({ code: '01.960' });
    expect(lexicalMatch({ name: 'Beton C30 XC4' }, graded(['01.960', 'Beton C25/30 XC4'], ['01.961', 'Beton C30/37']), 1)[0]?.code).toBe('01.961');
    expect(lexicalMatch({ name: 'Beton C30 XC4' }, graded(['01.960', 'Beton C25/30 XC4'], ['01.961', 'Beton C30/37 XC2']), 1)[0]?.code).toBe('01.961');
    expect(await offered('Kalksandstein B 150', ['01.960', 'Kalksandstein 120'])).toBeUndefined();
    // One agreeing value no longer clears the rest of its kind.
    expect(await offered('Beton C30 XC2', ['01.960', 'Beton C30/37 XC4'])).toBeUndefined();
    expect(await offered('Beton C30 100', ['01.960', 'Beton C30/37 200'])).toBeUndefined();
    expect(await offered('EPS 200 Dämmplatte 30 kg/m3', ['01.960', 'EPS 100 Dämmplatte 30 kg/m3'])).toBeUndefined();
    expect(await offered('EPS 100 200', ['01.960', 'EPS 100 300'])).toBeUndefined();
    // A side whose values all agree does not conflict.
    expect(await offered('EPS 200 30 kg/m3', ['01.960', 'EPS 200'])).toEqual({ code: '01.960' });
    expect(await offered('Beton C25/30', ['01.960', 'Beton C25/30, C30/37'])).toEqual({ code: '01.960' });
    expect(await offered('Beton C25/30 XC4', ['01.960', 'Beton C25/30'])).toEqual({ code: '01.960' });
    // Either language's numbers count.
    expect(await offered('EPS 200', ['01.960', 'EPS 100', 'EPS'])).toBeUndefined();
    expect(await offered('EPS 200', ['01.960', 'EPS', 'EPS 100'])).toBeUndefined();
    // Numbers are read from the cleaned name; a length is no value.
    expect(await offered('Beton (1234567)', ['01.960', 'Beton XC4'])).toEqual({ code: '01.960' });
    expect(await offered('f2_Beton', ['01.960', 'Beton XC4'])).toEqual({ code: '01.960' });
    expect(await offered('Beton 20 cm', ['01.960', 'Beton C30/37 XC4'])).toEqual({ code: '01.960' });
  });

  it('pins the lack and glue boundaries (Neon r6 on #13361)', async () => {
    // A lack that is a key with alternatives, or a several-word spelling only half affirmed, does not block.
    expect(await lackRun('Mauerwerk (ohne Waermedaemmung)', 'Mauerwerk Glaswolle')).toEqual({ code: '02.905' });
    expect(await lackRun('Dach (ohne Bitumen)', 'Dach Dichtungsbahn')).toEqual({ code: '02.905' });
    expect(await xpsRun('Polystyrol expandiert')).toEqual({ code: '10.905' });
    // A glued abbreviation affirms what the entry lacks.
    expect(await xpsRun('Daemmung XPSDämmplatte')).toBeUndefined();
    // The French name lacks too.
    expect(await assignedTo('Béton avec armature')).toBeUndefined();
    expect(negated('Beton ohne Putz Wood').excluded).toEqual(['putz']);
    // Glued at either end, from 4 letters past the abbreviation; a known abbreviation splits off a case-joined word first (thread Dj1lp).
    const xps = (code: string, de: string) => ({ ...material(ds, '10.004'), code, name: { de, fr: de } });
    const glues = { ...ds, materials: [...ds.materials, xps('10.904', 'Polystyrol HartschaumXPS'), xps('10.906', 'Daemmung XPSBox'), xps('10.907', 'Daemmung XPSRoll'), xps('10.908', 'Glaswolle Biceps'), xps('10.909', 'Daemmung PerimeterXPSPlatte'), xps('10.903', 'Glaswolle Doorsteps')] };
    const listed = (name: string) => lexicalMatch({ name }, glues, 30).map((c) => c.code);
    expect(listed('Polystyrol ohne XPS')).not.toContain('10.904');
    for (const code of ['10.906', '10.907', '10.909']) expect(listed('Daemmung ohne XPS'), code).not.toContain(code);
    expect((await forced('10.906', 'Daemmung ohne XPS', glues)).assignments.get('Daemmung ohne XPS')).toBeUndefined();
    // Lowercase words stay whole and keep the 4-letter boundary: `Biceps` (3 past) stays, `Doorsteps` (6) is glued.
    expect(listed('Glaswolle ohne EPS')).toContain('10.908');
    expect(listed('Glaswolle ohne EPS')).not.toContain('10.903');
    expect(tokens('XPSBox SwissporEPS PerimeterXPSPlatte Biceps')).toEqual(['xps', 'box', 'swisspor', 'eps', 'perimeter', 'xps', 'platte', 'biceps']);
    // A caps run that is no known abbreviation, or one glued to lowercase, stays whole; so does a short word.
    expect(tokens('XPSplatte EPSdaemmplatte BETONplatte TiZn')).toEqual(['xpsplatte', 'epsdaemmplatte', 'betonplatte', 'tizn']);
    expect(tokens('EcoXPS SwissporEPS200')).toEqual(['eco', 'xps', 'swisspor', 'eps']);
    // Only an abbreviation splits: a case-joined compound stays whole and keeps its keys (/code-review on 96b9fe0691).
    expect(tokens('StahlBeton HolzFaserplatte TiZnCu')).toEqual(['stahlbeton', 'holzfaserplatte', 'tizncu']);
    expect(nameImplies('StahlBeton')).toContain('armierungsstahl');
    expect(expandSynonyms('WärmeDämmung').concepts).toEqual(expandSynonyms('Wärmedämmung').concepts);
    expect(expandSynonyms('Wa\u0308rmeDa\u0308mmung').concepts).toEqual(expandSynonyms('Wärmedämmung').concepts);
    expect(nameImplies('Beton ohne StahlBeton')).not.toContain('armierungsstahl');
    expect(nameNegations('Stahlbeton ohne Bewehrungsstähle').excluded).toContain('armierungsstahl');
    // Decomposed accents split like precomposed ones (/code-review on c7ff89b9a2).
    expect(tokens('Isole\u0301EPS')).toEqual(tokens('Isol\u00e9EPS'));
    expect(tokens('Isol\u00e9EPS')).toEqual(['isole', 'eps']);
    for (const code of ['10.910', '10.911']) {
      const plates = { ...glues, materials: [...glues.materials, xps('10.910', 'Daemmung XPSplatte'), xps('10.911', 'Daemmung EPSdaemmplatte')] };
      expect(lexicalMatch({ name: 'Daemmung ohne XPS ohne EPS' }, plates, 30).map((c) => c.code), code).not.toContain(code);
    }
    // The negation reader splits the same way, as if the name were spaced.
    expect(nameNegations('Daemmung ohne SwissporEPS')).toEqual(nameNegations('Daemmung ohne Swisspor EPS'));
    // A negated case-joined compound stays one head and keeps its keys (/code-review on 908f8392f4).
    expect(nameNegations('Holz ohne StahlBeton').excluded).toEqual(expect.arrayContaining(['stahlbeton', 'hochbaubeton']));
    expect(nameNegations('Holz ohne StahlBeton').excluded).not.toContain('stahl');
    expect(nameNegations('Beton ohne WärmeDämmung').excluded).toEqual(expect.arrayContaining(['glaswolle', 'steinwolle']));
  });

  it('drops what a negation excludes and leaves an unclear one unresolved (Astra round 2 on #13361)', async () => {
    const EPS = '10.005';
    // An excluded descriptor removes every entry it names, synonyms and abbreviations included.
    expect((await matched('Polystyrol (ohne XPS)')).code).toBe(EPS);
    expect((await matched('Wärmedämmung ohne EPS')).listed).not.toContain(EPS);
    // An excluded abbreviation also rules out the entry that spells it out (KBOB `Polystyrol extrudiert, JACKODUR EVO`).
    const spelled = (code: string, de: string, fr: string) => ({ ...material(ds, '10.004'), code, name: { de, fr } });
    const brands = { ...ds, materials: [...ds.materials, spelled('10.901', 'Polystyrol extrudiert, JACKODUR EVO', 'Polystyrène extrudé, JACKODUR EVO'), spelled('10.902', 'Polystyrol expandiert, Marke', 'Polystyrène expansé, Marke')] };
    const listed = (name: string) => lexicalMatch({ name }, brands, 20).map((c) => c.code);
    expect(listed('Polystyrol (ohne XPS)')).not.toContain('10.901');
    expect(listed('Polystyrol (ohne XPS)')).toContain('10.902');
    expect(listed('Polystyrène (sans EPS)')).not.toContain('10.902');
    // Only next to polystyrene: expanded perlite stays (KBOB `Blähperlit`, fr `Perlite expansée`).
    const perlite = { ...brands, materials: [...brands.materials, spelled('10.903', 'Blähperlit', 'Perlite expansée')] };
    expect(lexicalMatch({ name: 'Perlite sans EPS' }, perlite, 20).map((c) => c.code)).toContain('10.903');
    // Each item of a list is excluded; what is left of the insulation synonyms ranks first.
    expect((await matched('Wärmedämmung ohne Glaswolle und ohne EPS')).listed[0]).toBe('10.008');
    expect((await matched('Béton sans armature, ni acier')).code).toBe('01.002');
    expect((await matched('Isolamento (senza EPS)')).listed).not.toContain(EPS);
    // A negation of several words may have swallowed an affirmed one: list, never assign.
    for (const name of ['Isolation sans polystyrène expansé (EPS)', 'Mauerwerk ohne Putz: Kalksandstein', 'Polystyrol ohne HBCD / EPS 100']) {
      expect((await matched(name)).code, name).toBeUndefined();
    }
    // Only the head of such a negation is excluded, so the swallowed word is still the pick to offer.
    expect((await matched('Mauerwerk ohne Putz: Kalksandstein')).listed[0]).toBe('02.002');
    expect((await matched('Isolation sans polystyrène expansé (EPS)')).listed).not.toContain(EPS);
    // Only a repeated negation is sure; a plain conjunction may join an affirmed word (/code-review on #13361).
    expect((await matched('Polystyrol ohne HBCD und EPS 100')).code).toBeUndefined();
    expect((await matched('Beton ohne Bewehrung und ohne Daemmung')).code).toBe('01.002');
    // `Ni` is nickel; only `, ni` continues a French negation.
    expect((await matched('Stahl Ni Stahlprofil')).code).toBe('06.004');
    // A short first item does not make the next one sure; `Ni` outside a French negation is nickel.
    expect(negated('Daemmung ohne PU und Glaswolle').unclear).toBe(true);
    expect(negated('Blech ohne Beschichtung und Ni Stahl').unclear).toBe(true);
    expect(negated('Stahl ohne Lack, Ni Stahlprofil')).toEqual({ excluded: ['lack'], swallowed: [], unclear: false });
    expect((await matched('Isolation, ni EPS ni XPS')).code).toBeUndefined();
    // A negation in a wrapper part that cleaning drops still counts.
    expect((await matched('Mauerwerk ohne Putz Kalksandstein: Beton')).code).toBeUndefined();
    // A raw negation that runs into a dropped wrapper part leaves the name clear (/code-review on 89f8fcea96),
    expect((await matched('Wall:Beton ohne Bewehrung:Exterior')).code).toBe('01.002');
    // one that runs into the matched part does not (/code-review on af419870df),
    expect((await matched('Kalksandstein ohne Putz: Beton')).code).toBeUndefined();
    // and a keyword right before `:` excludes what follows (/code-review on 240a34cea8); cleaning never keeps that part (Neon r3 on #13361).
    expect(nameNegations('Beton ohne: Bewehrung').excluded).toContain('bewehrung');
    expect(nameNegations('Mauerwerk ohne: Beton')).toMatchObject({ excluded: ['beton', 'hochbaubeton'], unclear: false });
    // Synonyms stay within their part; another part's words are not excluded.
    expect(nameNegations('Mauerwerk ohne Putz: Stahlbeton').excluded).toEqual(['putz']);
    expect(nameNegations('Holz ohne Putz:Glass').excluded).toEqual(['putz']);
    expect(nameNegations('Stahlbeton:Beton ohne Putz:Stahlbeton')).toMatchObject({ excluded: ['putz'], unclear: false });
    // Empty parts (stripped ids, colours) are skipped on the way to the next part (/code-review on 90a43272c7).
    for (const name of ['Kalksandstein ohne Putz:1234567:Beton', 'Kalksandstein ohne Putz: :Beton']) expect(nameNegations(name).unclear, name).toBe(true);
    for (const name of ['Floor:Mauerwerk ohne Putz:123456', 'Floor:Kalksandstein ohne Putz:140-100-70']) expect(nameNegations(name).unclear, name).toBe(false);
    // A dangling keyword reads the next part as its object: synonyms, short words and `ni` alike.
    expect(nameNegations('Holz ohne: Steel').excluded).toEqual(expect.arrayContaining(['steel', 'stahlprofil']));
    expect(nameNegations('Beton ohne: PU Schaum').unclear).toBe(true);
    expect(nameNegations('Beton:Isolation ni EPS ni:XPS').excluded).toEqual([]);
    expect(negated('Beton ohne PU Schaum').unclear).toBe(true);
    expect(negated("Béton sans l'armature").unclear).toBe(false);
    // A part is empty only when cleaning left nothing; the kept part always counts (/code-review on e95ddaf24d).
    expect(nameNegations('Mauerwerk ohne:Putz').excluded).toEqual(['putz']);
    for (const name of ['Beton ohne:PU:Putz', 'Beton ohne:200:Putz', 'Beton ohne:Material:Putz']) {
      expect(nameNegations(name).excluded, name).not.toContain('putz');
    }
    expect(nameNegations('Beton ohne:PU:Putz').unclear).toBe(true);
    expect(nameNegations('Beton ohne:ohne Putz:Farbe').excluded).toEqual(['putz']);
    expect(nameNegations('Mauerwerk ohne Putz:keine Daemmung').unclear).toBe(true);
    // A carried item after a plain conjunction is as unclear as in one part.
    expect(nameNegations('Beton ohne Putz und:Farbe').unclear).toBe(true);
    // Articles of every supported language may stand before the negated word.
    for (const name of ['Beton senza il ferro', 'Concrete without an insulation']) expect(negated(name).unclear, name).toBe(false);
    // Parts without a letter or digit are skipped; trailing marks do not end a carry (/code-review on 0c0caadcc5).
    for (const name of ['Kalksandstein ohne Putz:[1234567]:Beton', 'Kalksandstein ohne Putz:#1234567:Beton']) {
      expect(nameNegations(name).unclear, name).toBe(true);
    }
    // The keyword carries over the mark-only part; cleaning keeps neither (Neon r3 on #13361).
    expect(nameNegations('Kalksandstein ohne:-:Beton')).toMatchObject({ excluded: ['beton', 'hochbaubeton'], unclear: false });
    for (const name of ['Beton ohne,:Putz', 'Beton ohne -:Putz']) expect(nameNegations(name).excluded, name).toEqual(['putz']);
    // A negation that excludes nothing leaves the name unclear, carried or not.
    expect(negated('Beton ohne 200').unclear).toBe(true);
    // A part with `;()` ends the carry; a lost object, a non-ASCII one, or a leading mark leaves it unclear (/code-review on 1dd3a3532a).
    expect(nameNegations('Beton ohne:;:Putz')).toMatchObject({ excluded: [], unclear: true });
    expect(nameNegations('Kalksandstein ohne Putz:;:Beton').unclear).toBe(false);
    for (const name of ['Beton ohne:, Putz', 'Beton ohne:(Putz)', 'Beton ohne:;Putz', 'Beton ohne:Ø:Putz']) expect(nameNegations(name).unclear, name).toBe(true);
    expect(negated('Beton ohne Ø').unclear).toBe(true);
    for (const name of ['Beton ohne; Putz', 'Beton ohne (Putz)']) expect(negated(name).unclear, name).toBe(true);
    // Bracketed ids vanish with their brackets; a number ends a range only after a plain conjunction and a number;
    // a keyword without an object is unclear (/code-review on 40eab21151).
    expect(nameNegations('Kalksandstein ohne Putz:(1234567):Beton').unclear).toBe(true);
    expect(nameNegations('Beton ohne:(1234567):Bewehrung').excluded).toContain('bewehrung');
    for (const name of ['Beton ohne Putz ohne 200', 'Beton ohne EPS noch 20', 'Beton ohne Putz und 200', 'Beton ohne', 'Beton ohne:#']) {
      expect(nameNegations(name).unclear, name).toBe(true);
    }
    expect(negated('Beton ohne noch Putz; Holz').unclear).toBe(false);
    expect(negated('Beton ohne Putz und; Holz').unclear).toBe(true);
    // A word after a range is still negated; empty brackets end a negation inside a part,
    // bare-bracket parts are skipped, and a carry into a bare conjunction is unclear (/code-review on 08942cf6f6).
    expect(nameNegations('Beton ohne Putz 10 und PU').unclear).toBe(true);
    // A name reads as if its ids were never there, brackets included (/code-review on 529706624a).
    for (const name of ['Beton ohne Bewehrung (1234567) Kalksandstein', 'Beton ohne (1234567) Bewehrung', 'Beton ohne Putz [1234567] und Farbe', 'Beton ((1234567)) ohne Putz']) {
      expect(nameNegations(name), name).toEqual(nameNegations(name.replace(/\s*[([]+\d+[)\]]+/, '')));
    }
    expect(cleanMaterialName('(1234567)')).toBe('(1234567)');
    // Id runs and spaced pairs go too; only matched pairs (/code-review on 7c7c1347cb and eec07a975e).
    for (const name of ['Beton ohne (1234567 7654321) Bewehrung', 'Beton ohne (140-100-70 1234567) Bewehrung', 'Beton ohne ( (1234567) ) Bewehrung']) {
      expect(nameNegations(name), name).toEqual(nameNegations('Beton ohne Bewehrung'));
    }
    expect(cleanMaterialName('(1234567 7654321)')).toBe('(1234567 7654321)');
    expect(nameNegations('Beton (ohne Putz [1234567) Kalksandstein')).toEqual({ excluded: ['putz'], swallowed: [], unclear: false });
    // A mismatched pair alone stays; the negation then lost its object, so the name is never assigned.
    expect(nameNegations('Beton ohne [1234567) Bewehrung')).toEqual({ excluded: [], swallowed: [], unclear: true });
    // A bracket that encloses more than the id stays (/code-review on bb3346b4ff).
    for (const name of ['Beton (ohne Putz 1234567) Kalksandstein', 'Beton ohne Putz (1234567 Kalksandstein)', 'Beton (ohne Putz (1234567)) Kalksandstein']) {
      expect(nameNegations(name), name).toMatchObject({ swallowed: [], unclear: false });
    }
    // Range ends may carry trailing marks, and either number a unit.
    for (const name of ['Beton ohne Bewehrung 10 und 20.', 'Beton ohne Bewehrung 10 und 20 %', 'Beton ohne Bewehrung 10 mm und 20 mm', 'Beton ohne Bewehrung 10 und 20 dm', 'Beton ohne Bewehrung 10 und 20cm']) {
      expect(negated(name).unclear, name).toBe(false);
    }
    // One unit list for ranges and lengths.
    expect(numbers('Platte 2 dm')).toEqual([{ value: '2', mm: '200' }]);
    // A chain of carries is clear.
    const chain = nameNegations('Beton ohne:Putz ohne:Farbe');
    expect([...chain.excluded].sort()).toEqual(['farbe', 'putz']);
    expect(chain.unclear).toBe(false);
    expect(nameNegations('Kalksandstein ohne Putz:((1234567)):Beton').unclear).toBe(true);
    for (const name of ['Beton ohne:und', 'Beton ohne:noch']) expect(nameNegations(name).unclear, name).toBe(true);
    expect(negated('Beton ohne Bewehrung 10 und 20').unclear).toBe(false);
    for (const name of ['Beton ohne:200:Putz', 'Kalksandstein ohne:200:Beton']) expect(nameNegations(name).unclear, name).toBe(true);
    expect(negated('Beton senza gli inerti')).toEqual({ excluded: ['inerti'], swallowed: [], unclear: false });
    // With no part kept, a negation's synonyms do not reach the next part, unless it dangles into it.
    expect(nameNegations('Mauerwerk ohne Putz:Concrete').excluded).toEqual(['putz']);
    // An unclear negation in a dropped part still blocks.
    for (const name of ['Daemmung EPS:ohne PU', 'Beton:ohne Putz und Farbe']) expect(nameNegations(name).unclear, name).toBe(true);
    // Lexical ranking applies the wrapper exclusion before taking the top K.
    expect(lexicalMatch({ name: 'Stahl:ohne Armierungsstahl' }, ds, 1).map((c) => c.code)).toEqual(['06.004']);
    // `ni X ni Y` without `sans` may be nickel: never assigned, nothing excluded.
    for (const name of ['Isolation (ni EPS ni XPS)', 'Isolation ni EPS ni XPS', 'Isolation - ni EPS ni XPS']) {
      expect((await matched(name)).code, name).toBeUndefined();
    }
    for (const name of ['Stahlblech Ni verzinkt Ni-beschichtet', 'Stahlblech, Ni verzinkt Ni-beschichtet']) {
      expect(negated(name), name).toMatchObject({ excluded: [], unclear: true });
    }
    // A negated word too short to exclude (`PU`) still blocks auto-assignment.
    expect(negated('Daemmung ohne PU').unclear).toBe(true);
    expect((await matched('Polystyrol ohne PU')).code).toBeUndefined();
    // A multi-word synonym key in a negation rules out what it maps to.
    expect((await matched('Polystyrol ohne rigid insulation')).listed).not.toContain('10.004');
    // The rule holds for any matcher and any threshold.
    const always: Matcher = { match: () => Promise.resolve([{ code: '02.002', score: 1 }]) };
    const name = 'Mauerwerk ohne Putz: Kalksandstein';
    const r = await matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], ds, { matcher: always, minScore: 0 });
    expect(r.assignments.has(name)).toBe(false);
    // So does exclusion: a model naming the excluded XPS is neither listed nor assigned.
    const xps: Matcher = { match: () => Promise.resolve([{ code: '10.004', score: 1 }]) };
    const ruled = await matchMaterials([{ elementId: 1, materialName: 'Polystyrol (ohne XPS)', quantities: { kg: 1 } }], ds, { matcher: xps });
    expect(ruled.matches[0].candidates).toEqual([]);
    expect(ruled.assignments.size).toBe(0);
    // A code the edition does not have is never offered.
    const invented: Matcher = { match: () => Promise.resolve([{ code: '10.999', score: 1 }]) };
    const unknown = await matchMaterials([{ elementId: 1, materialName: 'Polystyrol', quantities: { kg: 1 } }], ds, { matcher: invented });
    expect(unknown.matches[0].candidates).toEqual([]);
    expect(unknown.assignments.size).toBe(0);
    // `Werk` (as in `ab Werk`) names no material, so `Mauerwerk` does not reach precast concrete.
    expect((await matched('Mauerwerk')).listed).not.toContain('01.041');
  });

  const shares: MaterialQuantity[] = [
    { elementId: 1, ifcType: 'IfcWall', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 2, ifcType: 'IfcDoor', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 3, ifcType: 'IfcDoor', materialName: 'Holz', quantities: { m3: 1 } },
    { elementId: 4, materialName: null, quantities: { m3: 1 } },
  ];

  it('asks the matcher once per material, with its most frequent element type', async () => {
    const calls: Array<{ name: string; ifcType?: string }> = [];
    const matcher: Matcher = {
      match: (q) => {
        calls.push(q);
        return Promise.resolve([{ code: '07.003', score: 0.9 }]);
      },
    };
    const { matches, assignments } = await matchMaterials(shares, ds, { matcher });
    expect(calls).toEqual([{ name: 'Holz', ifcType: 'IfcDoor' }]);
    expect(matches).toHaveLength(1);
    expect(assignments.get('Holz')).toEqual({ code: '07.003' });
  });

  it('lists but does not assign a candidate below minScore', async () => {
    const matcher: Matcher = { match: () => Promise.resolve([{ code: '07.003', score: 0.2 }]) };
    const { matches, assignments } = await matchMaterials(shares, ds, { matcher });
    expect(matches[0].candidates).toHaveLength(1);
    expect(assignments.size).toBe(0);
  });

  it('keeps first-seen order and never runs more than `concurrency` matches at once', async () => {
    const names = ['A', 'B', 'C', 'D', 'E'];
    const many: MaterialQuantity[] = names.map((n, i) => ({ elementId: i, materialName: n, quantities: { m3: 1 } }));
    let running = 0;
    let peak = 0;
    const matcher: Matcher = {
      match: async (q) => {
        running += 1;
        peak = Math.max(peak, running);
        // Later names finish first, so completion order differs from input order.
        await new Promise((r) => setTimeout(r, (names.length - names.indexOf(q.name)) * 3));
        running -= 1;
        return [{ code: ds.materials[names.indexOf(q.name)].code, score: 0.9 }];
      },
    };
    const { matches } = await matchMaterials(many, ds, { matcher, concurrency: 2 });
    // Each name keeps its own candidates, not a neighbour's.
    expect(matches.map((m) => [m.materialName, m.candidates[0].code])).toEqual(names.map((n, i) => [n, ds.materials[i].code]));
    expect(peak).toBe(2);
  });

  it('stops and aborts the matcher after the first failure and tolerates a non-numeric concurrency', async () => {
    const many: MaterialQuantity[] = ['A', 'B', 'C', 'D'].map((n, i) => ({ elementId: i, materialName: n, quantities: { m3: 1 } }));
    const called: string[] = [];
    const failing: Matcher = {
      match: (q) => {
        called.push(q.name);
        return Promise.reject(new Error('429'));
      },
    };
    await expect(matchMaterials(many, ds, { matcher: failing, concurrency: 1 })).rejects.toThrow('429');
    expect(called).toEqual(['A']);

    // A second worker's in-flight call sees the abort.
    const signals: AbortSignal[] = [];
    const slow: Matcher = {
      match: (q, _d, _k, signal) => {
        if (signal) signals.push(signal);
        return q.name === 'A' ? Promise.reject(new Error('429')) : new Promise((r) => setTimeout(() => r([]), 20));
      },
    };
    await expect(matchMaterials(many, ds, { matcher: slow, concurrency: 2 })).rejects.toThrow('429');
    expect(signals.length).toBe(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
    const { matches } = await matchMaterials(many, ds, { concurrency: Number.NaN });
    expect(matches).toHaveLength(4);

    // A matcher that ignores the signal still cannot hand back assignments after cancellation (#13356).
    const late = new AbortController();
    const deaf: Matcher = {
      match: () => {
        late.abort(new Error('cancelled mid-flight'));
        return Promise.resolve([{ code: '07.003', score: 0.9 }]);
      },
    };
    await expect(matchMaterials(many.slice(0, 1), ds, { matcher: deaf, signal: late.signal })).rejects.toThrow('cancelled mid-flight');

    const cancelled = new AbortController();
    cancelled.abort(new Error('user cancelled'));
    await expect(matchMaterials(many, ds, { signal: cancelled.signal })).rejects.toThrow('user cancelled');

    // Nor can one that never settles hold a cancelled batch (CodeRabbit on cdf731dcaf).
    const stuck = new AbortController();
    const pending = matchMaterials(many, ds, { matcher: { match: () => new Promise(() => {}) }, signal: stuck.signal });
    stuck.abort(new Error('cancelled while stuck'));
    await expect(pending).rejects.toThrow('cancelled while stuck');
    // The abort listener goes once the batch settles (Neon r8 on #13361).
    let seen: AbortSignal | undefined;
    const capturing: Matcher = { match: (_q, _d, _k, signal) => ((seen = signal), Promise.resolve([])) };
    await matchMaterials(many, ds, { matcher: capturing });
    expect(seen && getEventListeners(seen, 'abort')).toEqual([]);
    // And on the combined signal when the caller passes one.
    const caller = new AbortController();
    await matchMaterials(many, ds, { signal: caller.signal, matcher: capturing });
    expect(seen).not.toBe(caller.signal);
    expect(seen && getEventListeners(seen, 'abort')).toEqual([]);
    // Also when the matcher aborts the caller's signal as the batch starts.
    const early = new AbortController();
    const aborting: Matcher = { match: () => (early.abort(new Error('aborted at start')), new Promise(() => {})) };
    await expect(matchMaterials(many.slice(0, 1), ds, { matcher: aborting, signal: early.signal })).rejects.toThrow('aborted at start');
  });
});
