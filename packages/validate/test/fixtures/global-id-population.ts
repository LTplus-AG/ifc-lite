/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { loadSchema, Model, validateModel } from '../../src/index.js';

const size = 200_000;
const schema = await loadSchema('IFC4');

function run(count: number) {
  const model = new Model(schema, {
    *ids() { for (let id = 1; id <= count; id++) yield id; },
    type: () => 'IFCGROUP',
    text: id => `#${id}=IFCGROUP('${id.toString(16).padStart(22, '0')}',$,$,$,$);`,
  });
  const started = performance.now();
  const report = validateModel(model, { categories: ['unique_rule'] });
  return { report, ms: performance.now() - started };
}

// Best of 3 per size so JIT warm-up and scheduler noise do not skew the scaling ratio.
function best(count: number) {
  const runs = [run(count), run(count), run(count)];
  return { report: runs[2].report, ms: Math.min(...runs.map(r => r.ms)) };
}

const half = best(size / 2);
const full = best(size);
console.log(JSON.stringify({
  count: full.report.stats.instances,
  findings: full.report.findings.length,
  halfMs: half.ms,
  ms: full.ms,
}));
