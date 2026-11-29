/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('validates IfcRoot.UR1 across 200,000 distinct GlobalIds (#11898)', () => {
  // The child deadline allows runner contention and still stops an all-pairs
  // regression, which would try almost 20 billion comparisons on this input.
  const result = execFileSync(process.execPath, ['--import', 'tsx', 'test/fixtures/global-id-population.ts'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 10_000,
  });
  const { count, findings } = JSON.parse(result);
  expect(count).toBe(200_000);
  expect(findings).toBe(0);
}, 15_000);
