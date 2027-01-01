/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a file merged from two models can keep both IfcProjects. The check
 * reads every position with one length unit, so projects with different ones
 * are refused; projects with the same unit are checked as before.
 */

import { describe, expect, it } from 'vitest';
import { FloodCheckRefusal } from '../src/errors.js';
import { extractModelFacts } from '../src/model/extract.js';
import { parseStep, syntheticHouse, type Extra } from './synthetic-model.js';

const secondProject = (prefix: string) => second((b) => b.add(`IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.)`));
const second = (unitOf: (b: Extra) => number) => (b: Extra) => {
  const unit = unitOf(b);
  b.add(`IFCPROJECT(${b.guid()},$,'Second',$,$,$,$,$,#${b.add(`IFCUNITASSIGNMENT((#${unit}))`)})`);
};

describe('a file with two projects (#14634)', () => {
  it('is refused when their length units differ', async () => {
    const store = await parseStep(syntheticHouse({ extra: secondProject('.MILLI.') }));
    let refusal: unknown;
    try {
      extractModelFacts(store);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(FloodCheckRefusal);
    expect((refusal as FloodCheckRefusal).code).toBe('mixed-length-units');
  });

  it('is refused when a length unit is stated but cannot be read', async () => {
    const span = second((b) => {
      const zero = b.add(`IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.),#${b.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')})`);
      return b.add(`IFCCONVERSIONBASEDUNIT(#${b.add('IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)')},.LENGTHUNIT.,'SPAN',#${zero})`);
    });
    const store = await parseStep(syntheticHouse({ extra: span }));
    expect(() => extractModelFacts(store)).toThrow(FloodCheckRefusal);
  });

  it('is checked when they agree', async () => {
    const one = extractModelFacts(await parseStep(syntheticHouse()));
    const two = extractModelFacts(await parseStep(syntheticHouse({ extra: secondProject('$') })));
    expect(two.candidates.length).toBeGreaterThan(0);
    expect(two.candidates.map((c) => c.position)).toEqual(one.candidates.map((c) => c.position));
  });
});
