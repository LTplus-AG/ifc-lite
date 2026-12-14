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
const LIVE = `sdk_canary: '\${{ steps.filter.outputs.sdk_canary }}'`;
const WORKFLOW = (paths, filter = 'sdk_canary', trigger = '') => `name: Test

on:
  pull_request:
    branches: [main]
${trigger}

jobs:
  changes:
    outputs: {${LIVE}, other: '\${{ steps.filter.outputs.other }}', noop: 'false', replay: 'false', replay_run: '', replay_queue: 'false', batch: 'false', queue_push: 'false'}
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
      workflow.replace('outputs: {', "outputs: {filters: 'docs', "),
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
    writeWorkflow(root, WORKFLOW(['packages/**']).replace(LIVE, "sdk_canary: 'false'").replace("needs.changes.outputs.sdk_canary == 'true'", "needs.changes.outputs.sdk_canary != 'true'"));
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

test('#13321 unknown outputs fail before an unfiltered verdict, including bare and negative gates', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    for (const gate of [
      'needs.changes.outputs.sdk_canary-typo',
      "needs.changes.outputs.sdk_canary-typo != 'true'",
      "needs.changes.outputs.sdk_canary-typo == 'false'",
      "needs.changes.OUTPUTS.sdk_canary-typo == 'true'",
    ]) {
      const { out } = check(root, WORKFLOW(['packages/**']).replace("needs.changes.outputs.sdk_canary == 'true'", gate), 1);
      assert.match(out, /sdk_canary-typo.*does not define/);
    }
  });
});

test('#13321 event and replay controls alone do not restrict paths', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const controls = ['noop', 'replay', 'replay_run', 'replay_queue', 'batch', 'queue_push']
      .map(name => `needs.changes.outputs.${name} != 'true'`).join(' && ');
    const { out } = check(root, WORKFLOW(['docs/**']).replace("needs.changes.outputs.sdk_canary == 'true'", controls), 0);
    assert.match(out, /not path-filtered/);
  });
});

test('#13321 hyphenated output names must refer to a defined filter', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const typo = check(root, WORKFLOW(['packages/**'], 'sdk_canary-typo'), 1);
    assert.match(typo.out, /sdk_canary-typo.*does not define/);

    const valid = check(root, WORKFLOW(['packages/**']).replaceAll('sdk_canary', 'sdk-canary-paths'), 0);
    assert.match(valid.out, /filters .*sdk-canary-paths.* cover all/);
  });
});

test('#13321 literal bracket access to another dependency does not filter paths', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const withBuild = paths => WORKFLOW(paths)
      .replace('  sdk-canary:', '  build:\n    runs-on: ubuntu-latest\n  sdk-canary:')
      .replace('[changes]', '[changes, build]');
    const result = "needs['build'].result == 'success'";
    const valid = withBuild(['docs/**']).replace("needs.changes.outputs.sdk_canary == 'true'", result);
    for (const invalid of [valid.replace('[changes, build]', '[changes]'), valid.replace('  build:', '  unrelated:')]) {
      const missing = check(root, invalid, 1);
      assert.match(missing.out, /build/);
    }
    const { out } = check(root, valid, 0);
    assert.match(out, /not path-filtered/);
    const gated = check(root, withBuild(['packages/**']).replace("github.event_name == 'pull_request'", result), 0);
    assert.match(gated.out, /cover all/);
  });
});

test('#13321 bracket access to changes outputs fails closed', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    for (const access of [
      "needs.changes.outputs['sdk_canary']",
      "needs.changes.outputs [ 'sdk_canary' ]",
      "needs.changes['outputs'].sdk_canary",
      "needs['changes'].outputs.sdk_canary",
      "needs . changes . outputs['sdk_canary']",
    ]) {
      const { out } = check(root, WORKFLOW(['docs/**']).replace('needs.changes.outputs.sdk_canary', access), 1);
      assert.match(out, /dotted/);
    }
  });
});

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

test('#13321 a defined filter takes precedence over batch metadata', () => {
  withTree(root => {
    writePkg(root, 'cli');
    writeWorkflow(root, WORKFLOW(['docs/**']).replace("batch: 'false', ", '').replaceAll('sdk_canary', 'batch'));
    const result = run(root);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /@t\/cli .* can break/);
  });
});

function check(root, workflow, expected) {
  writeWorkflow(root, workflow);
  const result = run(root);
  assert.equal(result.status, expected, result.out);
  return result;
}

const build = guard => WORKFLOW(['packages/**']).replace('  sdk-canary:', `  build:\n    needs: changes\n    if: ${guard}\n    runs-on: ubuntu-latest\n  sdk-canary:`)
  .replace('needs: [changes]', 'needs: [changes, build]');

test('#13321 every declared prerequisite must cover the canary closure', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const workflow = (condition, result = '', needs = '[changes, build]', source = base) =>
      source.replace('  sdk-canary:', `  build:
    needs: changes
    if: ${condition}
    runs-on: ubuntu-latest
  sdk-canary:`).replace('needs: [changes]', 'needs: ' + needs)
        .replace('if: github.event_name', 'if: ' + result + 'github.event_name');
    const noop = workflow("needs.changes.outputs.noop != 'true'").replace("noop: 'false'", `noop: "\${{ steps.noop.outputs.noop || 'false' }}"`);
    check(root, noop.replace('      - uses:', '      - id: noop\n        run: echo "noop=true" >> "$GITHUB_OUTPUT"\n      - uses:'), 1);
    const docs = "needs.changes.outputs.other == 'true'";
    const broad = "needs.changes.outputs.sdk_canary == 'true'";
    // An OR across filters does not turn an intersection within a filter into a union.
    const mixed = quantifiedWorkflow(['packages/**'], 'every')
      .replace("              - 'docs/**'", "              - 'docs/**'\n              - 'packages/cli/**'");
    const prerequisite = condition => workflow(condition, '', '[changes, build]', mixed);
    const restrictive = prerequisite(docs);
    assert.match(check(root, restrictive, 1).out, /prerequisite build can skip changes/);
    check(root, restrictive.replace('predicate-quantifier: every', 'predicate-quantifier: some'), 0);
    check(root, prerequisite(`(${docs} || ${broad})`), 0);
    assert.match(check(root, restrictive.replace('docs/**', '!packages/cli/package.json'), 1).out, /filter other cannot check/);
    const batch = `\${{ steps.lane.outputs.batch || (((startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/')) || (github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/'))) && 'true' || 'false') }}`;
    const lane = command => workflow("needs.changes.outputs.batch != 'true'").replace("batch: 'false'", 'batch: "' + batch + '"')
      .replace('      - uses:', `      - id: lane\n        run: ${command}\n      - uses:`);
    for (const [input, expected] of [
      [lane('echo "batch=true" >> "$GITHUB_OUTPUT"'), 1], [lane('node scripts/ci-pr-lane.mjs --decide'), 0],
      [workflow(docs).replace(/other: '[^']+'/, "other: 'true'"), 0],
    ]) {
      check(root, input, expected);
    }
    for (const prefix of ['', "needs.build.result == 'success' && ", "needs['build'].result == 'success' && "]) {
      const blocked = check(root, workflow(docs, prefix), 1);
      assert.match(blocked.out, /build.*@t\/cli/);
    }
    const bracket = check(root, workflow("needs.changes.outputs['other'] == 'true'"), 1);
    assert.match(bracket.out, /build.*dotted access/);
    writeWorkflow(root, workflow(docs).replace(
      '  sdk-canary:', '  bridge:\n    needs: build\n    runs-on: ubuntu-latest\n  sdk-canary:',
    ).replace('[changes, build]', '[changes, bridge]'));
    const transitive = run(root);
    assert.equal(transitive.status, 1, transitive.out);
    assert.match(transitive.out, /build.*@t\/cli/);
    check(root, workflow(`(${docs} || ${broad}) && needs.changes.outputs.replay != 'true'`), 0);
    // A scalar needs: build gives the canary no direct access to changes.
    // Remove only its own comparison before adding the build job.
    const scalar = condition => workflow(condition, '', 'build', base.replace(` && ${broad}`, ''));
    check(root, scalar(broad), 0);
    const narrow = check(root, scalar(`${docs} && ${broad}`), 1);
    assert.match(narrow.out, /prerequisite build can skip changes to @t\/cli/);
    assert.match(narrow.out, /widen.*build.*filter.*relax.*if/i);
    const unsupported = check(root, scalar("needs.changes.outputs.other != 'true'"), 1);
    assert.match(unsupported.out, /prerequisite build.*needs\.changes\.outputs\.<filter> == 'true'.*&&.*\|\|/);
  });
});

test('#13321 absent metadata, disabled prerequisites and indirect output reads fail closed', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const workflow = (condition, needs = '[changes, build]') => base.replace('  sdk-canary:', `  build:
    needs: changes
    if: ${condition}
    runs-on: ubuntu-latest
  sdk-canary:`).replace('needs: [changes]', 'needs: ' + needs);
    for (const [text, reason] of [
      [base.replace("needs.changes.outputs.sdk_canary == 'true'", 'needs.changes.outputs.lane'), /lane/],
      [workflow(`\${{ false }}`), /build/],
      [workflow('false'), /build/],
      [workflow(`\${{ false && true }}`), /build/],
      [workflow("github.event_name != 'PULL_REQUEST' && needs.changes.outputs.sdk_canary == 'true'"), /build/],
      [workflow("false && needs.changes.outputs.sdk_canary == 'true'"), /build/],
      [workflow('true', '[build]'), /direct.*changes/],
    ]) {
      const result = check(root, text, 1);
      assert.match(result.out, reason);
    }
    for (const cond of ['true', "github.event_name == 'PULL_REQUEST'", `\${{ true }}`]) {
      check(root, workflow(cond), 0);
    }
  });
});

test('#13321 a filter definition does not export a changes job output', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const valid = WORKFLOW(['packages/**']);
    const missing = check(root, valid.replace(LIVE + ", ", ''), 1);
    assert.match(missing.out, /sdk_canary/);
    check(root, valid, 0);
  });
});

test('#13321 SDK coverage rejects impossible literal guards and accepts spaced mixed-case contexts', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const valid = WORKFLOW(['packages/**']).replace('outputs: {', 'outputs: {lane: full, ');
    const lane = value => valid.replace("needs.changes.outputs.sdk_canary == 'true'", `needs.changes.outputs.lane == '${value}'`);
    for (const [workflow, expected] of [
      [lane('push'), 1], [lane('FULL'), 0],
      [valid.replace(LIVE, "sdk_canary: 'false'"), 1],
      [valid.replace('needs.changes.outputs.', 'Needs.Changes.Outputs .'), 0],
    ]) {
      const result = check(root, workflow, expected);
      if (expected) assert.match(result.out, /constant output/);
    }
  });
});

for (const key of ['batch', 'sdk_canary']) {
  test(`#13321 rejects ${key} wired to a different path filter`, () => {
    withTree(root => {
      writePkg(root, 'cli');
      const control = build("needs.changes.outputs.batch != 'true'");
      writeWorkflow(root, control);
      assert.equal(run(root).status, 0);
      const source = key === 'batch' ? 'sdk_canary' : 'other';
      const result = check(root, control.replace(key === 'batch' ? "batch: 'false'" : LIVE, key + ": '${{ steps.filter.outputs." + source + " }}'"), 1);
      assert.match(result.out, /wired to/);
    });
  });
}

test('#13321 bracketed step outputs cannot hide a mismatched filter', () => {
  withTree(root => {
    writePkg(root, 'cli');
    for (const source of ["steps.filter.outputs['other']", "steps['filter'].outputs.other"]) {
      const result = check(root, WORKFLOW(['packages/**']).replace(LIVE, 'sdk_canary: "${{ ' + source + ' }}"'), 1);
      assert.match(result.out, /dotted access/);
    }
  });
});

for (const [label, value, guard, expected] of [
  ['compound PR batch', `"\${{ github.event_name == 'pull_request' && true }}"`, "batch != 'true'", 1],
  ['compound push batch', `"\${{ github.event_name == 'push' && true }}"`, "batch != 'true'", 0],
  ['PR-valued batch', `"\${{ github.event_name == 'pull_request' }}"`, "batch != 'true'", 1],
  ['viable event alternative', "'false'", "batch == 'true' || github.event_name == 'pull_request'", 0],
  ['impossible event alternative', "'false'", "batch == 'true' || github.event_name == 'push'", 1],
  ['push-valued batch', `"\${{ github.event_name == 'push' }}"`, "batch != 'true'", 0],
]) {
  test('#13321 checks prerequisite with ' + label, () => {
    withTree(root => {
      writePkg(root, 'cli');
      const workflow = build('needs.changes.outputs.' + guard).replace("batch: 'false'", 'batch: ' + value);
      const result = check(root, workflow, expected);
      if (expected) assert.match(result.out, /constant output|cannot prove/i);
    });
  });
}

test('#13321 quoted operators cannot enable a prerequisite', () => {
  withTree(root => {
    writePkg(root, 'cli');
    for (const [guard, status] of [
      ["github.event_name == 'push || true || schedule'", 1],
      ["github.event_name == 'push'' || true || schedule'", 1],
      ["github.event_name != 'push && schedule'", 0],
      ["github.event_name == 'push' || true", 0],
      ["github.event_name == 'pull_request' && false", 1],
      ["github.event_name == 'push || schedule' || github.event_name == 'pull_request'", 0],
    ]) {
      check(root, build(guard), status);
    }
  });
});

test('#13321 checks the canary event and rejects transformed filter exports', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    for (const [workflow, expected] of [
      [base.replace("'pull_request'", "'push'"), 1],
      [WORKFLOW(null).replace("'pull_request'", "'push'"), 1],
      [base.replace(LIVE, `sdk_canary: "\${{ steps.filter.outputs.sdk_canary != 'true' }}"`), 1],
      [base.replace(LIVE, `sdk_canary: "\${{ steps.filter.outputs.sdk_canary }}"`), 0],
    ]) {
      check(root, workflow, expected);
    }
  });
});

for (const name of ['sdk_canary', 'batch']) {
  test(`#13321 cannot credit unknown producer of ${name}`, () => {
    withTree(root => {
      writePkg(root, 'cli');
      const base = build("needs.changes.outputs.batch != 'true'");
      const workflow = base.replace(name === 'batch' ? "batch: 'false'" : LIVE, name + `: '\${{ steps.other.outputs.flag }}'`)
        .replace('      - uses:', `      - id: other
        run: echo "flag=${name === 'batch'}" >> "$GITHUB_OUTPUT"
      - uses:`);
      const result = check(root, workflow, 1);
      assert.match(result.out, /producer|wired to|cannot prove/i);
    });
  });
}

test('#13321 the all step must only write true and literal whitespace matters', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const all = value => base.replace(LIVE, `sdk_canary: '\${{ steps.all.outputs.sdk_canary || steps.filter.outputs.sdk_canary }}'`)
      .replace('      - uses:', `      - if: github.event_name == 'merge_group'
        id: all
        run: for k in sdk_canary; do echo "$k=${value}" >> "$GITHUB_OUTPUT"; done
      - uses:`);
    for (const [workflow, expected] of [
      [all('false'), 1], [all('true'), 0],
      [base.replace(LIVE, "sdk_canary: ' true '"), 1],
    ]) {
      check(root, workflow, expected);
    }
  });
});

test('#13321 rejects disabled filter producers and respects grouped OR prerequisites', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const positive = "needs.changes.result == 'success' || github.event_name == 'pull_request'";
    for (const [workflow, status] of [
      [base.replace('        id: filter', '        id: filter\n        if: false'), 1],
      [build(positive), 0], [build('((' + positive + '))'), 0],
      [build("(needs.changes.result == 'failure' || github.event_name == 'push')"), 1],
      [build('(' + positive + ') && false'), 1],
    ]) {
      check(root, workflow, status);
    }
  });
});

test('#13321 a constant true canary runs even when the unused filter is narrow', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const narrow = WORKFLOW(['docs/**']);
    check(root, narrow.replace(/sdk_canary: [^,]+,/, "sdk_canary: 'true',"), 0);
    writeWorkflow(root, narrow);
    assert.equal(run(root).status, 1);
  });
});

test('#13321 every combines prerequisite OR alternatives without flattening multi-pattern filters', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const filters = [
      '            sdk_canary:', "              - 'packages/**'",
      '            direct:', "              - 'packages/cli/*'",
      '            nested:', "              - 'packages/cli/*/**'",
      '            both:', "              - 'packages/cli/*'", "              - 'packages/cli/*/**'",
      '            direct_inter:', "              - 'packages/cli/**'", "              - 'packages/cli/*'",
    ].join('\n');
    const outputs = [
      LIVE, `direct: '\${{ steps.filter.outputs.direct }}'`,
      `nested: '\${{ steps.filter.outputs.nested }}'`, `both: '\${{ steps.filter.outputs.both }}'`,
      `direct_inter: '\${{ steps.filter.outputs.direct_inter }}'`,
    ].join(', ');
    const mk = (guard) => base
      .replace('          filters:', '          predicate-quantifier: every\n          filters:')
      .replace(/            other:[\s\S]*?              - 'packages\/\*\*'\n/, filters + '\n')
      .replace(LIVE + `, other: '\${{ steps.filter.outputs.other }}'`, outputs)
      .replace('  sdk-canary:', `  build:\n    needs: changes\n    if: ${guard}\n    runs-on: ubuntu-latest\n  sdk-canary:`)
      .replace('needs: [changes]', 'needs: [changes, build]');

    check(root, mk("(needs.changes.outputs.direct == 'true' || needs.changes.outputs.nested == 'true')"), 0);
    check(root, mk("(needs.changes.outputs.direct_inter == 'true' || needs.changes.outputs.nested == 'true')"), 0);
    assert.match(check(root, mk("needs.changes.outputs.both == 'true'"), 1).out, /prerequisite build can skip/);
  });
});

test('#13321 missing prerequisite error names the dependent job and remedy', () => {
  withTree(root => {
    writePkg(root, 'cli');
    const missingDirect = WORKFLOW(['packages/**']).replace('needs: [changes]', 'needs: [changes, ghost]');
    const directRes = check(root, missingDirect, 1);
    assert.match(directRes.out, /sdk-canary's needs references missing job ghost\. Correct sdk-canary's needs entry or restore job ghost/);

    const missingTransitive = build('true').replace('    needs: changes', '    needs: [changes, ghost]');
    const transRes = check(root, missingTransitive, 1);
    assert.match(transRes.out, /build's needs references missing job ghost\. Correct build's needs entry or restore job ghost/);
  });
});

test('#13321 attached globstar in lane filter cannot cross / while workflow trigger keeps .*', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    check(root, WORKFLOW(['pack**cli/**']), 1);
    check(root, WORKFLOW(['pack*/cli/**']), 0);
    check(root, WORKFLOW(['packages/**'], 'sdk_canary', "    paths:\n      - 'pack**cli/**'"), 0);
  });
});

test('#13321 sdk-canary accepts expression-wrapped flat && guards and rejects wrapped invalid ones', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const base = WORKFLOW(['packages/**']);
    const swap = (expr) => base.replace(
      "    if: github.event_name == 'pull_request' && needs.changes.outputs.sdk_canary == 'true'",
      `    if: \${{ ${expr} }}`,
    );
    check(root, swap("github.event_name == 'pull_request' && needs.changes.outputs.sdk_canary == 'true'"), 0);
    check(root, swap("github.event_name == 'push' && needs.changes.outputs.sdk_canary == 'true'"), 1);
    check(root, swap("needs.changes.outputs.sdk_canary == 'true' || true"), 1);
  });
});

test('#13321 non-main pull_request branches filters fail closed as unreachable on main PRs', () => {
  withTree((root) => {
    writePkg(root, 'cli');
    const releaseOnly = WORKFLOW(['packages/**']).replace('branches: [main]', 'branches: [release]');
    const ignoreMain = WORKFLOW(['packages/**']).replace('branches: [main]', 'branches-ignore: [main]');
    for (const wf of [releaseOnly, ignoreMain]) {
      const res = check(root, wf, 1);
      assert.match(res.out, /no pull_request trigger/);
    }
  });
});
