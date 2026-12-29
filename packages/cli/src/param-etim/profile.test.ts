/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reference, type Kind } from '../../test/param/package.js';
import { checkFit, readDefinition } from './definition.js';
import { parseProfile } from './profile.js';

function profile(kind: Kind) {
  const url = new URL(`../../test/param-etim/profiles/${kind}.json`, import.meta.url);
  return parseProfile(JSON.parse(readFileSync(url, 'utf8')), kind);
}

describe('ETIM reference profiles (LTplus-AG/ifcx-param#94)', () => {
  it.each(['charging-device', 'duct-valve', 'expansion-vessel'] as Kind[])('fits the %s definition', (kind) => {
    const { json, facts } = readDefinition(reference(kind), kind);
    expect(() => checkFit(json, facts, profile(kind))).not.toThrow();
  });

  it('rejects the same diameter feature mapped to the other valve port', () => {
    const { json, facts } = readDefinition(reference('duct-valve'), 'duct-valve');
    facts.inputs.dn1.portCode = '2';
    expect(() => checkFit(json, facts, profile('duct-valve'))).toThrow(/dn1 have another port code/);
  });
});
