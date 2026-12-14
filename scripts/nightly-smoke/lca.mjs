/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Smoke test for the @ifc-lite/lca nightly, run by release-nightly.mjs
 * `verify` in a clean install of the packed tarball, where @ifc-lite/ai and
 * what it depends on are their published npm versions. Assesses one element
 * against a tiny synthetic dataset, and runs one model match through a stub
 * transport, so lca's calls into npm's @ifc-lite/ai (runModelRequest,
 * parseJsonOutput, the budget) run for real: no network, and no reliance on
 * lca shipping data. Any throw or a wrong total
 * exits non-zero, and the nightly then leaves lca out. Never run inside the
 * repo: workspace packages would shadow npm.
 */

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { calculate, parseDataset } from '@ifc-lite/lca';
import { modelMatcher } from '@ifc-lite/lca/model-matcher';

// The @ifc-lite/ai lca itself resolves, wherever npm placed it.
const fromLca = createRequire(import.meta.resolve('@ifc-lite/lca'));
const { createRootBudget } = await import(pathToFileURL(fromLca.resolve('@ifc-lite/ai')).href);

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
if (gwp !== 600) throw new Error(`calculate gave GWP ${gwp} for 2 m3 at 300 per m3, expected 600 (row issue: ${result.rows?.[0]?.issue ?? 'none'})`);

// A transport answering as a model would: rank the first listed entry.
let requests = 0;
const transport = async (call) => {
  requests += 1;
  const text = JSON.stringify({ ranking: [{ candidate: 1, score: 0.9 }] });
  call.onChunk(text);
  call.onFinishReason('stop');
  call.onComplete(text);
};
const matcher = modelMatcher({ model: 'smoke', transport, budget: createRootBudget({ maxRequests: 2, maxOutputTokens: 4096 }) });
const matched = await matcher.match({ name: 'Testbeton', ifcType: 'IfcWall' }, dataset, 1);
if (requests !== 1 || matched.length !== 1 || matched[0].code !== 'SMOKE.1' || matched[0].score !== 0.9) {
  throw new Error(`modelMatcher gave ${JSON.stringify(matched)} after ${requests} request(s), expected SMOKE.1 at 0.9 after 1`);
}
console.log(`lca smoke: GWP ${gwp} for 2 m3 of a synthetic material; model match ${matched[0].code} at ${matched[0].score}`);
