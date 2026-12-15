/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { stableVersionCandidates } from '../src/utils/config-fixers.js';

describe('stableVersionCandidates', () => {
  it('skips nightly snapshots and other prereleases, newest stable first', () => {
    const versions = ['0.0.0-stage', '1.0.0', '1.1.0', '1.1.1-nightly-20261214135630.g1d07f14', '1.2.0-beta.1', '1.1.1-nightly-20261215014300.gabcdef0'];
    expect(stableVersionCandidates(versions)).toEqual(['1.1.0', '1.0.0']);
  });

  it('keeps the last ten stable versions even when nightlies outnumber them', () => {
    const stable = Array.from({ length: 12 }, (_, i) => `1.${i}.0`);
    const nightlies = Array.from({ length: 30 }, (_, i) => `1.12.0-nightly-202612${String(i).padStart(2, '0')}000000.g1d07f14`);
    expect(stableVersionCandidates([...stable, ...nightlies])).toEqual(stable.slice(-10).reverse());
  });
});
