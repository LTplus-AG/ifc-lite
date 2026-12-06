/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createClashEngine, type ClashElement } from '@ifc-lite/clash';
import { HostClashRuleRefusal, hostClashRulesToEngine, hostRuleMemberships, type HostClashRule } from './host-rules.js';

let ref = 1;
/** A 1 m cube in model `model`, its lower x face at `x`. */
function cube(model: string, tag: string, x: number): ClashElement {
  const v = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((c, i) => (i % 3 === 0 ? c + x : c));
  const positions = new Float32Array(v);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  return { key: `${model}-${ref}`, ref: ref++, model, tag, bounds: { min: [x, 0, 0], max: [x + 1, 1, 1] }, positions, indices };
}

const rule = (patch: Partial<HostClashRule>): HostClashRule => ({
  id: 'arc-str', name: 'ARC vs STR', a: { slots: ['arc'], selector: '*' }, b: { slots: ['str'], selector: '*' },
  mode: 'hard', tolerance: 0.01, clearance: null, reportTouch: false, severity: 'major', enabled: true, ...patch,
});

describe('host clash rules', () => {
  // A wall of ARC overlaps a beam of STR by 5 mm; a pipe of MEP overlaps the wall by 0.5 m.
  const wall = cube('arc', 'IfcWall', 0);
  const beam = cube('str', 'IfcBeam', 0.995);
  const pipe = cube('mep', 'IfcPipeSegment', 0.5);
  const elements = [wall, beam, pipe];
  const run = (rules: HostClashRule[]) => createClashEngine({ backend: 'ts' }).run(elements, hostClashRulesToEngine(rules, elements), { tolerance: 0.002 });

  it('runs each rule with its own tolerance, not the panel\'s', async () => {
    assert.equal((await run([rule({ tolerance: 0.01 })])).clashes.length, 0, '5 mm is within a 10 mm tolerance');
    const strict = await run([rule({ tolerance: 0.001 })]);
    assert.deepEqual(strict.clashes.map((c) => [c.a.model, c.b.model].sort()), [['arc', 'str']]);
    assert.equal(strict.clashes[0]!.severity, 'major');
  });

  it('reaches only the slots a rule names', async () => {
    // The pipe overlaps the wall deeply, but no rule names MEP.
    const result = await run([rule({ tolerance: 0 })]);
    assert.ok(result.clashes.every((c) => c.a.model !== 'mep' && c.b.model !== 'mep'));
  });

  it('applies the selector within the named slots', async () => {
    assert.equal((await run([rule({ tolerance: 0, b: { slots: ['str'], selector: 'IfcColumn' } })])).clashes.length, 0);
  });

  it('matches nothing on a side without slots', async () => {
    assert.equal((await run([rule({ tolerance: 0, b: { slots: [], selector: '*' } })])).clashes.length, 0);
  });

  it('checks a side against itself without B', async () => {
    const result = await run([rule({ tolerance: 0, a: { slots: ['arc', 'mep'], selector: '*' }, b: null })]);
    assert.deepEqual(result.clashes.map((c) => [c.a.model, c.b.model].sort()), [['arc', 'mep']]);
  });

  it('describes each rule\'s membership by its (parsed, sorted) slots and selectors, for the run document', () => {
    assert.deepEqual(hostRuleMemberships([rule({ a: { slots: ['arc', 'z'], selector: 'IfcWall' }, b: null })]), [
      { id: 'arc-str', hostSlotsA: ['arc', 'z'], hostSelectorA: 'IfcWall', hostSlotsB: null, hostSelectorB: null },
    ]);
  });

  it('refuses rules that name slots with no gathered elements, naming each once and sorted', () => {
    const rules = [rule({ b: { slots: ['str-typo'], selector: '*' } }), rule({ id: 'self', a: { slots: ['gone', 'str-typo', 'arc'], selector: '*' }, b: null })];
    assert.throws(() => hostClashRulesToEngine(rules, elements), (err: unknown) =>
      err instanceof HostClashRuleRefusal && /no loaded geometry: gone, str-typo\./.test(err.message));
  });
});
