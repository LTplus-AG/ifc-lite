/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hashInputs } from './inputs-hash.js';

interface InputsVector {
  name: string;
  definition: string;
  type: Record<string, unknown>;
  occurrence: Record<string, unknown>;
  digest: string;
}

const { inputsHash: vectors } = JSON.parse(
  readFileSync(new URL('../../../../tests/vectors/ifcx-param/inputs-hash.json', import.meta.url), 'utf8'),
) as { inputsHash: InputsVector[] };

// The input type projections come from wall-basin.json, pipe-elbow.json and the "every metadata
// location" document in upstream spec/vectors/hashes.json, and value-types from its tools/hashes.mjs.
const inputsById: Record<string, Record<string, unknown>> = {
  'example.org/sanitary/wall-basin': {
    width: { type: 'length' }, depth: { type: 'length' }, bowlHeight: { type: 'length' },
    wasteDiameter: { type: 'length' }, tailLength: { type: 'length' }, tapHoleOffset: { type: 'length' },
    material: { type: 'material' },
  },
  'example.org/pipe/copper-elbow': {
    dn: { type: { enum: 'DN' } }, angle: { type: 'angle' }, material: { type: 'material' },
  },
  'example.org/test/projection': {
    width: { type: 'length' }, mountHeight: { type: 'length' }, bracket: { type: 'boolean' },
    finish: { type: { enum: 'Finish' } }, spare: { type: { slot: {} } },
  },
  'example.org/test/value-types': {
    drop: { type: 'pressure' }, delay: { type: 'time' }, flow: { type: 'volumetricFlow' },
    supply: { type: 'voltage' }, ratio: { type: 'dimensionless' },
  },
};

for (const vector of vectors) {
  it(`#13035 inputsHash: ${vector.name}`, () => {
    const id = vector.definition.split('@')[0];
    const attributes = new Map([...Object.entries(vector.type), ...Object.entries(vector.occurrence)]);
    assert.equal(hashInputs(attributes, { id, inputs: inputsById[id] }).inputsHash, vector.digest);
  });
}

it('#13035 preserves whole slots and rejects undeclared input keys and wrong input families', () => {
  const id = 'example.org/test/projection';
  const definition = { id, inputs: inputsById[id] };
  const slot = { definition: 'example.org/hardware/lever-handle@1.0.0', digest: 'pin', values: { leverLength: 0.12 } };
  const attributes = new Map<string, unknown>([['ifcxparam::slot::org.example::test.projection::spare', slot]]);

  assert.deepEqual({ ...hashInputs(attributes, definition).values }, { spare: slot });
  for (const key of [
    'ifcxparam::value::org.example::test.projection::spare',
    'ifcxparam::slot::org.example::test.projection::width',
    'ifcxparam::value::org.example::test.projection::typo',
    'ifcxparam::value::org.example::test.unpinned::width',
    'ifcxparam::bind::org.example::test.projection::context',
  ]) {
    assert.throws(() => hashInputs(new Map([[key, 1]]), definition), /Undeclared parametric input key/);
  }
});
