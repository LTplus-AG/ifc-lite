/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectRequiredFeatureCombos, UnhandledCfgShapeError } from './revert-oracle-rust-features.mjs';
import { planRuns } from './revert-oracle-plan-runs.mjs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const combos = (expr) => detectRequiredFeatureCombos(`#![cfg(${expr})]\n#[test]\nfn t() {}\n`, 'x.rs', new Set(['on']));

test('any() with a positive arm beside not() needs only the positive arm (#14200)', () => {
  assert.deepEqual(combos('any(feature = "tools", not(feature = "core"))'), [['tools']]);
  assert.deepEqual(combos('any(not(feature = "core"), feature = "a", feature = "b")'), [['a'], ['b']]);
});

test('a not() the oracle cannot satisfy by turning a feature on is still refused', () => {
  for (const expr of [
    'any(not(feature = "a"), not(feature = "b"))',
    'all(feature = "a", not(feature = "b"))',
    'any(all(feature = "a", feature = "c"), not(feature = "b"))',
    'not(feature = "on")',
  ]) assert.throws(() => combos(expr), UnhandledCfgShapeError, expr);
});

test('the space-plate tests carry their module\'s gate and stay attributable (#14200)', () => {
  const { plans, unassigned } = planRuns(['rust/wasm-bindings/src/api/space_plate_tests.rs'], ROOT);
  assert.deepEqual(unassigned, []);
  assert.deepEqual(plans.map(({ runner }) => runner.args.join(' ')),
    ['test --no-fail-fast -p ifc-lite-wasm --lib --features tools -- api::space_plate_tests::']);
});
