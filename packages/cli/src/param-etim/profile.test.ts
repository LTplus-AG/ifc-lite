/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reference, type Kind } from '../../test/param/package.js';
import { checkFit, readDefinition } from './definition.js';
import { parseProfile } from './profile.js';

function rawProfile(kind: Kind) {
  const url = new URL(`../../test/param-etim/profiles/${kind}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as {
    classes: object; axes: object; otherFeatures: object; notInClass?: object;
    features: { to: unknown; onlyWhen?: object }[];
  };
}

function profile(kind: Kind) {
  return parseProfile(rawProfile(kind), kind);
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

  it.each(['string', 'material', { slot: 'body' }, 'unknown'])('rejects a nonnumeric bolt count of type %j', (type) => {
    const { json, facts } = readDefinition(reference('expansion-vessel'), 'expansion-vessel');
    facts.inputs.boltCount.type = type;
    expect(() => checkFit(json, facts, profile('expansion-vessel'))).toThrow(/boltCount have another type/);
  });

  it.each(['classes', 'axes', 'otherFeatures', 'notInClass'] as const)('rejects unknown members of %s', (key) => {
    const raw = rawProfile('charging-device');
    const changed = { ...raw, [key]: { ...raw[key], extra: true } };
    expect(() => parseProfile(changed, 'charging-device')).toThrow(`/${key}/extra is not known`);
  });

  it('rejects unsupported conditions instead of silently dropping them', () => {
    const raw = rawProfile('expansion-vessel');
    const feature = raw.features.find(f => f.to === 'boltCount')!;
    feature.onlyWhen = { ...feature.onlyWhen, unless: 'maintenance' };
    expect(() => parseProfile(raw, 'expansion-vessel')).toThrow('/onlyWhen/unless is not known');
  });
});
