/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { loadSchema, Model, validateModel } from '../../src/index.js';

const size = 200_000;
const schema = await loadSchema('IFC4');
const model = new Model(schema, {
  *ids() { for (let id = 1; id <= size; id++) yield id; },
  type: () => 'IFCGROUP',
  text: id => `#${id}=IFCGROUP('${id.toString(16).padStart(22, '0')}',$,$,$,$);`,
});
const started = performance.now();
const report = validateModel(model, { categories: ['unique_rule'] });
console.log(JSON.stringify({ count: report.stats.instances, findings: report.findings.length, ms: performance.now() - started }));
