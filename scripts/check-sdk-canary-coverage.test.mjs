/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Executable proof that `scripts/check-sdk-canary-coverage.mjs` cannot pass
 * vacuously, and that it actually fires on the shape of #3452: a path
 * filter that names the canary's direct packages but not their transitive
 * workspace dependencies.
 *
 * Built against a synthetic tree (`--root`) so these assertions do not move
 * when the real workspace graph does, and so a fixture can reintroduce the
 * exact hole #3452 found (a `devDependency`-only transitive package left
 * uncovered) without waiting for the real graph to grow one again.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, 'check-sdk-canary-coverage.mjs');

function run(root, targets = '@t/cli') {
  try {
    const out = execFileSync(process.execPath, [CHECK, '--root', root, '--targets', targets], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, out };
  } catch (err) {
    return { status: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

function withTree(fn) {
  const root = mkdtempSync(join(tmpdir(), 'sdk-canary-coverage-'));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writePkg(root, name, deps = {}, devDeps = {}) {
  const dir = join(root, 'packages', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: `@t/${name}`, dependencies: deps, devDependencies: devDeps }),
  );
}

/** A test.yml with a `changes` filter block and the `sdk-canary` lane; `paths: null` leaves the lane unfiltered. */
const WORKFLOW = (paths, filter = 'sdk_canary', trigger = '') => `name: Test

on:
  pull_request:
    branches: [main]
${trigger}

jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@v4
        id: filter
        with:
          filters: |
            other:
              - 'docs/**'
${paths === null ? '' : `            sdk_canary:\n${paths.map((p) => `              - '${p}'`).join('\n')}\n`}
  sdk-canary:
    needs: [changes]
    if: github.event_name == 'pull_request'${paths === null ? '' : ` && needs.changes.outputs.${filter} == 'true'`}
    runs-on: ubuntu-latest
    steps:
      - name: Run canary bundles
        run: node scripts/ci-run-sdk-canaries.mjs
`;

function writeWorkflow(root, text) {
  const dir = join(root, '.github/workflows');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'test.yml'), text);
}

test('a package reachable only through a devDependency, and left out of the filter, fails by name', () => {
  withTree((root) => {
    // cli -> mid (dependency) -> leaf (devDependency of mid, the shape
    // `timing-ladder`/`world-frame-fixtures` actually take in the real repo).
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid', {}, { '@t/leaf': 'workspace:^' });
    writePkg(root, 'leaf');
    writeWorkflow(root, WORKFLOW(['packages/cli/**', 'packages/mid/**']));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /@t\/leaf/);
    assert.match(out, /packages\/leaf/);
  });
});

test('widening the filter to cover the full closure turns it green', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid', {}, { '@t/leaf': 'workspace:^' });
    writePkg(root, 'leaf');
    writeWorkflow(root, WORKFLOW(['packages/cli/**', 'packages/mid/**', 'packages/leaf/**']));
    const { status, out } = run(root);
    assert.equal(status, 0);
    assert.match(out, /cover all 3 package/);
  });
});

test('every canary package is walked', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/shared': 'workspace:^' });
    writePkg(root, 'extensions', { '@t/other': 'workspace:^' });
    writePkg(root, 'shared');
    writePkg(root, 'other');
    writeWorkflow(
      root,
      WORKFLOW(['packages/cli/**', 'packages/extensions/**']),
    );
    const { status, out } = run(root, '@t/cli,@t/extensions');
    assert.equal(status, 1);
    assert.match(out, /@t\/shared/);
    assert.match(out, /@t\/other/);
  });
});

test('a lane with no path filter passes trivially -- everything reaches the job', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid');
    writeWorkflow(root, WORKFLOW(null));
    const { status, out } = run(root);
    assert.equal(status, 0);
    assert.match(out, /not path-filtered/);
  });
});

test('a closure member with no matching workspace package fails closed, not silently short', () => {
  withTree((root) => {
    // cli depends on a package that does not exist under packages/*.
    writePkg(root, 'cli', { '@t/ghost': 'workspace:^' });
    writeWorkflow(root, WORKFLOW(['packages/cli/**']));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /@t\/ghost/);
    assert.match(out, /not a package name found/);
  });
});

test('a missing workflow file fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /cannot read/);
  });
});

test('a lane gated on a filter the changes job does not define fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/cli/**'], 'sdk_canary_typo'));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /sdk_canary_typo/);
  });
});

test('a workflow without the sdk-canary lane fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/cli/**']).replace('  sdk-canary:', '  renamed-lane:'));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /no `sdk-canary` job/);
  });
});

test('an empty package list fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/cli/**']));
    const { status, out } = run(root, '');
    assert.equal(status, 1);
    assert.match(out, /no canary packages/);
  });
});

test('a lane gated on more than one filter fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/cli/**']).replace("needs.changes.outputs.sdk_canary == 'true'", "needs.changes.outputs.sdk_canary == 'true' && needs.changes.outputs.other == 'true'"));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /must be a flat && chain/);
  });
});

test('a flag with no value fails instead of falling back', () => {
  const out = (() => {
    try {
      execFileSync(process.execPath, [CHECK, '--targets'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return null;
    } catch (err) {
      return `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
  })();
  assert.match(out ?? '', /--targets <value>' argument missing/);
});

test('a pull_request paths trigger that misses a closure package fails closed (Test never starts)', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths:\n      - 'packages/cli/**'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /keep Test from starting for @t\/mid \(packages\/mid\/\*\*\)/);
  });
});

test('a pull_request paths-ignore that matches a closure package fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths-ignore:\n      - 'packages/mid/**'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /@t\/mid/);
    assert.doesNotMatch(out, /@t\/cli/);
  });
});

test('a pull_request trigger that covers the closure, or ignores only elsewhere, passes', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths:\n      - 'packages/**'"));
    assert.equal(run(root).status, 0);
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths-ignore:\n      - 'docs/**'"));
    assert.equal(run(root).status, 0);
  });
});

test('a workflow with no pull_request trigger fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**']).replace('  pull_request:\n    branches: [main]', '  push:\n    branches: [main]'));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /no pull_request trigger/);
  });
});

test('a paths-ignore inside a closure package (src only) fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths-ignore:\n      - 'packages/cli/src/**'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /keep Test from starting for @t\/cli/);
  });
});

test('#13321 unsupported workflow patterns name the field and give a remedy', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    for (const field of ['paths-ignore', 'paths']) {
      for (const group of ['[i]', '[i-j]', '[ij]']) {
        const pattern = `packages/cl${group}+/**`;
        writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', `    ${field}:\n      - '${pattern}'`));
        const { status, out } = run(root);
        assert.equal(status, 1, out);
        assert.ok(out.includes(`check-sdk-canary-coverage: .github/workflows/test.yml on.pull_request.${field}`), out);
        assert.ok(out.includes(pattern), out);
        assert.ok(out.includes(`Unsupported character class ${group}`), out);
        if (group === '[i]') assert.ok(out.includes('Use "packages/cli+/**"'), out);
        else assert.doesNotMatch(out, /Use "/);
        assert.doesNotMatch(out, /simple wildcards|at compileGlob/);
      }
    }
  });
});

test('#13321 quantified ignores distinguish matching package paths from siblings', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    for (const [pattern, expected] of [['clxi?', 0], ['clx?i', 1], ['cl+i', 1], ['clii+', 0]]) {
      writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', `    paths-ignore:\n      - 'packages/${pattern}/**'`));
      const { status, out } = run(root);
      assert.equal(status, expected, `${pattern}: ${out}`);
    }
  });
});

test('a paths-ignore on a sibling directory with a shared name prefix passes', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths-ignore:\n      - 'packages/client/**'"));
    const { status, out } = run(root);
    assert.equal(status, 0, out);
  });
});

test('a negated pull_request paths entry fails closed instead of reading as coverage', () => {
  withTree((root) => {
    writePkg(root, 'cli', { '@t/mid': 'workspace:^' });
    writePkg(root, 'mid');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths:\n      - 'packages/**'\n      - '!packages/mid/**'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /negated entry \(!packages\/mid\/\*\*\)/);
  });
});

test('#13321 validate every lane glob before pruning file-specific patterns', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const excluded = '!packages/cli/package.json';
    for (const paths of [[excluded, 'packages/cli/**'], ['packages/cli/**', excluded]]) {
      for (const mode of ['every', 'some']) {
        writeWorkflow(root, quantifiedWorkflow(paths, mode));
        const { status, out } = run(root);
        assert.equal(status, 1, out);
        assert.match(out, /sdk_canary.*!packages\/cli\/package.json/);
        assert.doesNotMatch(out, /at compileGlob/);
      }
    }
  });
});

function quantifiedWorkflow(paths, mode) {
  return WORKFLOW(paths)
    .replace('    steps:', `    outputs:\n      sdk_canary: \${{ steps.filter.outputs.sdk_canary }}\n    steps:`)
    .replace('          filters:', `          predicate-quantifier: ${mode}\n          filters:`);
}

test('#13321 an earlier filter block cannot hide the exported every predicate', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const first = `      - uses: dorny/paths-filter@v4
        id: other
        with:
          predicate-quantifier: some
          filters: |
            sdk_canary:
              - 'packages/cli/**'`;
    for (const narrow of ['!packages/cli/package.json', 'docs/**']) {
      const workflow = quantifiedWorkflow([narrow, 'packages/cli/**'], 'every');
      writeWorkflow(root, workflow.replace('    steps:', `    steps:\n${first}`));
      const { status, out } = run(root);
      assert.equal(status, 1, out);
      assert.match(out, /changes.*multiple filters.*single/i);
    }
  });
});

test('#13321 an inline paths-filter input cannot borrow an earlier broad block', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const broad = quantifiedWorkflow(['**'], 'some');
    const inline = `      - uses: dorny/paths-filter@v4
        id: filter
        with: {filters: "sdk_canary: ['docs/**']", predicate-quantifier: every}`;
    const masked = broad.replace('id: filter', 'id: other').replace('  sdk-canary:', `${inline}\n  sdk-canary:`);
    for (const [workflow, status] of [
      [broad, 0], [quantifiedWorkflow(['docs/**'], 'every'), 1], [masked, 1],
      [broad.replace('dorny/paths-filter@v4', 'other/action@v1'), 1],
    ]) {
      writeWorkflow(root, workflow);
      const result = run(root);
      assert.equal(result.status, status, result.out);
      if (workflow === masked) assert.match(result.out, /changes.*paths-filter.*single/i);
    }
  });
});

test('#13321 a lane or job output named filters is not another step input', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const workflow = quantifiedWorkflow(['packages/cli/**'], 'every');
    for (const control of [
      workflow.replace('            other:', '            filters:'),
      workflow.replace('    outputs:', "    outputs:\n      filters: 'docs'"),
    ]) {
      writeWorkflow(root, control);
      const { status, out } = run(root);
      assert.equal(status, 0, out);
    }
  });
});

test('#13321 only the predicate beside the active filters applies, in either key order', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const workflow = WORKFLOW(['docs/**', 'packages/cli/**']);
    const extraStep = '      - uses: other/action@v1\n        with:\n          predicate-quantifier: every\n';
    const beforeJob = (suffix) => workflow.replace('  sdk-canary:', suffix + '  sdk-canary:');
    writeWorkflow(root, beforeJob(extraStep));
    const control = run(root);
    assert.equal(control.status, 0, control.out);
    writeWorkflow(root, beforeJob('          "predicate-quantifier": every # all patterns\n' + extraStep));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /predicate-quantifier: every/);
  });
});

test('#13321 every requires each pattern to cover the subtree independently', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const mixed = ['docs/**', 'packages/cli/**'];
    const union = ['packages/cli/*', 'packages/cli/*/**'];
    for (const [paths, mode, expected] of [
      [mixed, 'every', 1], [mixed, 'some', 0], [union, "'every'", 1], [union, 'some', 0],
      [['packages/cli/**'], 'every', 0], [['packages/**', 'packages/cli/**'], 'every', 0],
      [mixed, `\${{ inputs.mode }}`, 1],
    ]) {
      writeWorkflow(root, quantifiedWorkflow(paths, mode));
      const { status, out } = run(root);
      assert.equal(status, expected, `${mode} ${paths}: ${out}`);
      if (expected) assert.match(out, /predicate-quantifier/);
    }
  });
});

test('a filter that matches the package directory but no file in it fails (packages/*)', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/*']));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /@t\/cli \(packages\/cli\/\*\*\) can break the canary/);
  });
});

test('a lane gated only on a negated filter fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", "needs.changes.outputs.sdk_canary != 'true'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /must be a flat && chain/);
  });
});

test('a filter named in a form the gate does not read fails closed, not "every path"', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", "needs.changes.outputs.sdk_canary"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /must be a flat && chain/);
    assert.doesNotMatch(out, /not path-filtered/);
  });
});

test('a pull_request paths trigger that names package directories but no files fails', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths:\n      - 'packages/*'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /keep Test from starting for @t\/cli/);
  });
});

test('a filter naming only some files in a package fails (any file can break the canary)', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/*/package.json', 'packages/*/src/index.ts']));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /@t\/cli \(packages\/cli\/\*\*\) can break the canary/);
  });
});

test('a fixed-depth * chain that matches a deep path but not package.json fails', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/*/*/*/**']));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /@t\/cli \(packages\/cli\/\*\*\) can break the canary/);
  });
});

test('#13321 fixed-depth globs cannot cover a package at the lane or PR trigger', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const paths = [1, 2, 3, 4].map((depth) => 'packages/cli' + '/*'.repeat(depth));
    writeWorkflow(root, WORKFLOW(paths));
    const lane = run(root);
    assert.equal(lane.status, 1, lane.out);
    assert.match(lane.out, /@t\/cli .* can break the canary/);

    const trigger = '    paths:\n' + paths.map((path) => `      - '${path}'`).join('\n');
    writeWorkflow(root, WORKFLOW(['packages/**'], 'sdk_canary', trigger));
    const pr = run(root);
    assert.equal(pr.status, 1, pr.out);
    assert.match(pr.out, /keep Test from starting/);
  });
});

test('#13321 a package wildcard followed by a recursive glob covers every descendant', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/*/**']));
    const { status, out } = run(root);
    assert.equal(status, 0, out);
  });
});

for (const scope of ['lane', 'pull_request']) {
  test(`#13321 ${scope} coverage combines complete depths with a recursive tail`, () => {
    withTree((root) => {
      writePkg(root, 'cli');
      for (const [paths, expected] of [
        [['packages/cli**'], scope === 'pull_request' ? 0 : 1],
        [['packages/client**'], 1],
        [['packages/cli*'], 1],
        [['packages/cl?/**'], scope === 'lane' ? 0 : 1],
        [['packages/cl?i/**'], scope === 'lane' ? 1 : 0],
        ...(scope === 'pull_request' ? [
          [['packages/cl+i/**'], 0],
          [['packages/clii?/**'], 0],
          [['packages/clii+/**'], 1],
          [['packages/cx+i/**'], 1],
        ] : [
          [['packages/cli/?*', 'packages/cli/*/**'], 0],
          [['packages/cli/*?', 'packages/cli/?*/**'], 0],
          [['packages/cli/??*', 'packages/cli/*/**'], 1],
          [['packages/cli/?', 'packages/cli/*/**'], 1],
        ]),
        [['packages/cli/*', 'packages/cli/*/**'], 0],
        [['packages/**/*'], 0],
        [['packages/cli/**/*'], 0],
        [['packages/cli/**/*.ts'], 1],
        [['packages/cli/*/*/**', 'packages/cli/*', 'packages/cli/*/*'], 0],
        [['packages/cli/*', 'packages/cli/src/**'], 1],
        [['packages/cli/*', 'packages/cli/*/*/**'], 1],
        [['packages/cli/*/**'], 1],
      ]) {
        const trigger = '    paths:\n' + paths.map((path) => `      - '${path}'`).join('\n');
        writeWorkflow(root, scope === 'lane' ? WORKFLOW(paths) : WORKFLOW(['packages/**'], 'sdk_canary', trigger));
        const { status, out } = run(root);
        assert.equal(status, expected, `${paths}: ${out}`);
        if (expected) assert.match(out, /@t\/cli/);
      }
    });
  });
}

test('a positive filter ANDed with a negated filter term fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", "needs.changes.outputs.sdk_canary == 'true' && needs.changes.outputs.other != 'true'"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /must be a flat && chain/);
  });
});

test('a negation wrapped around the filter term fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", "!(needs.changes.outputs.sdk_canary == 'true')"));
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /must be a flat && chain/);
  });
});

test('a filter term placed under || or compared to false through parens fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    for (const form of ["needs.changes.outputs.sdk_canary == 'true' || github.event_name == 'push'", "(needs.changes.outputs.sdk_canary == 'true') == false"]) {
      writeWorkflow(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", form));
      const { status, out } = run(root);
      assert.equal(status, 1, `${form}: ${out}`);
      assert.match(out, /must be a flat && chain/);
    }
  });
});
