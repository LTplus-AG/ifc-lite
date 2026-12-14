/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Smoke test for the @ifc-lite/lca nightly, run by release-nightly.mjs
 * `verify` in a clean install of the packed tarball, where @ifc-lite/ai and
 * what it depends on are their published npm versions. Loads both entry
 * points and assesses one element against a tiny synthetic dataset: no
 * network, and no reliance on lca shipping data. Any throw or a wrong total
 * exits non-zero, and the nightly then leaves lca out. Never run inside the
 * repo: workspace packages would shadow npm.
 */

import { calculate, parseDataset } from '@ifc-lite/lca';
import { modelMatcher } from '@ifc-lite/lca/model-matcher';

const factors = (total) => ({ total, production: total * 0.75, disposal: total * 0.25 });
const dataset = parseDataset({
  schema: 'lcadata/dataset@1',
  source: 'smoke',
  version: '1',
  attribution: 'Synthetic test data',
  materials: [{
    code: 'SMOKE.1',
    uuid: '00000000-0000-0000-0000-000000000001',
    group: { de: 'Test', fr: 'Test' },
    name: { de: 'Testbeton', fr: 'Béton de test' },
    unit: 'm3',
    massPer: { unit: 'kg/m3', value: 2400 },
    impacts: { gwp: factors(300), ubp21: factors(400000), pe: factors(1200), peRenewable: factors(100), peNonRenewable: factors(1100) },
    biogenicCarbon: 0,
  }],
});
const result = calculate([{ elementId: 1, materialName: 'smoke', quantities: { m3: 2 } }], dataset, new Map([['smoke', { code: 'SMOKE.1' }]]));
const gwp = result.totals?.gwp?.total;
if (typeof modelMatcher !== 'function') throw new Error('@ifc-lite/lca/model-matcher has no modelMatcher');
if (gwp !== 600) throw new Error(`calculate gave GWP ${gwp} for 2 m3 at 300 per m3, expected 600 (row issue: ${result.rows?.[0]?.issue ?? 'none'})`);
console.log(`lca smoke: GWP ${gwp} for 2 m3 of a synthetic material`);
