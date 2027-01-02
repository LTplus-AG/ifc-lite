// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const IFC = process.env.IFC;
assert(IFC, 'Set IFC to a built ifc-lite checkout');
const deadline = Date.now() + 75000;
const scratch = mkdtempSync(join(here, '.run-'));
try {
  const cli = join(scratch, 'benchmark.mjs');
  copyFileSync(join(here, 'benchmark.mjs'), cli);
  function run(args, exit = 0, program = process.execPath) {
    const timeout = deadline - Date.now();
    assert(timeout > 0, 'Benchmark deadline exceeded');
    const child = spawnSync(program, args, {
      encoding: 'utf8',
      env: { ...process.env, IFC },
      timeout,
      killSignal: 'SIGKILL',
    });
    if (child.error) throw child.error;
    assert.equal(child.status, exit, child.stderr + child.stdout);
    return child.stdout;
  }
  run([cli, 'generate', scratch]);
  const read = (file) => readFileSync(join(scratch, file), 'utf8');
  const expected = JSON.parse(read('expected.json'));
  const names = Object.keys(expected.cases);
  assert.equal(names.length, 3);
  for (const file of ['expected.json', ...names.map((n) => n + '.ifc')]) {
    assert.equal(read(file), readFileSync(join(here, 'fixtures', file), 'utf8'), file);
  }
  // The adapter receives only the STEP files as benchmark data.
  rmSync(join(scratch, 'expected.json'));
  const result = JSON.parse(run([join(here, 'ifc-lite.mjs'), scratch]));
  function score(data, exit = 0) {
    const file = join(scratch, 'results.json');
    writeFileSync(file, JSON.stringify(data));
    const report = JSON.parse(run([cli, 'score', file], exit));
    assert.equal(report.passed, exit === 0);
    assert.equal(report.total, 9);
    if (exit) assert(report.errors.length);
    else assert.equal(report.matched, report.total);
    return report;
  }
  const report = score(result);
  const web = score(JSON.parse(run([join(here, 'web-ifc.mjs'), scratch])));
  const shell = score(
    JSON.parse(
      run(
        ['-B', join(here, 'openshell_adapter.py'), scratch],
        0,
        process.env.IFCOPENSHELL_PYTHON || 'python3',
      ),
    ),
  );
  for (const rows of Object.values(result.cases)) rows.reverse();
  score(result);
  const controls = {
    'missing case': (c) => delete c.base,
    'extra case': (c) => {
      c.extra = [];
    },
    'missing element': (c) => c.base.pop(),
    'duplicate identity': (c) => {
      c.base[1] = c.base[0];
    },
    'wrong type': (c) => {
      c.base[0].type = 'IfcSlab';
    },
    'lost punctuation': (c) => {
      c.base.find((r) => r.Mark === 'A;1').Name = 'OBrien';
    },
    'wrong storey': (c) => {
      c.renumbered[0].storey = null;
    },
    'number as string': (c) => {
      c.base.find((r) => r.Factor === 0).Factor = '0';
    },
    'lost leading zeros': (c) => {
      c.base.find((r) => r.Mark === '007').Mark = '7';
    },
    'stale model': (c) => {
      c.reassigned = c.base;
    },
  };
  for (const mutate of Object.values(controls)) {
    const changed = structuredClone(result);
    mutate(changed.cases);
    score(changed, 1);
  }
  console.log(
    JSON.stringify({
      status: 'passed',
      metrics: {
        adapters: { ifcLite: report.matched, webIfc: web.matched, ifcOpenShell: shell.matched },
        fixtures: names.length,
        matched: report.matched,
        total: report.total,
        negativeControls: Object.keys(controls),
      },
      limitations: [
        'Synthetic IFC4 semantic subset only. No geometry, export, timing comparison or schema certification.',
      ],
    }),
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
