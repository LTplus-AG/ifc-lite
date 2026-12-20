/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { lexicalMatcher, matchMaterials, type Matcher } from '../src/index.js';
import { toDeclaredUnit } from '../src/calculate.js';
import { lexicalMatch } from '../src/match.js';
import { expandSynonyms, nameNegations } from '../src/normalize.js';
import { conceptCoverage, keysNamed } from '../src/score.js';
import { tokens } from '../src/words.js';
import { FAMILY, SYNONYMS } from '../src/synonyms.js';
import { accepted, scoreBenchmark, type BenchmarkCase } from './fixtures/score-benchmark.mjs';
import { material, readJson } from './helpers.js';
import { syntheticBenchmark as dataset } from './fixtures/synthetic-benchmark.js';

const bench = readJson('./fixtures/match-benchmark.json') as { dataset: string; cases: BenchmarkCase[]; holdout: BenchmarkCase[] };

const indexedTokens = (code: string) => {
  const { name } = material(dataset, code);
  return [...tokens(name.de), ...tokens(name.fr)];
};
const codes = (name: string, k = 10) => lexicalMatch({ name }, dataset, k).map((c) => c.code);

describe('synthetic benchmark edition (#13682)', () => {
  it('parses under the dataset contract', () => {
    expect(dataset.version).toBe('synthetic-matcher-13669');
    expect(dataset.attribution).toContain('Synthetic benchmark fixture');
    expect(material(dataset, '01.002').impacts.gwp).toEqual({ total: 0.1, production: 0.08, disposal: 0.02 });
  });

  it('reads per-area and per-length masses in mixed-unit groups (Neon r1 on #13368)', () => {
    // Groups 07 (`kg/m3; kg/lm`) and 09 (`kg/m3; kg/m2`) list two bases; a mass far below any density is the second one.
    expect(material(dataset, '09.003.13').massPer).toEqual({ unit: 'kg/m2', value: 5 });
    expect(material(dataset, '09.010.01').massPer).toEqual({ unit: 'kg/m2', value: 0.5 });
    expect(material(dataset, '07.025.01').massPer).toEqual({ unit: 'kg/m', value: 10 });
    expect(material(dataset, '09.003').massPer).toEqual({ unit: 'kg/m3', value: 1000 });
    expect(material(dataset, '07.024').massPer).toEqual({ unit: 'kg/m3', value: 300 });
    expect(toDeclaredUnit({ m2: 100 }, material(dataset, '09.003.13'))).toBe(500);
  });

  it('retains bilingual names and unit notation after parsing (Neon r1 on #13368)', () => {
    expect(material(dataset, '05.004').name.de).toBe('Fensterrahmen Aluminium');
    expect(material(dataset, '03.011').name).toEqual({ de: 'Kies gebrochen', fr: 'Gravier concassé' });
    expect(material(dataset, '05.003').name.de).toBe('Isolierverglasung 3-fach, Ug-Wert 0.5 W/m2K, Dicke 36 mm');
  });
});

describe('synonym table', () => {
  it('names only terms supported by the synthetic catalogue', () => {
    const vocabulary = new Set(dataset.materials.flatMap((m) => [...tokens(m.name.de), ...tokens(m.name.fr)]));
    const missing = Object.entries(SYNONYMS).flatMap(([key, terms]) =>
      terms.flatMap((term) => tokens(term).filter((t) => ![...vocabulary].some((v) => v.includes(t))).map((t) => `${key}: ${t}`)),
    );
    expect(missing).toEqual([]);
  });

  it('names a family only for a synonym key', () => {
    expect(Object.keys(FAMILY).filter((k) => !(k in SYNONYMS))).toEqual([]);
  });
});

describe('composite names (#13368 review)', () => {
  const top2 = (name: string) => lexicalMatch({ name }, dataset, 2);
  it('reads rebar steel as rebar, ahead of other steel', () => {
    for (const name of ['steel rebar', 'rebar steel', 'reinforcing steel', 'steel reinforcement', 'reinforcement steel']) {
      const [first, ...rest] = lexicalMatch({ name }, dataset, 5);
      expect(first.code, name).toBe('06.003');
      const other = rest.find((c) => !c.code.startsWith('06.003'));
      expect(other === undefined || first.score > other.score, name).toBe(true);
    }
  });

  it('excludes what a negated synonym names, not each of its words', () => {
    // `sheathing` implies `OSB Platte`: Gipskartonplatte has `platte` but is no OSB board.
    expect(lexicalMatch({ name: 'Gipskartonplatte ohne: Sheathing' }, dataset, 1)[0]?.code).toBe('03.008');
    expect(nameNegations('Mauerwerk ohne grout').excluded).not.toContain('mineralisch');
    // A short word still reaches a branded compound: `eps` in `SwissporEPS`.
    const polystyrene = lexicalMatch({ name: 'Polystyrol ohne Isolierung' }, dataset, 10).map((c) => c.code);
    expect(polystyrene).not.toEqual([]);
    expect(polystyrene.filter((c) => /^10\.004(\.0[123])?$/.test(c))).toEqual([]);
    // An authored short word excludes only what names it: `Ton` is no part of `Beton`.
    expect(lexicalMatch({ name: 'Beton ohne Ton' }, dataset, 1)[0]?.code.startsWith('01.')).toBe(true);
  });

  it('keeps Dämmung compounds off glass wool, so a bare Dämmung stays unassigned', () => {
    expect(lexicalMatch({ name: 'Dämmung' }, dataset, 1)).toEqual([]);
    expect(lexicalMatch({ name: 'Holzfaserdämmung' }, dataset, 1)[0]?.code).toBe('10.009');
    expect(lexicalMatch({ name: 'Mineralwolle' }, dataset, 1)[0]?.code).toMatch(/^10\.00[18]/);
  });

  it('reads reinforced concrete as concrete, not as its rebar', () => {
    for (const name of ['Beton mit Bewehrung', 'bewehrter Beton', 'Concrete with reinforcement', 'reinforced concrete']) expect(top2(name)[0].code.startsWith('01.'), name).toBe(true);
  });
});

describe('negated and repeated synonyms (Neon r1 on #13368)', () => {

  it('excludes the whole family a negated foreign word names', () => {
    expect(codes('Fensterrahmen ohne aluminum')).not.toContain('05.004');
    expect(codes('Aussentüre ohne wood')).not.toContain('12.008');
    expect(codes('Aussentüre ohne glass')).not.toContain('12.002');
    // What a custom matcher returns is filtered on the same words: `stahl` drops Armierungsstahl and Stahlblech.
    expect(nameNegations('Beton ohne steel').excluded).toContain('stahl');
    expect(nameNegations('Holz ohne concrete').excluded).toContain('beton');
    // A compound in the name affirms the family word it contains (/code-review on 078b0c7592).
    expect(codes('Sperrholz ohne wood').some((c) => /^07\.01[78]/.test(c))).toBe(true);
  });

  it('spares a negated term only when the name affirms it, not one alternative of a broader key', () => {
    expect(nameNegations('Masonry without Brick').excluded).toContain('backstein');
    expect(nameNegations('Wärmedämmung ohne Dämmung hart').excluded).toContain('polystyrol expandiert eps');
    expect(nameNegations('Timber without lumber').excluded).toContain('konstruktionsvollholz');
    // A multi-word negated key keeps its own terms.
    expect(nameNegations('Polystyrol ohne rigid insulation').excluded).toContain('polystyrol expandiert eps');
    expect(nameNegations('Beton ohne steel rebar').excluded).toContain('armierungsstahl');
    expect(nameNegations('Mauerwerk ohne bewehrter Beton').excluded).toContain('hochbaubeton');
  });

  it('reads a repeated or digit-glued key like the key alone', () => {
    // `Glas3` is left out: its 3 rightly picks the 3-fach glazing.
    for (const [name, alone] of [['Stahl - Stahl', 'Stahl'], ['Holz - Holz', 'Holz'], ['Glas / Glas', 'Glas'], ['Beton - Beton', 'Beton'], ['Stahl235', 'Stahl'], ['Holz100', 'Holz'], ['Beton30', 'Beton']]) {
      expect(expandSynonyms(name).complete, name).toBe(true);
      expect(codes(name, 1), name).toEqual(codes(alone, 1));
    }
  });

  it('ranks the material a name names over a product that shares the word', () => {
    expect(lexicalMatch({ name: 'Chromstahl' }, dataset, 1)[0]?.code).toBe('06.006');
  });

  it('never auto-assigns on one of several concepts or part of a term', () => {
    const only = (prefix: string) => ({ ...dataset, materials: dataset.materials.filter((m) => m.name.de.startsWith(prefix)) });
    expect(lexicalMatch({ name: 'steel insulation' }, only('Glaswolle'), 1)[0]?.score ?? 0).toBeLessThan(0.5);
    expect(lexicalMatch({ name: 'EPDM' }, only('Dichtungsbahn bituminös'), 1)[0]?.score ?? 0).toBeLessThan(0.5);
  });
});

describe('concept weights, implied rebar and key boundaries (Neon r2 on #13368)', () => {
  const assigned = async (name: string) => (await matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], dataset)).assignments.get(name)?.code;

  it('never assigns on one of two keys, however long the one', async () => {
    for (const name of ['rigid insulation steel', 'Wärmedämmung druckfest Stahl', 'semi-rigid insulation steel', 'Wärmedämmung Stahl', 'Vorfabriziertes Holz']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // A candidate in the family every alternative shares covers the key: Sperrholz is wood.
    expect(await assigned('Wood - Sheathing - plywood')).toMatch(/^07\.01[78]$/);
  });

  it('lists reinforced concrete under Hochbaubeton but never assigns it', async () => {
    for (const name of ['reinforced concrete', 'Concrete with reinforcement', 'bewehrter Beton', 'Stahlbeton', 'Ortbeton - bewehrt']) {
      expect(codes(name, 1), name).toEqual(['01.002']);
      expect(await assigned(name), name).toBeUndefined();
    }
    // A key starts a word: `un` is no part of it.
    for (const name of ['Unreinforced concrete', 'Unbewehrter Beton', 'Beton']) expect(await assigned(name), name).toBe('01.002');
  });

  it('reads keys inside compounds and modifiers as one concept (rebase onto #13361)', async () => {
    // A negated compound headed by a one-word key excludes what the key names.
    expect(nameNegations('Wand ohne Hartgipsplatte').excluded).toContain('gipskartonplatte');
    expect(nameNegations('Dach ohne Polymerbitumenbahn').excluded).toContain('dichtungsbahn bituminoes');
    // `gipsplatte` reads inside compounds, so `Rigipsplatte` needs no key of its own.
    expect(expandSynonyms('Rigipsplatte')).toEqual(expandSynonyms('Gipsplatte'));
    // What a key consumed inside a compound leaves forms no whole word: `Betonbewehrung` is rebar, not concrete too.
    expect(expandSynonyms('Betonbewehrung').concepts).toEqual(expandSynonyms('Bewehrung').concepts);
    for (const name of ['Betonbewehrung', 'Bewehrung']) expect(await assigned(name), name).toBe('06.003');
    // `Steel` only says how the concrete is reinforced.
    expect(codes('Steel reinforced concrete', 1)).toEqual(['01.002']);
    expect(await assigned('Steel reinforced concrete')).toBeUndefined();
  });

  it('affirms only a lone term or the family all alternatives share', async () => {
    const lacking = (de: string) => ({ ...material(dataset, '02.001'), code: '02.990', name: { de, fr: de } });
    const forced = async (entry: string, name: string) =>
      (await matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], { ...dataset, materials: [...dataset.materials, lacking(entry)] }, { matcher: { match: () => Promise.resolve([{ code: '02.990', score: 1 }]) } })).assignments.get(name)?.code;
    expect(await forced('Mauerwerk (ohne Backstein)', 'Masonry')).toBe('02.990');
    expect(await forced('Wärmedämmung (ohne EPS)', 'Wärmedämmung')).toBe('02.990');
  });

  it('keeps a family the name affirms, and leaves a name that negates itself unassigned', async () => {
    for (const name of ['Timber without lumber', 'Wood without lumber', 'Plywood without wood', 'Plywood without lumber']) expect(codes(name).length, name).toBeGreaterThan(0);
    expect(codes('Timber without lumber')).not.toContain('07.023');
    for (const name of ['Stainless steel without steel', 'Concrete without concrete', 'Steel without steel', 'Glass without glass', 'Plywood without wood']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // German and English read alike and never assign. A negated compound head excludes nothing (Sperrholz is listed);
    // a word the compound only starts is excluded either way (Glaswolle is not).
    for (const [de, en] of [['Sperrholz ohne Holz', 'Sperrholz ohne wood'], ['Glaswolle ohne Glas', 'Glaswolle ohne glass'], ['Stahlbeton ohne Stahl', 'Stahlbeton ohne steel']]) {
      expect(codes(de, 3), de).toEqual(codes(en, 3));
      expect(await assigned(de), de).toBeUndefined();
      expect(await assigned(en), en).toBeUndefined();
    }
    expect(codes('Sperrholz ohne Holz', 3)[0]).toMatch(/^07\.01[78]$/);
    expect(codes('Glaswolle ohne Glas')).not.toContain('10.001');
  });

  it('matches a key or a compound part only where a word starts or ends', async () => {
    for (const name of ['Fireproofing', 'Soundproofing', 'Plumber']) expect(await assigned(name), name).toBeUndefined();
    expect(codes('Daemmung mit Aluminiumkaschierung', 1)).not.toEqual(['06.002']);
    expect(codes('Ortbetonpfahl 700 mm', 3)).not.toContain('01.002');
    // Compounds the keys are meant for still match.
    expect(await assigned('Holzfaserdämmung')).toBe('10.009');
    expect(await assigned('Chromstahl')).toBe('06.006');
    expect(nameNegations('Beton ohne Stahlbetonbewehrung').excluded).toContain('armierungsstahl');
  });

  it('breaks ties on the authored words, and reads a short word glued in a KBOB term', () => {
    // EPS, Glaswolle and Steinwolle tie on `Wärmedämmung`; the authored EPS decides.
    expect(codes('Wärmedämmung, EPS', 1)).toEqual(['10.004']);
    // Then the synonym keys: Betonfertigteil covers `prefabbeton`, plain concrete only shares `beton`;
    // a lone term gives no family credit, or Glasfaserbeton would win on `beton`.
    expect(lexicalMatch({ name: 'DD prefabbeton gevel', ifcType: 'IfcWall' }, dataset, 1)[0]?.code).toMatch(/^01\.04[12]$/);
    // `osb` of `OSB Platte` is no abbreviation, yet starts the compound `OSBplatte`.
    const glued = { ...material(dataset, '07.015'), code: '07.990', name: { de: 'Holzwerkstoff OSBplatte', fr: 'Holzwerkstoff OSBplatte' } };
    const withGlued = { ...dataset, materials: [...dataset.materials, glued] };
    expect(lexicalMatch({ name: 'Holzwerkstoff' }, withGlued, 50).map((c) => c.code)).toContain('07.990');
    expect(lexicalMatch({ name: 'Holzwerkstoff ohne sheathing' }, withGlued, 50).map((c) => c.code)).not.toContain('07.990');
  });
});

describe('two-key names, self-negating synonyms and bitumen membranes (Neon r3 on #13368)', () => {
  const assigned = async (name: string) => (await matchMaterials([{ elementId: 1, materialName: name, quantities: { kg: 1 } }], dataset)).assignments.get(name)?.code;

  it('never assigns a two-key name on the authored words of one key', async () => {
    for (const name of ['Beton Stahl', 'Stahl Beton', 'Wärmedämmung Beton', 'Beton Wärmedämmung', 'Beton Holz', 'Beton Aluminium', 'Beton Kies', 'Beton Isolierung', 'Stahlbeton Holz']) {
      expect(await assigned(name), name).toBeUndefined();
    }
    // A key named only through its terms counts: no KBOB entry says `vorfabriziert` (/code-review on e0e8ee38cf).
    // Either Betonfertigteil is right for C50/60, as the benchmark accepts.
    expect(await assigned('_Beton_C50-60_vorfabrizierte_Elemente_wg')).toMatch(/^01\.04[12]$/);
    // Part of a term names no key: `Dichtungsbahn Gummi (EPDM)` names one of `Bitumen EPDM` (/code-review on fe2a46e88c).
    const epdm = indexedTokens('09.004');
    expect(keysNamed(expandSynonyms('Bitumen EPDM').concepts, epdm)).toBe(0.5);
    // The family every alternative shares names the key: Sperrholz is timber.
    expect(keysNamed(expandSynonyms('Timber Beton').concepts, indexedTokens('07.017'))).toBe(0.5);
    // A key with no word of its own is named by none.
    expect(keysNamed([{ terms: [], key: '', words: [] }], epdm)).toBe(0);
    // A key's own words are tokens, so a candidate can name `beton mit bewehrung` (`mit` is no token).
    expect(expandSynonyms('Beton mit Bewehrung').concepts[0].words).toEqual(['beton', 'bewehrung']);
    // An unexplained word does not lift the guard (/code-review on 094ebc1c53).
    for (const name of ['Beton Stahl Sichtqualität', 'Beton Holz Platte', 'Wärmedämmung Beton Wand']) expect(await assigned(name), name).toBeUndefined();
    // Nor does part of a term through the synonyms: `Dichtungsbahn` is no bitumen (/code-review on 794f237d67).
    for (const name of ['Bitumen EPDM', 'EPDM Bitumen']) expect(await assigned(name), name).toBeUndefined();
    // Both keys named still assigns.
    for (const name of ['Beton Glas', 'Beton Glas Ecomur']) expect(await assigned(name), name).toBe('03.023.01');
    for (const name of ['Holz Stahl', 'Holz Stahl Tür']) expect(await assigned(name), name).toBe('12.010');
  });

  it('reads negating a synonym or the family of an affirmed word as unclear', async () => {
    const selfNegating = ['Timber without wood', 'Wood without timber', 'Hout without wood', 'Bois sans wood', 'Bitumen ohne Bitumenbahn', 'Beton ohne Ortbeton', 'Gipsplatte ohne Rigips', 'Rigips ohne Gipsplatte', 'Plywood without timber'];
    for (const name of selfNegating) {
      expect(nameNegations(name).unclear, name).toBe(true);
      expect(await assigned(name), name).toBeUndefined();
    }
    // A negation that rules out every term of the affirmed key leaves only its family: `Verchromen, Stahl` is no stainless steel.
    expect(nameNegations('Edelstahl ohne Blech').unclear).toBe(true);
    expect(await assigned('Edelstahl ohne Blech')).toBeUndefined();
    for (const name of ['Dichtungsbahn ohne EPDM', 'Beton ohne Bewehrung', 'Holz ohne Holzfaser', 'Stahlbeton ohne Bewehrungsmatten', 'Stahl ohne Blech']) expect(nameNegations(name).unclear, name).toBe(false);
    expect(await assigned('Dichtungsbahn ohne EPDM')).toBe('09.003');
    expect(await assigned('Beton ohne Bewehrung')).toBe('01.002');
  });

  it('excludes every bituminous membrane, elastomer bitumen too, on ohne Bitumenbahn', async () => {
    const bituminous = dataset.materials.map((m) => m.code).filter((c) => c.startsWith('09.003'));
    expect(bituminous).toHaveLength(3);
    for (const name of ['Dichtungsbahn ohne Bitumenbahn', 'Dach ohne Polymerbitumenbahn', 'Dichtungsbahn ohne Bitumen']) {
      const listed = codes(name, dataset.materials.length);
      for (const code of bituminous) expect(listed, `${name}: ${code}`).not.toContain(code);
    }
    expect(codes('Dichtungsbahn ohne Bitumenbahn', 2).sort()).toEqual(['09.004', '09.005']);
    // Only the negation rules them out: a plain Bitumenbahn still takes the generic entry, not a Sopralen product.
    for (const name of ['Bitumenbahn', 'Bitumen']) expect(await assigned(name), name).toBe('09.003');
  });

  it('covers a key on part of a term alone, of several keys only where the candidate names it (#13368)', () => {
    // One key: half a term still ranks (`EPDM` lists the bituminous Dichtungsbahn low).
    expect(conceptCoverage(expandSynonyms('EPDM').concepts, indexedTokens('09.003'))).toBeGreaterThan(0);
    // Two keys: part of the bitumen term covers the key but does not count it (0.75 / 2).
    expect(conceptCoverage(expandSynonyms('Bitumen EPDM').concepts, indexedTokens('09.004'))).toBe(0.375);
    // A key the candidate names by its words but no term covers adds no share.
    expect(conceptCoverage([{ terms: [['aaaa']], key: 'beton', words: ['beton'] }, { terms: [['zzzz']], key: 'zzzz', words: ['zzzz'] }], ['hochbaubeton', 'zzzz'])).toBe(0.25);
    // A generic candidate word names no specific key: `platte` is no `gipsplatte`.
    expect(keysNamed(expandSynonyms('Gipsplatte').concepts, ['platte'])).toBe(0);
  });

  it('gives a generic candidate word no credit against a specific KBOB term', () => {
    expect(conceptCoverage([{ terms: [['gipskartonplatte']], key: '', words: [] }], ['platte'])).toBe(0);
    expect(conceptCoverage([{ terms: [['gipskartonplatte']], key: '', words: [] }], ['gipskartonplatte'])).toBe(1);
  });
});

describe('lexical matcher benchmark', () => {
  it('has an eligible synthetic candidate for every labelled benchmark case', () => {
    const codes = dataset.materials.map(({ code }) => code);
    for (const { accept, query } of [...bench.cases, ...bench.holdout]) {
      if (accept.length === 0) continue;
      expect(codes.some((code) => accepted(code, accept)), query).toBe(true);
    }
  });

  it('stops the other workers and aborts in-flight matches on the first failure (Neon r1, #13356)', async () => {
    let calls = 0;
    const signals: (AbortSignal | undefined)[] = [];
    // Whether each in-flight call's signal was aborted when its own work ended.
    const abortedWhenDone: boolean[] = [];
    const failing: Matcher = {
      match: (_query, _dataset, _topK, signal) => {
        const call = calls++;
        signals.push(signal);
        return new Promise((resolve, reject) => setTimeout(() => {
          if (call === 0) return reject(new Error('provider down'));
          abortedWhenDone.push(signal?.aborted === true);
          resolve([]);
        }, call === 0 ? 5 : 10));
      },
    };
    await expect(scoreBenchmark(failing, dataset, bench.cases.slice(0, 12), 4)).rejects.toThrow('provider down');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(4);
    // Every call, the failing one too, got the signal the failure aborted.
    expect(signals.map((s) => (s?.reason as Error | undefined)?.message)).toEqual(Array(4).fill('provider down'));
    expect(abortedWhenDone).toEqual([true, true, true]);
  });

  it('scores with at least one worker and at most one per case (#13356)', async () => {
    for (const concurrency of [0, Infinity]) expect((await scoreBenchmark(lexicalMatcher, dataset, bench.cases.slice(0, 2), concurrency)).n).toBe(2);
  });

  // `cases` were tuned on, so their floor guards regressions; `holdout` measures generalisation.
  it.each([
    ['cases', { top1: 0.95, top3: 0.98 }],
    ['holdout', { top1: 0.5, top3: 0.6 }],
  ] as const)('keeps %s accuracy above the floor', async (set, floor) => {
    const { top1, top3, n, misses } = await scoreBenchmark(lexicalMatcher, dataset, bench[set]);
    console.log(`${set}: top-1 ${top1}/${n}, top-3 ${top3}/${n}${misses.map((m) => `\n  ${m}`).join('')}`);
    expect(top1 / n).toBeGreaterThanOrEqual(floor.top1);
    expect(top3 / n).toBeGreaterThanOrEqual(floor.top3);
  });
});
