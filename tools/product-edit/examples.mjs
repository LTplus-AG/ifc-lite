// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve, sep } from 'node:path';
// Use the same Git revision as the locked adapter, even with another local checkout.
const metadata = JSON.parse(execFileSync('cargo', [
  'metadata', '--locked', '--format-version', '1', '--manifest-path', 'tools/product-edit/Cargo.toml',
  '--filter-platform', 'wasm32-unknown-unknown',
], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
const packages = metadata.packages.filter((pkg) => pkg.name === 'ifcx-param');
assert.equal(packages.length, 1);
export const examples = resolve(packages[0].manifest_path, '../../../docs/examples/tools') + sep;
