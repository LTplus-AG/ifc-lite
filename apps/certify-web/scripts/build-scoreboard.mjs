/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writes public/scoreboard-data.json (`ifc-certify-scoreboard/v1`) from a
 * benchmark report and scoreboard-cases.json.
 *
 * Usage: node scripts/build-scoreboard.mjs <exclusive-102-benchmark.json>
 *
 * Only files in the public fixture manifest are listed, under their public
 * name. Paths and the name of the benchmark machine stay out.
 */

import { readFileSync, writeFileSync } from 'node:fs';

const [input] = process.argv.slice(2);
if (!input) throw new Error('Usage: node scripts/build-scoreboard.mjs <benchmark.json>');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const benchmark = json(input);
const publicNames = new Map(json(new URL('../../../tests/models/manifest.json', import.meta.url)).files.map(file => [file.sha256, file.path]));
const { references, cases } = json(new URL('./scoreboard-cases.json', import.meta.url));

const TOOLS = [
  ['ifc-parse', 'Verified parser', 'Whole file: exchange structure and argument grammar'],
  ['ifc-audit', 'Verified parser, ids and references', 'The same, plus unique ids and resolved references'],
  ['ifc-bind', 'Verified field ledger', 'The same, plus header, entity and every attribute slot'],
  ['typecli', 'Verified attribute types', 'The field ledger, plus the type of every value'],
  ['rust-parse', 'IFClite parser (Rust, not verified)', 'Tokenizes and parses each record. No check of the file or the schema'],
];

const files = Object.values(benchmark.files).map(file => ({ ...file, name: publicNames.get(file.sha256) }));
const unknown = files.filter(file => file.name === undefined);
if (unknown.length) throw new Error(`${unknown.length} files are not in the public fixture manifest`);
files.sort((a, b) => a.name.localeCompare(b.name, 'en'));

const outcome = ({ status, skipped }) => (skipped ? 'unsupported' : status === 0 ? 'accepted' : 'refused');
const ms = seconds => Math.round(seconds * 1e5) / 100;
const models = files.map(({ name, sha256, schema, bytes, tools }) => {
  const records = tools['ifc-parse'].records;
  const scanners = [tools['rust-scan'], tools['rust-parse']];
  return {
    name, sha256, schema, bytes, records, sameRecords: scanners.every(tool => tool.records === records),
    checks: Object.fromEntries(TOOLS.map(([id]) => [id, tools[id].status === 0 ? { outcome: 'accepted', ms: ms(tools[id].wall_s) } : { outcome: outcome(tools[id]) }])),
  };
});

// Speeds are only comparable on the files that every tool read.
const common = files.filter(({ tools }) => TOOLS.every(([id]) => tools[id].status === 0));
const bytes = common.reduce((sum, file) => sum + file.bytes, 0);
const speed = TOOLS.map(([id, label, scope]) => {
  const seconds = common.reduce((sum, file) => sum + file.tools[id].wall_s, 0);
  return { id, label, scope, ms: ms(seconds), megabytesPerSecond: Math.round(bytes / seconds / 1e6) };
});

const output = {
  format: 'ifc-certify-scoreboard/v1',
  method: {
    cpu: benchmark.method.cpu, runs: benchmark.method.runs,
    timing: 'Time from process start to the end of output. Median of the runs, with a warm file cache.',
    release: '4cf7173ec75c3cd780f5653ee37256a817b00d3d', binaries: Object.fromEntries(Object.entries(benchmark.rattle_binaries).map(([id, { sha256 }]) => [id, sha256])),
  },
  totals: {
    models: models.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), records: models.reduce((sum, model) => sum + model.records, 0),
    sameRecords: models.filter(model => model.sameRecords).length,
  },
  speed: { models: common.length, bytes, tools: speed },
  references, cases, models,
};
writeFileSync(new URL('../public/scoreboard-data.json', import.meta.url), `${JSON.stringify(output, null, 1)}\n`);
console.log(`${models.length} models, ${output.totals.records} records, ${common.length} read by every tool`);
