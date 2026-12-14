/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Smoke test for the @ifc-lite/lca nightly, run by release-nightly.mjs
 * `verify` in a clean install of the packed tarball, where @ifc-lite/ai and
 * what it depends on are their published npm versions. Loads both entry
 * points and assesses one element against the bundled KBOB dataset. Any
 * throw or a non-positive total exits non-zero, and the nightly then leaves
 * lca out. Never run inside the repo: workspace packages would shadow npm.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { calculate, parseDataset } from '@ifc-lite/lca';
import { modelMatcher } from '@ifc-lite/lca/model-matcher';

const require = createRequire(import.meta.url);
const dataset = parseDataset(JSON.parse(readFileSync(require.resolve('@ifc-lite/lca/datasets/kbob-2009-1-2022-v9.0.json'), 'utf8')));
const material = dataset.materials[0];
const result = calculate([{ elementId: 1, materialName: 'smoke', quantities: { m2: 1, m3: 1, kg: 1000 } }], dataset, new Map([['smoke', { code: material.code }]]));
const gwp = result.totals?.gwp?.total;
if (typeof modelMatcher !== 'function') throw new Error('@ifc-lite/lca/model-matcher has no modelMatcher');
if (!(gwp > 0)) throw new Error(`calculate gave GWP ${gwp} for one ${material.unit} of ${material.code}`);
console.log(`lca smoke: ${dataset.materials.length} materials, GWP ${gwp} for one ${material.unit} of ${material.code}`);
