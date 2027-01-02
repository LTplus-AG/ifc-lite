/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { bakeProfileDigest, effectiveProfile, evaluationProfile, listsRepresentations, type ProfiledDefinition } from './bake-profile.js';

const BODY = 'sha256-b51dda2865d301599fa2b43f711f4e6fa5b27de79f223886272d6ece65022ff9';
const BODY_AND_CLEARANCE = 'sha256-b4dea6d14225b453a6793c34c47b7ada6c7cf7ce37fdcf4ae0dd98de9d4ccd0b';
const body = [{ identifier: 'Body', ops: [] }];
/** Has a body and envelopes. */
const basin: ProfiledDefinition = { representations: body, interface: { envelopes: { functional: {} } }, context: undefined };
/** Has a body alone. */
const elbow: ProfiledDefinition = { representations: body, interface: { ports: {} }, context: undefined };

// The names and digests of `bakeProfileDigest` in spec/vectors/hashes.json of ifcx-param.
for (const [name, definition, representations, digest] of [
  ['basin, Body and Clearance', basin, ['Body', 'Clearance'], BODY_AND_CLEARANCE],
  ['basin, Body only', basin, ['Body'], BODY],
  ['basin, no Body in the list: it is always baked', basin, ['Clearance'], BODY_AND_CLEARANCE],
  ['basin, an empty list', basin, [], BODY],
  ['basin, another order and one name twice', basin, ['Clearance', 'Body', 'Clearance'], BODY_AND_CLEARANCE],
  ['basin, an identifier it does not declare', basin, ['Annotation', 'Body', 'Clearance'], BODY_AND_CLEARANCE],
  ['elbow, Body and Clearance: it declares no Clearance', elbow, ['Body', 'Clearance'], BODY],
  ['elbow, Body only', elbow, ['Body'], BODY],
] as const) {
  it(`ifcx-param bakeProfileDigest: ${name}`, () => assert.equal(bakeProfileDigest(definition, { representations }), digest));
}

it('takes a project without a profile, or with one that lists no representations, as Body alone', () => {
  for (const profile of [undefined, null, {}, [], 'Body', { representations: 'Clearance' }, { cutHeight: 1 }]) {
    assert.equal(bakeProfileDigest(basin, profile), BODY);
    assert.equal(listsRepresentations(profile), false);
  }
  assert.equal(listsRepresentations({ representations: [] }), true);
});

it('takes a Clearance that the definition declares, and none from envelopes that are empty', () => {
  const profile = { representations: ['Clearance', 7, null] };
  assert.deepEqual(effectiveProfile({ ...elbow, representations: [...body, { identifier: 'Clearance' }] }, profile), { representations: ['Body', 'Clearance'] });
  assert.deepEqual(effectiveProfile({ ...elbow, interface: { envelopes: {} } }, profile), { representations: ['Body'] });
  assert.deepEqual(effectiveProfile({ representations: undefined, interface: undefined, context: undefined }, profile), { representations: ['Body'] });
});

it('has the height of the cut only for a definition that reads it', () => {
  const profile = { representations: ['Body'], cutHeight: 1.2 };
  assert.deepEqual(effectiveProfile(elbow, profile), { representations: ['Body'] });
  assert.deepEqual(effectiveProfile({ ...elbow, context: { cut: { kind: 'viewCut' } } }, profile), profile);
});

it('ifcx-param#95 keeps the project request for nested uses while checking the parent digest alone', () => {
  const profile = { representations: ['Clearance'] };
  const parent = { ...elbow, hasUse: true };
  assert.deepEqual(evaluationProfile(parent, profile), ['Body', 'Clearance']);
  assert.equal(bakeProfileDigest(parent, profile), BODY);
  assert.equal(bakeProfileDigest(basin, profile), BODY_AND_CLEARANCE);
});
