/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('validates IfcRoot.UR1 across 200,000 distinct GlobalIds (#11898)', () => {
  // Run in a separate process so a quadratic regression cannot block the test runner.
  const result = execFileSync(process.execPath, ['--import', 'tsx', 'test/fixtures/global-id-population.ts'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 30_000,
  });
  const { count, findings, halfMs, ms } = JSON.parse(result);
  expect(count).toBe(200_000);
  expect(findings).toBe(0);
  // Scaling check instead of an absolute bound: doubling the population must cost well under
  // 4x (linear is ~2x, quadratic is ~4x), whatever the speed of the machine.
  console.log(`unique scaling ${(ms / halfMs).toFixed(2)}x (${halfMs.toFixed(0)} ms -> ${ms.toFixed(0)} ms)`);
  expect(ms / halfMs).toBeLessThan(3);
  expect(ms).toBeLessThan(15_000); // pathology guard
}, 60_000);
