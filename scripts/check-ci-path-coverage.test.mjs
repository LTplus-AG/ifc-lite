/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Executable proof that `scripts/check-ci-path-coverage.mjs` cannot pass
 * vacuously.
 *
 * "No gate input is outside its trigger" is equally true of a repo with no
 * holes and of a check that found no gates, parsed no filters, or derived no
 * inputs. Every one of those must be a NAMED failure, and each is exercised
 * here against a synthetic tree so the assertions do not move when the real
 * workflows do.
 *
 * The firing half is checked by REINTRODUCING a hole -- the synthetic twin of
 * the four real ones (#3312) -- and asserting the report names the specific
 * file, not just that the exit code moved.
 */

import { ciJobSkipReason } from './lib/pre-handoff-ci-mirror.mjs';
import { readFilterGlobs } from './ci-base-stale.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  cpSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import {
  globToRegExp,
  workflowPathRegExp,
  matchesAny,
  parseFilterBlock,
  splitJobs,
  gatingFilters,
  deriveInputs,
  dropSubsumed,
  gitignoreToGlobs,
} from './lib/ci-path-coverage.mjs';
import { parseWorkflowPrPaths } from './lib/workflow-pr-paths.mjs';
import { jobCondition } from './lib/workflow-job-condition.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, 'check-ci-path-coverage.mjs');
const REPO = join(HERE, '..');

/** Run the check against `root`; returns `{ status, out }` with stdout+stderr merged. */
function run(root) {
  try {
    const out = execFileSync(process.execPath, [CHECK, '--root', root], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, out };
  } catch (err) {
    return { status: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

const WORKFLOW = (filters, steps) => `name: Test

on:
  pull_request:
    branches: [main]

jobs:
  changes:
    name: Detect changes
    outputs: {frontend: '\${{ steps.filter.outputs.frontend }}', rust: '\${{ steps.filter.outputs.rust }}'}
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@v4
        id: filter
        with:
          filters: |
${filters}

  gated:
    name: Gated
    needs: changes
    if: needs.changes.outputs.frontend == 'true'
    runs-on: ubuntu-latest
    steps:
${steps}
`;

const DEFAULT_FILTERS = [
  '            frontend:',
  "              - 'src/**'",
  "              - 'scripts/**'",
  // The check genuinely reads the workflow directory, so a fixture that does
  // not carry it is not a clean tree.
  "              - '.github/workflows/**'",
].join('\n');

const DEFAULT_STEPS = [
  '      - run: node scripts/gate.mjs',
  '      - run: node scripts/check-ci-path-coverage.mjs',
].join('\n');

/**
 * A minimal repo where the check is GREEN, so every later case can change one
 * thing and attribute the failure to it.
 */
function makeTree(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-path-coverage-'));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  mkdirSync(join(root, 'scripts/lib'), { recursive: true });
  mkdirSync(join(root, 'src/covered'), { recursive: true });

  writeFileSync(
    join(root, '.github/workflows/test.yml'),
    overrides.workflow ?? WORKFLOW(overrides.filters ?? DEFAULT_FILTERS, overrides.steps ?? DEFAULT_STEPS),
  );
  writeFileSync(join(root, 'src/covered/thing.ts'), 'export const x = 1;\n');
  if (overrides.gate !== null) {
    writeFileSync(join(root, 'scripts/gate.mjs'), overrides.gate ?? "const dir = 'src/covered';\n");
  }
  // The check reads its own source and its own lib out of the tree it is
  // pointed at, so the fixture must carry both for self-coverage to resolve.
  writeFileSync(join(root, 'scripts/check-ci-path-coverage.mjs'), readFileSync(CHECK, 'utf8'));
  for (const lib of ['changes-filters.mjs', 'ci-path-coverage.mjs', 'workflow-job-condition.mjs']) {
    writeFileSync(join(root, 'scripts/lib', lib), readFileSync(join(HERE, 'lib', lib), 'utf8'));
  }
  writeFileSync(
    join(root, 'scripts/ci-path-coverage-allowlist.txt'),
    overrides.allowlist ?? '# none\n',
  );
  return root;
}

function withTree(overrides, fn) {
  const root = makeTree(overrides);
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Baseline: the synthetic tree is clean, so every failure below is attributable.
// ---------------------------------------------------------------------------

test('a tree with no holes passes', () => {
  withTree({}, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 0, out);
    assert.match(out, /all inside their own trigger/);
  });
});

test('#13321 only the changes producer can supply paths to the audit, mirror and stale-base check', () => {
  const decoy = `  unrelated:
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@v4
        with:
          filters: |
            frontend:
              - '**'
            rust:
              - '**'`;
  const workflow = (path, every = false) => WORKFLOW(`            frontend:
              - '${path}'${every ? "\n              - 'docs/**'" : ''}
            rust:
              - 'rust/**'`, DEFAULT_STEPS)
    .replace('          filters: |', every ? '          predicate-quantifier: every\n          filters: |' : '          filters: |')
    .replace('  changes:', `${decoy}\n  changes:`)
    .replace('  gated:', '  perf-ratchet:') + `
  native-instructions:
    needs: changes
    if: needs.changes.outputs.rust == 'true'
    runs-on: ubuntu-latest
    steps:
      - run: echo native
`;
  for (const [path, expected] of [['docs/**', 1], ['**', 0]]) {
    const fixtureWorkflow = workflow(path);
    withTree({ workflow: fixtureWorkflow, gate: "const dir = 'packages/cli';" }, (root) => {
      mkdirSync(join(root, 'packages/cli'), { recursive: true });
      writeFileSync(join(root, 'packages/cli/package.json'), '{"name":"@t/cli"}');
      const result = run(root);
      assert.equal(result.status, expected, result.out);
      if (expected) assert.match(result.out, /packages\/cli/);
    });
    assert.equal(ciJobSkipReason(fixtureWorkflow, 'perf-ratchet', ['packages/cli/package.json']) === null, !expected);
    assert.deepEqual(readFilterGlobs(fixtureWorkflow), { perfGlobs: [path], rustGlobs: ['rust/**'], nativeGlobs: ['rust/**'] });
  }
  const intersection = workflow('**', true);
  assert.throws(() => readFilterGlobs(intersection), /predicate-quantifier: every/);
  const multiEvery = workflow('packages/**', true).replace("              - 'docs/**'", "              - '**/*.ts'");
  assert.throws(() => readFilterGlobs(multiEvery), /Cannot flatten predicate-quantifier: every/);
  assert.throws(() => ciJobSkipReason(multiEvery, 'perf-ratchet', ['packages/cli/package.json']), /Cannot flatten predicate-quantifier: every/);
  withTree({ workflow: multiEvery }, (root) => {
    const result = run(root);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /Cannot flatten predicate-quantifier: every/);
  });
  const inline = workflow('**').replace(/        id: filter[\s\S]*?\n  perf-ratchet:/,
    `        id: filter\n        with: {filters: "frontend: ['docs/**']"}\n  perf-ratchet:`);
  assert.throws(() => ciJobSkipReason(inline, 'perf-ratchet', ['src/a']), /paths-filter.*with/);
  assert.throws(() => readFilterGlobs(inline), /paths-filter.*with/);
  withTree({ workflow: inline }, (root) => {
    const result = run(root);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /paths-filter.*with/);
  });
});

// CI dedup preserves the original literal census; catch-all suites stay outside it.
const UNIQUE_TEST_STEP = String.raw`      - run: |
          node --test $(printf '%s\n' \
            scripts/retained.test.mjs \
            scripts/retained.test.mjs \
            scripts/*.test.mjs \
            scripts/lib/*.test.mjs \
            | sort -u)`;

test('once-only printf/sort invocation still audits literal test inputs without expanding globs', () => {
  for (const step of [
    UNIQUE_TEST_STEP,
    UNIQUE_TEST_STEP.replace('sort -u', 'LC_ALL=C sort -u'),
    // The scripts-tests runner, which runs `node --test` on its shard's part.
    UNIQUE_TEST_STEP.replace('node --test ', 'node scripts/ci-scripts-test-shards.mjs --shard="$SHARD" --of="$SHARD_TOTAL" --test-reporter=tap '),
  ]) {
    withTree({ steps: DEFAULT_STEPS + '\n' + step }, root => {
      mkdirSync(join(root, 'unfiltered'));
      writeFileSync(join(root, 'unfiltered/literal.json'), '{}');
      writeFileSync(join(root, 'unfiltered/glob.json'), '{}');
      writeFileSync(join(root, 'scripts/retained.test.mjs'), "const input = 'unfiltered/literal.json';\n");
      writeFileSync(join(root, 'scripts/future.test.mjs'), "const input = 'unfiltered/glob.json';\n");
      const missing = run(root);
      assert.equal(missing.status, 1, missing.out);
      assert.match(missing.out, /scripts\/retained\.test\.mjs/);
      assert.match(missing.out, /unfiltered\/literal\.json/);
      assert.doesNotMatch(missing.out, /unfiltered\/glob\.json|scripts\/future\.test\.mjs/);
      writeFileSync(join(root, '.github/workflows/test.yml'), WORKFLOW(
        DEFAULT_FILTERS + "\n              - 'unfiltered/literal.json'",
        DEFAULT_STEPS + '\n' + step,
      ));
      const covered = run(root);
      assert.equal(covered.status, 0, covered.out);
    });
  }
});

test('only the strict printf/sort form can establish literal test reachability', () => {
  for (const unsupported of [
    UNIQUE_TEST_STEP.replace('sort -u', 'sort -r'),
    UNIQUE_TEST_STEP.replace("'%s\\n'", "'%s '"),
    UNIQUE_TEST_STEP.replace('scripts/lib/*.test.mjs', '$(other-command)'),
    // The shard runner's own flags are not node --test flags.
    UNIQUE_TEST_STEP.replace('node --test ', 'node --test --of=2 '),
  ]) {
    withTree({ steps: DEFAULT_STEPS + '\n' + UNIQUE_TEST_STEP }, root => {
      mkdirSync(join(root, 'unfiltered'));
      writeFileSync(join(root, 'unfiltered/literal.json'), '{}');
      writeFileSync(join(root, 'scripts/retained.test.mjs'), "const input = 'unfiltered/literal.json';\n");
      // An unfiltered job would falsely cover the input if an arbitrary wrapper
      // were mistaken for an execution of these exact filenames.
      const workflow = join(root, '.github/workflows/test.yml');
      writeFileSync(workflow, readFileSync(workflow, 'utf8') +
        '\n  unrestricted:\n    runs-on: ubuntu-latest\n    steps:\n' + unsupported + '\n');
      const result = run(root);
      assert.equal(result.status, 1, result.out);
      assert.match(result.out, /unfiltered\/literal\.json/);
    });
  }
});

// ---------------------------------------------------------------------------
// It FIRES: the synthetic twin of the four real holes.
// ---------------------------------------------------------------------------

test('names the specific file when a gate input is outside its trigger', () => {
  withTree(
    { gate: "const scan = 'src';\n" }, // walks all of src/, filter only carries src/**... so add an uncovered sibling
    (root) => {
      mkdirSync(join(root, 'unfiltered'), { recursive: true });
      writeFileSync(join(root, 'unfiltered/input.json'), '{}\n');
      writeFileSync(join(root, 'scripts/gate.mjs'), "const input = 'unfiltered/input.json';\n");
      const { status, out } = run(root);
      assert.equal(status, 1);
      assert.match(out, /unfiltered\/input\.json/);
      assert.match(out, /cannot trigger it/);
      assert.match(out, /record a reasoned exemption in\s+scripts\/ci-path-coverage-allowlist\.txt/);
    },
  );
});

test('reports the shallowest uncovered subtree, not every file under it', () => {
  withTree({ gate: "const scan = 'src';\n" }, (root) => {
    mkdirSync(join(root, 'src2/deep'), { recursive: true });
    for (const n of ['a', 'b', 'c']) writeFileSync(join(root, `src2/deep/${n}.ts`), '\n');
    writeFileSync(join(root, 'scripts/gate.mjs'), "const scan = 'src2';\n");
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /- src2\b/);
    assert.doesNotMatch(out, /src2\/deep\/a\.ts/);
  });
});

// ---------------------------------------------------------------------------
// It FAILS CLOSED. Each of these would otherwise report "no holes found".
// ---------------------------------------------------------------------------

test('an empty workflow directory fails rather than reporting clean', () => {
  withTree({}, (root) => {
    rmSync(join(root, '.github/workflows/test.yml'));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /test\.yml is missing/);
  });
});

test('an unparseable filter block fails with a named reason', () => {
  withTree({ workflow: 'name: Test\non:\n  pull_request:\n\njobs:\n  a:\n    runs-on: x\n' }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /cannot parse the path filters/);
  });
});

test('a filter block that parses to zero filters fails', () => {
  withTree({ filters: '            # nothing here' }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /zero filters|cannot parse the path filters/);
  });
});

test('a workflow that runs no gate scripts fails rather than passing', () => {
  withTree({ steps: '      - run: echo hello' }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /no `node scripts\/\*\.mjs` gates found/);
  });
});

test('a workflow referencing a gate script that does not exist fails', () => {
  withTree({ gate: null }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /which does not exist in the tree/);
  });
});

test('a job gating on a filter the block does not define fails', () => {
  withTree({ filters: "            backend:\n              - 'src/**'" }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /unknown filter/);
  });
});

test('a missing allowlist fails', () => {
  withTree({}, (root) => {
    rmSync(join(root, 'scripts/ci-path-coverage-allowlist.txt'));
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /allowlist\.txt is missing/);
  });
});

test('an allowlist entry with no written reason is refused', () => {
  withTree({ allowlist: 'scripts/gate.mjs src/covered\n' }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /Every exemption needs a written reason/);
  });
});

test('an allowlist entry that no longer matches anything fails', () => {
  withTree({ allowlist: 'scripts/gate.mjs gone/** # stale\n' }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /which is now covered \(or gone\)/);
  });
});

test("the check's own config being outside its own trigger is itself a failure", () => {
  // Keep the ordinary gate covered so only the check's own config falls outside the filter.
  const filters = DEFAULT_FILTERS.replace("'scripts/**'", "'scripts/gate.mjs'");
  withTree({ filters }, (root) => {
    // #13376: --root audits this path while the CLI loads its real module from HERE.
    writeFileSync(join(root, 'scripts/lib/ci-path-coverage-workflows.mjs'), '');
    const { status, out } = run(root);
    assert.equal(status, 1);
    assert.match(out, /scripts\/ci-path-coverage-allowlist\.txt is this check.s own config/);
    assert.match(out, /scripts\/lib\/ci-path-coverage-workflows\.mjs is this check.s own config/);
    assert.match(out, /Add scripts\/lib\/ci-path-coverage-workflows\.mjs to frontend or route it to a reachable invocation/);
    assert.doesNotMatch(out, /record a reasoned exemption/);
  });
});

// ---------------------------------------------------------------------------
// Unit level: the parsing and glob semantics the whole thing rests on.
// ---------------------------------------------------------------------------

test('globToRegExp follows picomatch separator rules', () => {
  assert.ok(globToRegExp('rust/**').test('rust/core/src/lib.rs'));
  assert.ok(globToRegExp('rust/**').test('rust'), '`a/**` must cover the bare directory');
  // `**/` is zero or more directories, as GitHub's `paths:` reads it.
  assert.ok(globToRegExp('apps/viewer/**/*retained*').test('apps/viewer/retained-engine.lock.json'));
  assert.ok(globToRegExp('apps/viewer/**/*retained*').test('apps/viewer/src/lib/retained.ts'));
  assert.ok(globToRegExp('**/*.ts').test('a.ts'));
  assert.ok(!globToRegExp('apps/viewer/**/*retained*').test('apps/viewerx/retained.ts'));
  assert.ok(globToRegExp('packages/*/README.md').test('packages/parser/README.md'));
  assert.ok(
    !globToRegExp('packages/*/README.md').test('packages/parser/src/README.md'),
    '`*` must not cross a separator',
  );
  assert.ok(globToRegExp('tsconfig*.json').test('tsconfig.build.json'));
  assert.ok(!globToRegExp('tsconfig*.json').test('apps/tsconfig.json'));
  assert.ok(!globToRegExp('.github/workflows/test.yml').test('.github/workflows/testXyml'));
  assert.ok(!globToRegExp('pack**cli/**').test('packages/cli/a.ts'), 'attached ** must not cross / in picomatch lanes');
  assert.ok(globToRegExp('pack*/cli/**').test('packages/cli/a.ts'));
  assert.ok(globToRegExp('packages/**cli/**').test('packages/cli/a.ts'));
  assert.ok(!globToRegExp('packages/**cli/**').test('packages/sub/cli/a.ts'));
  assert.ok(workflowPathRegExp('pack**cli/**').test('packages/cli/a.ts'));
});

test('globToRegExp refuses syntax it cannot translate rather than matching loosely', () => {
  assert.throws(() => globToRegExp('src/{a,b}/**'), /unsupported glob syntax/);
  assert.throws(() => globToRegExp(''), /empty glob/);
});

test('parseFilterBlock rejects a line it does not understand', () => {
  assert.throws(
    () => parseFilterBlock('        filters: |\n          rust:\n            - unquoted/glob\n'),
    /unrecognised line/,
  );
  assert.throws(() => parseFilterBlock('nothing here'), /no `filters: \|` block/);
  assert.throws(
    () => parseFilterBlock('        filters: |\n          rust:\n          frontend:\n'),
    /has no globs/,
  );
});

test('splitJobs drops comment lines so a mention is not read as an invocation', () => {
  const jobs = splitJobs(
    'jobs:\n  a:\n    runs-on: x\n    steps:\n      # node scripts/mentioned.mjs\n      - run: node scripts/real.mjs\n',
  );
  assert.equal(jobs.length, 1);
  assert.ok(jobs[0].text.includes('scripts/real.mjs'));
  assert.ok(!jobs[0].text.includes('scripts/mentioned.mjs'));
});

test('gatingFilters reads positive terms only', () => {
  assert.deepEqual(gatingFilters("    if: needs.changes.outputs.frontend == 'true'"), ['frontend']);
  assert.deepEqual(
    gatingFilters(
      "    if: needs.changes.outputs.docs == 'true' && needs.changes.outputs.rust != 'true'",
    ),
    ['docs'],
    'a `!=` term narrows the job and cannot widen coverage',
  );
  assert.equal(gatingFilters('    if: always()'), null);
  assert.equal(gatingFilters('    runs-on: x'), null);
});

test('gatingFilters: the no-op `edited` probe output is not a path filter', () => {
  // `rust-semver` has no path filter and is gated on the probe alone; reading
  // `noop` as a filter term would turn "runs on every path" into "reaches no
  // path" (an empty glob set) and flag every input of check-rust-semver.mjs.
  assert.equal(gatingFilters("    if: needs.changes.outputs.noop != 'true'"), null);
  assert.deepEqual(
    gatingFilters("    if: needs.changes.outputs.noop != 'true' && needs.changes.outputs.plato == 'true'"),
    ['plato'],
    'a real filter beside the probe term still gates the job',
  );
  assert.deepEqual(
    gatingFilters("    if: needs.changes.outputs.noop == 'true'"),
    null,
    'the probe term never counts as a positive filter either',
  );
});

test('gatingFilters reads a multi-line `if:` in full, not just its first line', () => {
  // Found building #10628: test.yml writes long conditions as block scalars and
  // the filter terms sit on the second line or later. Reading only `if: >-`
  // made revert-oracle look ungated.
  const folded = [
    '    if: >-',
    "      github.event_name == 'pull_request' &&",
    "      (needs.changes.outputs.frontend == 'true' || needs.changes.outputs.rust == 'true') &&",
    "      needs.changes.outputs.batch != 'true'",
    '    runs-on: x',
  ].join('\n');
  assert.deepEqual(gatingFilters(folded), ['frontend', 'rust']);
  assert.deepEqual(gatingFilters(folded.replace('>-', '|')), ['frontend', 'rust'], 'literal block');
  assert.deepEqual(gatingFilters(folded.replace('>-', '>2-')), ['frontend', 'rust'], 'indentation indicator');
  assert.deepEqual(gatingFilters(folded.replace('>-', '>- # why')), ['frontend', 'rust'], 'trailing comment');
  assert.deepEqual(
    gatingFilters("    if: github.event_name == 'pull_request' &&\n      needs.changes.outputs.docs == 'true'\n    runs-on: x"),
    ['docs'],
    'a plain scalar continued on a deeper line',
  );
  assert.deepEqual(gatingFilters(`    if: "needs.changes.outputs.docs == 'true'"`), ['docs'], 'double-quoted');
  assert.deepEqual(
    gatingFilters(`    if: 'needs.changes.outputs.docs == ''true'''`),
    ['docs'],
    "single-quoted, with '' unescaped",
  );
  assert.equal(
    jobCondition('    if: always() # keep\n    runs-on: x'),
    'always()',
    'a trailing comment is not part of a plain scalar',
  );
  assert.deepEqual(
    gatingFilters("    if: needs.changes.outputs.rust == 'true' &&\n      github.event_name == 'x' # was needs.changes.outputs.docs == 'true'"),
    ['rust'],
    'a filter named in a comment on a continuation line does not gate the job',
  );
  assert.deepEqual(
    gatingFilters("    if:\n      'needs.changes.outputs.docs == ''true'''"),
    ['docs'],
    'a quoted scalar starting on the next line is unquoted, not read as a block',
  );
  assert.equal(jobCondition('    if:\n      >-\n      a\n    runs-on: x'), 'a', 'block indicator on the next line');
  assert.equal(jobCondition('    if: >4\n          a\n        b'), 'a b', 'explicit indentation indicator');
  assert.equal(jobCondition("    if: 'a' # c"), 'a', 'comment after a single-quoted scalar');
  assert.equal(jobCondition('    if: "a" # c'), 'a', 'comment after a double-quoted scalar');
});

test('an `if:` that cannot be read throws instead of reading as "every path" (#10628)', () => {
  assert.throws(() => gatingFilters('    if: >-\n    runs-on: x'), /empty block scalar/);
  assert.throws(() => gatingFilters('    if:\n    runs-on: x'), /empty scalar/);
  assert.throws(() => gatingFilters("    if: 'needs.changes.outputs.docs\n    runs-on: x"), /unterminated/);
  assert.throws(() => gatingFilters('    if: "a \\n b"'), /unsupported quoted/);
  assert.throws(() => gatingFilters('    if: a # c\n      && b'), /comment inside a plain scalar/);
  for (const bad of ['[a]', '{a: b}', '~', 'null', 'a: b', '"a" #c\n      d', ">-\n        a\n      b"]) {
    assert.throws(() => jobCondition(`    if: ${bad}`), /cannot read/, bad);
  }
  assert.throws(() => jobCondition("    if: # gate\n      'open"), /if: # gate/, 'the message quotes the raw line');
  assert.throws(() => gatingFilters('    if: *anchor'), /not a plain string/);
});

test('every real workflow job `if:` reads exactly as a YAML parser reads it', () => {
  // The `yaml` package is the oracle here; the checker itself stays
  // dependency-free. Whitespace is normalised because a literal `|` block
  // keeps its newlines and this module joins lines with a space.
  const norm = (v) => String(v).replace(/\s+/g, ' ').trim();
  const dir = join(REPO, '.github/workflows');
  let compared = 0;
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(join(dir, file), 'utf8');
    const parsed = parseYaml(text).jobs ?? {};
    for (const job of splitJobs(text)) {
      const want = parsed[job.id]?.if;
      const got = jobCondition(job.text, job.id);
      assert.equal(got === null ? undefined : norm(got), want === undefined ? undefined : norm(want), `${file}:${job.id}`);
      if (want !== undefined) compared += 1;
    }
  }
  assert.ok(compared > 50, `compared only ${compared} conditions`);
});

test('an unreadable job `if:` is a NAMED failure of the check (#10628)', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace(
    "    if: needs.changes.outputs.frontend == 'true'",
    '    if: >-\n',
  );
  withTree({ workflow }, (root) => {
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /cannot read the triggers of \.github\/workflows\/test\.yml -- job gated: cannot read `if: >-`/);
  });
});

test('parseWorkflowPrPaths distinguishes no-paths from a paths list', () => {
  assert.deepEqual(
    parseWorkflowPrPaths("on:\n  pull_request:\n    branches: [main]\n    paths:\n      - 'a/**'\n"),
    { triggersOnPr: true, paths: ['a/**'], pathsIgnore: null },
  );
  assert.deepEqual(parseWorkflowPrPaths('on:\n  pull_request:\n    branches: [main]\n'), {
    triggersOnPr: true,
    paths: null,
    pathsIgnore: null,
  });
  assert.equal(parseWorkflowPrPaths('on:\n  schedule:\n    - cron: "0 0 * * *"\n').triggersOnPr, false);
  for (const excluded of [
    'on:\n  pull_request:\n    branches: [release]\n',
    'on:\n  pull_request:\n    branches-ignore: [main]\n',
    "on:\n  pull_request:\n    branches:\n      - '*'\n      - '!main'\n",
  ]) assert.equal(parseWorkflowPrPaths(excluded).triggersOnPr, false, excluded);
  for (const included of [
    'on:\n  pull_request:\n    branches: [main, release]\n',
    'on:\n  pull_request:\n    branches-ignore: [release]\n',
    "on:\n  pull_request:\n    branches:\n      - 'release/**'\n      - 'main'\n",
    "on:\n  pull_request:\n    branches:\n      - '**/main'\n",
  ]) assert.equal(parseWorkflowPrPaths(included).triggersOnPr, true, included);
  assert.throws(() => parseWorkflowPrPaths("on:\n  pull_request:\n    branches:\n      - '!'\n"), /empty branch pattern/);
  assert.throws(() => parseWorkflowPrPaths("on:\n  pull_request: { branches: [release] }\n"), /written inline/);
  assert.equal(parseWorkflowPrPaths("on:\n  pull_request:\n    branches-ignore:\n    - main\n").triggersOnPr, false);
  assert.deepEqual(
    parseWorkflowPrPaths("on:\n  pull_request:\n    paths-ignore:\n    - 'packages/**'\n"),
    { triggersOnPr: true, paths: null, pathsIgnore: ['packages/**'] },
  );
  assert.equal(parseWorkflowPrPaths("on:\n  pull_request:\n    branches: ['main'] # see [other]\n").triggersOnPr, true);
  assert.equal(parseWorkflowPrPaths("on:\n  pull_request:\n    branches: ['a''b']\n").triggersOnPr, false);
  for (const invalid of [
    'on:\n  pull_request:\n    branches-ignore: [,]',
    'on:\n  pull_request:\n    branches: [main, , release]',
    'on:\n  pull_request:\n    branches: [main,]',
    String.raw`on:
  pull_request:
    branches-ignore: ["\u006dain"]`,
    String.raw`on:
  pull_request:
    branches: ["ma\in"]`,
    String.raw`on:
  pull_request:
    branches-ignore:
      - "\u006dain"`,
  ]) assert.throws(() => parseWorkflowPrPaths(`${invalid}\n`), /unsupported escape|unparseable entry|invalid branch entry|trailing ','/);
});

test('deriveInputs keeps only literals that resolve, and never escapes the repo', () => {
  const exists = (p) => ['apps', 'apps/landing/src/content/bench-rows.html', 'tests/benchmark/baseline.json'].includes(p);
  const src = `
    const SEARCH_DIRS = ['apps'];
    const file = 'apps/landing/src/content/bench-rows.html';
    const base = join(ROOT, 'tests', 'benchmark', 'baseline.json');
    const escape = join(ROOT, '..', '..', 'secrets');
    const prose = 'this is not a path';
    const templated = \`\${ROOT}/nope\`;
  `;
  const got = deriveInputs(src, exists);
  // `apps/landing/src/content/bench-rows.html` is subsumed by the `apps` walk and collapses into
  // it -- see dropSubsumed. Coverage of that exact file is held instead by
  // REQUIRED_COVERAGE in the check, which is why the by-name floor exists.
  assert.deepEqual(got, ['apps', 'tests/benchmark/baseline.json']);
  assert.ok(!got.some((p) => p.includes('secrets')), 'a `..` segment must never survive');
  assert.ok(!got.includes('this is not a path'));
});

test('deriveInputs: a literal that only resolves because the filesystem folds case is not an input (#7026)', () => {
  // The repo tracks `ops/`, `NOTES.md` and `fixtures/bench/data.json`.
  // `onDisk` answers the way a case-insensitive filesystem does (default
  // macOS, Windows): yes to any casing. That is simulated, so this test means
  // the same on Linux, where the real filesystem would simply say no.
  const tracked = ['ops', 'NOTES.md', 'fixtures/bench/data.json'];
  const onDisk = (p) => tracked.some((t) => t.toLowerCase() === p.toLowerCase());
  const spelledExactly = (p) => tracked.includes(p);
  const src = `
    const check = 'Ops';
    const dir = 'ops';
    const lower = 'notes.md';
    const doc = 'NOTES.md';
    const base = join(ROOT, 'Fixtures', 'Bench', 'data.json');
    const real = join(ROOT, 'fixtures', 'bench', 'data.json');
  `;
  assert.deepEqual(deriveInputs(src, onDisk, spelledExactly).sort(), ['NOTES.md', 'fixtures/bench/data.json', 'ops']);
  // Without the spelling predicate the folding filesystem lets all six through:
  // the defect, and the reason the predicate is not optional in the gate.
  assert.equal(deriveInputs(src, onDisk).length, 6);
});

test('dropSubsumed keeps the parent, which is the safe direction', () => {
  // Preferring the most specific literal would have dropped `apps` in favour of
  // `apps/viewer`, and `apps/landing` -- the real defect -- would never surface.
  assert.deepEqual(dropSubsumed(['apps', 'apps/viewer', 'packages']), ['apps', 'packages']);
});

test('matchesAny is false for a sibling that merely shares a prefix', () => {
  assert.ok(!matchesAny('apps/landing/src/content/bench-rows.html', ['apps/viewer/**', 'apps/viewer-embed/**']));
  assert.ok(matchesAny('apps/viewer/src/main.ts', ['apps/viewer/**']));
});

// ---------------------------------------------------------------------------
// The real tree, and the four real holes reintroduced in it.
// ---------------------------------------------------------------------------

test('the real repository has no gate input outside its trigger', () => {
  const { status, out } = run(REPO);
  assert.equal(status, 0, out);
});

/**
 * A mirror whose `.github/` is copied and whose tracked `tests/` files are
 * materialized into private directories. Other top-level entries are links,
 * avoiding a full source or fetched-corpus copy. The check resolves symlinked
 * directories through `statSync`, so the walk sees the real files.
 */
function mirrorRepo(source = REPO) {
  const root = mkdtempSync(join(tmpdir(), 'ci-path-coverage-mirror-'));
  for (const entry of readdirSync(source)) {
    if (entry === '.git' || entry === 'node_modules') continue;
    if (entry === 'tests') {
      // Copy tracked test inputs into fresh directories. A fetched corpus may
      // be symlinked at any depth; copying those links lets dummy writes escape.
      const files = execFileSync('git', ['ls-files', '-z', '--', 'tests'], {
        cwd: source, encoding: 'utf8',
      }).split('\0').filter(Boolean);
      for (const file of files) {
        const target = join(root, file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(join(source, file)));
      }
    } else if (entry === '.github') {
      cpSync(join(source, entry), join(root, entry), { recursive: true });
    } else symlinkSync(join(source, entry), join(root, entry));
  }
  return root;
}

test('mirror dummy writes preserve external corpus bytes through directory and file links (#4026)', () => {
  const source = mkdtempSync(join(tmpdir(), 'ci-path-linked-source-'));
  const external = mkdtempSync(join(tmpdir(), 'ci-path-external-models-'));
  let mirror;
  try {
    mkdirSync(join(source, 'tests/models'), { recursive: true });
    writeFileSync(join(source, 'tests/models/manifest.json'), '{}\n');
    execFileSync('git', ['init', '-q', source]);
    execFileSync('git', ['-C', source, 'add', 'tests/models/manifest.json']);
    writeFileSync(join(external, 'duplex.ifc'), 'external duplex canary');
    writeFileSync(join(external, 'AB22.ifc'), 'external AB22 canary');
    symlinkSync(external, join(source, 'tests/models/ara3d'));
    symlinkSync(join(external, 'AB22.ifc'), join(source, 'tests/models/AB22.ifc'));
    mirror = mirrorRepo(source);
    mkdirSync(join(mirror, 'tests/models/ara3d'), { recursive: true });
    writeFileSync(join(mirror, 'tests/models/ara3d/duplex.ifc'), 'dummy');
    writeFileSync(join(mirror, 'tests/models/AB22.ifc'), 'dummy');
    assert.equal(readFileSync(join(external, 'duplex.ifc'), 'utf8'), 'external duplex canary');
    assert.equal(readFileSync(join(external, 'AB22.ifc'), 'utf8'), 'external AB22 canary');
    assert.equal(readFileSync(join(mirror, 'tests/models/manifest.json'), 'utf8'), '{}\n');
    assert.equal(readFileSync(join(mirror, 'tests/models/AB22.ifc'), 'utf8'), 'dummy');
  } finally {
    if (mirror) rmSync(mirror, { recursive: true, force: true });
    rmSync(source, { recursive: true, force: true });
    rmSync(external, { recursive: true, force: true });
  }
});

/** Delete one `- '<glob>'` line from the mirror's filter block. */
function dropFilterEntry(root, glob) {
  const file = join(root, '.github/workflows/test.yml');
  const before = readFileSync(file, 'utf8');
  const after = before
    .split('\n')
    .filter((l) => l.trim() !== `- '${glob}'`)
    .join('\n');
  assert.notEqual(after, before, `filter entry '${glob}' was not found to remove`);
  writeFileSync(file, after);
}

// The four holes this check was written for. Each asserts the report names the
// SPECIFIC file, which is what a count floor would not have caught.
for (const [glob, expected] of [
  ['.github/workflows/**', /\.github\/workflows\/release\.yml cannot trigger scripts\/check-swallowed-push\.mjs/],
  ['tests/integration.test.ts', /tests\/integration\.test\.ts cannot trigger scripts\/check-test-wiring\.mjs/],
  [
    'tests/benchmark/baseline.json',
    /tests\/benchmark\/baseline\.json cannot trigger scripts\/docs\/generate-docs-sections\.mjs/,
  ],
  [
    'apps/landing/**',
    /apps\/landing\/src\/content\/bench-rows\.html cannot trigger scripts\/docs\/generate-docs-sections\.mjs/,
  ],
]) {
  test(`removing '${glob}' from the filters reopens a real hole and is named`, () => {
    const root = mirrorRepo();
    try {
      assert.equal(run(root).status, 0, 'the mirror must be green before the mutation');
      dropFilterEntry(root, glob);
      // Benchmark inputs also reach the generator through Node tests; remove
      // that route as well so this mutation genuinely reopens the baseline hole.
      if (glob === 'tests/benchmark/baseline.json') dropFilterEntry(root, 'tests/benchmark/**');
      const { status, out } = run(root);
      assert.equal(status, 1, out);
      assert.match(out, expected);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}


// ---------------------------------------------------------------------------
// The verdict is a function of the COMMIT, not of the working tree.
// ---------------------------------------------------------------------------

test('gitignoreToGlobs: a bare name is ignored at every depth, and so is its subtree', () => {
  const g = gitignoreToGlobs('node_modules\n');
  for (const p of ['node_modules', 'node_modules/x/a.js', 'packages/cli/node_modules/y.js']) {
    assert.ok(matchesAny(p, g), `${p} must be ignored`);
  }
  assert.equal(matchesAny('packages/cli/src/node_modules_helper.ts', g), false);
});

test('gitignoreToGlobs: a slash anywhere but the end anchors the pattern to the root', () => {
  const g = gitignoreToGlobs('tests/models/local\n');
  assert.ok(matchesAny('tests/models/local', g));
  assert.ok(matchesAny('tests/models/local/a.ifc', g));
  // Anchored: the same name deeper in the tree is NOT covered.
  assert.equal(matchesAny('packages/tests/models/local', g), false);
});

test('gitignoreToGlobs: `a/**/b` covers ZERO intervening directories, as git does', () => {
  // The case that let the fetched corpus stay visible: `tests/models/AB22.ifc`
  // sits directly under the directory, with no directory between the `**` and
  // the file, and a `**` rendered as `.*` needs the separators on both sides.
  const g = gitignoreToGlobs('tests/models/**/*.ifc\n');
  assert.ok(matchesAny('tests/models/AB22.ifc', g), 'zero-directory case');
  assert.ok(matchesAny('tests/models/ara3d/duplex.ifc', g), 'one-directory case');
  assert.equal(matchesAny('tests/models/manifest.json', g), false);
});

test('gitignoreToGlobs: a trailing slash still names the directory itself', () => {
  const g = gitignoreToGlobs('dist/\n');
  assert.ok(matchesAny('packages/cli/dist', g));
  assert.ok(matchesAny('packages/cli/dist/loader.js', g));
});

test('gitignoreToGlobs: a negation is REFUSED rather than silently dropped', () => {
  // A dropped `!` line means the walk wanders back into a tree the union said
  // was excluded -- the failure this whole exclusion exists to prevent.
  assert.throws(() => gitignoreToGlobs('dist/\n!dist/keep.js\n'), /negation/);
});

test('the real ignore file is translatable -- the exclusion cannot go silently empty', () => {
  const globs = gitignoreToGlobs(readFileSync(join(REPO, '.gitignore'), 'utf8'));
  assert.ok(globs.length > 0);
  // Spot-check the three trees whose presence in CI, and absence on a clean
  // checkout, made this check disagree with itself on one commit.
  assert.ok(matchesAny('node_modules', globs));
  assert.ok(matchesAny('packages/cli/dist/loader.js', globs));
  assert.ok(matchesAny('tests/models/ara3d/duplex.ifc', globs));
  assert.ok(
    matchesAny('tests/models/landxml/producers/alignment.xml', globs),
    'add or update the tests/models/**/*.xml rule in .gitignore',
  );
  // And the committed inputs under the same roots must SURVIVE it.
  assert.equal(matchesAny('tests/models/manifest.json', globs), false);
  assert.equal(matchesAny('packages/data/src/step-serializers.ts', globs), false);
});

test('an installed node_modules does not change the verdict -- the live #3314 CI failure', () => {
  // Ran green on a clean checkout and red in CI on the IDENTICAL commit: the
  // walk's skip set filtered a walk's CHILDREN but never the ROOT it was asked
  // about, so `node_modules` as a derived input enumerated the whole install
  // and reported it, once per gate, as a path outside its own trigger.
  const root = mirrorRepo();
  const before = run(root);
  assert.equal(before.status, 0, before.out);

  mkdirSync(join(root, 'node_modules/some-package'), { recursive: true });
  writeFileSync(join(root, 'node_modules/some-package/index.js'), 'export default 1;\n');
  const after = run(root);

  assert.equal(after.status, before.status, after.out);
  assert.equal(
    after.out,
    before.out,
    'the report must be byte-identical: an install is not a change to the commit',
  );
  rmSync(root, { recursive: true, force: true });
});

test('a warmed IFC and LandXML fixture cache does not change the verdict either', () => {
  // `tests/models` holds two COMMITTED files and, after the fixture step runs,
  // several hundred fetched model files that git ignores. The walk is asked
  // about the directory (which is a real input -- `manifest.json` lives there),
  // so the exclusion has to hold on the walk's CHILDREN, not only on the node
  // it was asked about.
  const root = mirrorRepo();
  const before = run(root);
  assert.equal(before.status, 0, before.out);

  mkdirSync(join(root, 'tests/models/ara3d'), { recursive: true });
  writeFileSync(join(root, 'tests/models/ara3d/duplex.ifc'), 'ISO-10303-21;\n');
  writeFileSync(join(root, 'tests/models/AB22.ifc'), 'ISO-10303-21;\n');
  mkdirSync(join(root, 'tests/models/landxml/producers'), { recursive: true });
  writeFileSync(
    join(root, 'tests/models/landxml/producers/alignment.xml'),
    '<LandXML version="1.2"/>\n',
  );
  const after = run(root);

  assert.equal(after.status, before.status, after.out);
  assert.equal(after.out, before.out, 'a fetched corpus is not a change to the commit');
  rmSync(root, { recursive: true, force: true });
});


// ---------------------------------------------------------------------------
// The trigger parser fails closed on shapes it cannot read.
// ---------------------------------------------------------------------------

const PR_BLOCK = "on:\n  pull_request:\n    paths:\n      - 'rust/**'\n";

test('parseWorkflowPrPaths still reads the block form it was written for', () => {
  // The refusals below must not have been bought by refusing everything.
  assert.deepEqual(parseWorkflowPrPaths(PR_BLOCK), { triggersOnPr: true, paths: ['rust/**'], pathsIgnore: null });
  assert.deepEqual(parseWorkflowPrPaths("on:\n  pull_request:\n    paths-ignore:\n      - 'docs/**'\n"), {
    triggersOnPr: true,
    paths: null,
    pathsIgnore: ['docs/**'],
  });
  // No `paths:` at all is genuinely "every path", and must stay null.
  assert.deepEqual(parseWorkflowPrPaths('on:\n  pull_request:\n'), {
    triggersOnPr: true,
    paths: null,
    pathsIgnore: null,
  });
});

test('a negated paths entry is refused, not read as coverage', () => {
  assert.throws(
    () => parseWorkflowPrPaths("on:\n  pull_request:\n    paths:\n      - 'a/**'\n      - '!a/b/**'\n"),
    /negated entry \(!a\/b\/\*\*\)/,
  );
  // In paths-ignore a `!` only narrows the ignore, so it is kept.
  assert.deepEqual(parseWorkflowPrPaths("on:\n  pull_request:\n    paths-ignore:\n      - 'a/**'\n      - '!a/b/**'\n").pathsIgnore, ['a/**', '!a/b/**']);
});

test('an INLINE paths list is refused, not read as "triggers on everything"', () => {
  // The dangerous direction: the block matcher required an empty tail after
  // the colon, so `paths: ['rust/**']` fell through and left paths at null --
  // the widest coverage claim there is, asserted about a workflow that is in
  // fact narrowly filtered. Every gate input under it would look reachable.
  assert.throws(
    () => parseWorkflowPrPaths("on:\n  pull_request:\n    paths: ['rust/**']\n"),
    /written inline/,
  );
  assert.throws(
    () => parseWorkflowPrPaths("on:\n  pull_request:\n    paths-ignore: ['docs/**']\n"),
    /written inline/,
  );
});

test('an unquoted list entry is refused, not silently dropped', () => {
  // Errs the safe way -- a short trigger list over-reports violations -- but a
  // finding derived from a truncated list is indistinguishable from a real one.
  assert.throws(
    () => parseWorkflowPrPaths('on:\n  pull_request:\n    paths:\n      - rust/**\n'),
    /unparseable entry/,
  );
});

test('the checker NAMES the workflow it could not parse, rather than throwing a stack', () => {
  const root = mirrorRepo();
  writeFileSync(
    join(root, '.github/workflows/zz-inline-paths.yml'),
    "name: Inline\non:\n  pull_request:\n    paths: ['rust/**']\njobs:\n  a:\n    name: A\n" +
      '    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/check-module-size.mjs\n',
  );
  const r = run(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /zz-inline-paths\.yml/, 'the report must name the workflow');
  assert.match(r.out, /written inline/);
  assert.doesNotMatch(r.out, /at parseWorkflowPrPaths/, 'not an uncaught stack trace');
  rmSync(root, { recursive: true, force: true });
});

test('a pull_request paths-ignore fails closed instead of reading as "every path"', () => {
  const root = mirrorRepo();
  writeFileSync(
    join(root, '.github/workflows/zz-paths-ignore.yml'),
    "name: Ignore\non:\n  pull_request:\n    paths-ignore:\n      - 'scripts/**'\njobs:\n  a:\n    name: A\n" +
      '    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/check-module-size.mjs\n',
  );
  const r = run(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /zz-paths-ignore\.yml -- on\.pull_request\.paths-ignore is not supported by this audit/);
  rmSync(root, { recursive: true, force: true });
});

function checkWorkflow(workflow, expected, diagnostic) {
  withTree({ workflow }, root => {
    if (workflow.includes('node scripts/ci-pr-lane.mjs')) writeFileSync(join(root, 'scripts/ci-pr-lane.mjs'), '');
    const result = run(root);
    assert.equal(result.status, expected, result.out);
    if (diagnostic) assert.match(result.out, diagnostic);
  });
}

test('#13321 a bare missing output cannot grant unconditional coverage', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS)
    .replace("needs.changes.outputs.frontend == 'true'", 'needs.changes.outputs.sdk_canary-typo');
  checkWorkflow(workflow, 1, /unknown filter.*sdk_canary-typo/);
});

test('#13321 the shared audit rejects hidden changes outputs but allows unrelated jobs', () => {
  const filters = new Map([['batch', ['docs/**']]]);
  assert.throws(() => gatingFilters("    if: needs.changes.outputs['typo']", 'example', filters), /dotted access/);
  assert.equal(gatingFilters("    if: needs['build'].result == 'success'", 'example', filters), null);
});

test('#13321 metadata must be declared by changes before it can be ignored', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS)
    .replace("needs.changes.outputs.frontend == 'true'", 'needs.changes.outputs.lane');
  checkWorkflow(workflow, 1, /lane/);
  checkWorkflow(workflow.replace('outputs: {', 'outputs: {lane: full, '), 0);
});

test('#13321 CI mirror and stale-base audit cannot drop bracket filters from an OR', () => {
  const workflow = condition => WORKFLOW("            frontend:\n              - 'packages/**'\n            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replace('  gated:', '  build:\n    runs-on: ubuntu-latest\n  perf-ratchet:').replace('needs: changes', 'needs: [changes, build]').replace("needs.changes.outputs.frontend == 'true'", condition)
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";
  for (const suffix of ['', " || needs.changes.outputs.rust == 'true'"]) {
    const hidden = workflow("needs.changes.outputs['frontend'] == 'true'" + suffix);
    assert.throws(() => readFilterGlobs(hidden), /dotted access/);
    assert.throws(() => ciJobSkipReason(hidden, 'perf-ratchet', ['docs/x']), /dotted access/);
    const dotted = workflow("needs['build'].result == 'success' && needs.changes.outputs.frontend == 'true'" + suffix);
    assert.ok(readFilterGlobs(dotted).perfGlobs.includes('packages/**'));
    assert.equal(ciJobSkipReason(dotted, 'perf-ratchet', ['packages/a']), null);
    assert.match(ciJobSkipReason(dotted, 'perf-ratchet', ['docs/x']), /no changed path/);
  }
});

test('#13321 a declared batch filter gates both the mirror and stale-base audit', () => {
  const workflow = WORKFLOW("            batch:\n              - 'packages/**'\n            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replaceAll('frontend', 'batch').replace('  gated:', '  perf-ratchet:')
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";
  assert.match(ciJobSkipReason(workflow, 'perf-ratchet', ['docs/x']), /batch/);
  assert.equal(ciJobSkipReason(workflow, 'perf-ratchet', ['packages/x']), null);
  assert.deepEqual(readFilterGlobs(workflow).perfGlobs, ['packages/**']);
});

test('#13321 a declared path filter must also be exported by changes', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace(/frontend: [^,]+, /, '');
  checkWorkflow(workflow, 1, /undeclared changes output frontend/);
});

test('#13321 every path output occurrence must be a recognized filter comparison', () => {
  const filters = new Map([['docs', ['docs/**']]]);
  const gate = expression => gatingFilters(`    if: "${expression}"`, 'example', filters);
  assert.deepEqual(gate("needs . changes.outputs.docs == 'true'"), ['docs']);
  assert.deepEqual(gate("Needs.Changes.Outputs.docs != 'true'"), []);
  for (const expression of [
    "'true' == needs.changes.outputs.docs",
    "needs.changes.outputs.docs == 'true' || needs.changes.outputs.docs",
    "needs.changes.outputs.docs == 'false'",
  ]) {
    assert.throws(() => gate(expression), /example.*docs.*== 'true'/);
  }
});

test('#13321 noncanonical filter expressions cannot hide an uncovered source tree', () => {
  const base = WORKFLOW(DEFAULT_FILTERS.replace("              - 'src/**'\n", ''), DEFAULT_STEPS);
  for (const [condition, reason] of [
    ["needs . changes.outputs.frontend == 'true'", /cannot trigger it/],
    ["Needs.changes.Outputs.frontend == 'true'", /cannot trigger it/],
    [`\${{ 'true' == needs.changes.outputs.frontend }}`, /cannot classify filter frontend/],
  ]) {
    const workflow = base.replace("needs.changes.outputs.frontend == 'true'", condition);
    withTree({ workflow, gate: "const scan = 'src';\n" }, root => {
      const result = run(root);
      assert.equal(result.status, 1, result.out);
      assert.match(result.out, reason);
    });
  }
});

test('#13321 the mirror and stale-base audit require exported outputs and direct needs', () => {
  const base = WORKFLOW("            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replace(/outputs: .*/, "outputs:\n      rust: 'true'")
    .replace('  gated:', '  perf-ratchet:').replace('outputs.frontend', 'outputs.rust')
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";
  const mirror = workflow => ciJobSkipReason(workflow, 'perf-ratchet', ['rust/a.rs']);
  assert.deepEqual(readFilterGlobs(base.replace("    if: needs.changes.outputs.rust == 'true'\n", '')).perfGlobs, ['**']);
  const lane = "needs.changes.outputs.lane == 'true'";
  const mixed = base.replace('if: needs', `if: ${lane} && needs`);
  for (const [workflow, reason] of [
    [mixed, /undeclared changes output lane/],
    [mixed.replace("outputs:\n      rust: 'true'", "outputs: {rust: 'true, lane: true'}"), /Unsupported outputs/],
    [base.replace("needs.changes.outputs.rust == 'true'", lane), /undeclared changes output lane/],
    [base.replace('    needs: changes', ''), /direct dependency on changes/],
    [base.replace("      rust: 'true'", "      other: 'true'"), /undeclared changes output rust/],
  ]) {
    assert.throws(() => mirror(workflow), reason);
    assert.throws(() => readFilterGlobs(workflow), reason);
  }
  for (const workflow of [base, mixed.replace('    outputs:', "    outputs:\n      lane: 'true'")]) {
    assert.equal(mirror(workflow), null);
    assert.deepEqual(readFilterGlobs(workflow).perfGlobs, ['**']);
  }
});

test('#13321 CI distinguishes literal output guards and normalizes context access', () => {
  const valid = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace('outputs: {', 'outputs: {lane: full, ');
  const lane = value => valid.replace("needs.changes.outputs.frontend == 'true'", `needs.changes.outputs.lane == '${value}'`);
  for (const [workflow, expected] of [
    [lane('push'), 1], [lane('FULL'), 0],
    [valid.replace(/frontend: [^,]+,/, "frontend: 'false',"), 1],
    [valid.replace('needs.changes.outputs.', 'Needs.Changes.Outputs .'), 0],
  ]) checkWorkflow(workflow, expected, expected && /constant output/);
});

test('#13321 an impossible OR arm does not mask a viable path filter', () => {
  const live = `rust: '\${{ steps.filter.outputs.rust }}'`;
  const base = WORKFLOW("            rust:\n              - 'rust/**'\n            frontend:\n              - 'src/**'", DEFAULT_STEPS)
    .replace(/frontend: [^,]+,/, "frontend: 'false',").replace(/rust: '[^']*'/, live)
    .replace('  gated:', '  perf-ratchet:').replace('if: needs', "if: needs.changes.outputs.rust == 'true' || needs")
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";
  assert.equal(ciJobSkipReason(base, 'perf-ratchet', ['rust/a.rs']), null);
  assert.match(ciJobSkipReason(base, 'perf-ratchet', ['docs/a.md']), /no changed path/);
  assert.deepEqual(readFilterGlobs(base).perfGlobs, ['rust/**']);
  assert.throws(() => readFilterGlobs(base.replace(live, "rust: 'false'")), /constant output/);
});

test('#13321 a constant true OR arm runs the mirror even for docs', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS + "\n            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replace(/    outputs: .*/, "    outputs: {frontend: 'false', rust: 'true'}")
    .replace('if: needs', "if: needs.changes.outputs.rust == 'true' || needs");
  for (const path of ['docs/a.md', 'rust/lib.rs']) {
    assert.equal(ciJobSkipReason(workflow, 'gated', [path]), null);
  }
});

test('#13321 shared CI guards distinguish literal operators from real ones', () => {
  const base = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS)
    .replace(/    outputs: .*/, `    outputs: {lane: full, frontend: '\${{ steps.filter.outputs.frontend }}'}`);
  const mirror = cond => ciJobSkipReason(base.replace("needs.changes.outputs.frontend == 'true'", cond), 'gated', ['docs/a.md']);
  const lane = "needs.changes.outputs.lane == 'push'";
  assert.equal(mirror(lane + " || github.event_name == 'pull_request'"), null);
  assert.equal(mirror(lane + " || github.actor == 'alice'"), null);
  assert.equal(mirror("github.actor == 'alice' || " + lane), null);
  assert.throws(() => mirror(lane), /constant output/);
  assert.match(mirror("needs.changes.outputs.frontend == 'true'"), /no changed path/);
  assert.throws(() => ciJobSkipReason(base.replace(`'\${{ steps.filter.outputs.frontend }}'`, `"\${{ steps.filter.outputs['rust'] }}"`), 'gated', ['docs/a.md']), /dotted/);
});

test('#13321 splitting operators preserves Actions strings and doubled apostrophes', async () => {
  const { splitOperator } = await import('./lib/workflow-job-condition.mjs');
  for (const op of ['&&', '||']) {
    const left = `github.event_name == 'a'' ${op} b'`;
    assert.deepEqual(splitOperator(left + op + 'true', op), [left, 'true']);
    assert.throws(() => splitOperator(left.slice(0, -1), op), /Unterminated/);
  }
});

test('#13321 a negated path comparison cannot supply positive CI coverage', () => {
  for (const term of ["!(needs.changes.outputs.frontend == 'true')", "! (true && (needs.changes.outputs.frontend == 'true'))"]) {
    const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace("needs.changes.outputs.frontend == 'true'", '${{ ' + term + ' }}');
    checkWorkflow(workflow, 1, /negated/);
  }
  assert.deepEqual(gatingFilters(`    if: \${{ !cancelled() && needs.changes.outputs.frontend == 'true' }}`), ['frontend']);
});

test('#13321 rejects outer comparisons and empty bare metadata', () => {
  const base = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS);
  for (const [guard, lane, expected] of [
    ["(needs.changes.outputs.frontend == 'true') == false", 'full', 1],
    ["(needs.changes.outputs.frontend == 'true')", 'full', 0],
    ['needs.changes.outputs.lane', '', 1],
    ['needs.changes.outputs.lane', 'full', 0],
  ]) {
    const workflow = base.replace('outputs: {', `outputs: {lane: '${lane}', `)
      .replace("needs.changes.outputs.frontend == 'true'", guard);
    checkWorkflow(workflow, expected);
  }
});

for (const key of ['lane', 'batch', 'noop', 'release']) test(`#13321 ${key} guard requires the lane decision step`, () => {
  const base = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS);
  const lane = command => base.replace('      - uses:', `      - id: lane\n        run: ${command}\n      - uses:`);
  const guard = "github.event_name != 'merge_group' && !(steps.lane.outputs.batch == 'true' || ((startsWith(github.head_ref, 'mergify/merge-queue/') || startsWith(github.head_ref, 'queue/')) || (github.event_name == 'push' && startsWith(github.ref, 'refs/heads/queue/')))) && steps.noop.outputs.noop != 'true' && steps.release.outputs.lane != 'lean'";
  const decide = 'node scripts/ci-pr-lane.mjs --decide';
  const fake = { lane: 'lane=full', batch: 'batch=true', noop: 'noop=true', release: 'lane=lean' }[key];
  const writer = `echo "${fake}" >> "$GITHUB_OUTPUT"`;
  const valid = key === 'lane' ? lane(decide).replace('outputs: {', `outputs: {lane: "\${{ steps.lane.outputs.lane || 'full' }}", `)
    .replace('if: needs.', "if: needs.changes.outputs.lane == 'fast' && needs.") : lane(decide).replace('id: filter', 'id: filter\n        if: ' + guard);
  const passing = key === 'lane' ? valid.replace("== 'fast'", "!= 'fast'") : valid;
  checkWorkflow(passing, 0);
  if (key === 'lane') {
    checkWorkflow(valid, 1);
    checkWorkflow(valid.replace("== 'fast'", "== 'fast' && needs.changes.outputs.lane != 'fast'"), 1);
  }
  checkWorkflow(['lane', 'batch'].includes(key) ? passing.replace(decide, writer)
    : passing.replace('      - uses:', `      - id: ${key}\n        run: ${writer}\n      - uses:`), 1);
});

test('#13321 paths must reach prerequisites and survive negative filters', () => {
  const front = "needs.changes.outputs.frontend == 'true'";
  const other = "needs.changes.outputs.rust == 'true'";
  const base = WORKFLOW(DEFAULT_FILTERS + "\n            rust:\n              - 'docs/**'", DEFAULT_STEPS)
    .replace(/    outputs: .*/, `    outputs: {lane: full, noop: 'false', frontend: '\${{ steps.filter.outputs.frontend }}', rust: '\${{ steps.filter.outputs.rust }}'}`);
  const build = condition => base.replace('    needs: changes', '    needs: [changes, build]')
    .replace('  gated:', `  build:\n    needs: changes\n    if: ${condition}\n    runs-on: ubuntu-latest\n  gated:`);
  const optional = build(other).replace(front, "always() && (needs.build.result == 'success' || needs.build.result == 'skipped') && " + front);
  const excluded = base.replace(front, front + " && needs.changes.outputs.rust != 'true'");
  const src = ['src/covered/thing.ts'];
  assert.equal(ciJobSkipReason(excluded, 'gated', src), null);
  assert.match(ciJobSkipReason(excluded, 'gated', [...src, 'docs/x.md']), /condition is false/);
  const quoted = base.replace('id: filter', 'id: filter\n        if: "github.event_name == \'pull_request\'"');
  assert.equal(ciJobSkipReason(quoted, 'gated', src), null);
  const replay = base.replace('outputs: {', `outputs: {replay: "\${{ steps.pushreplay.outputs.replay || 'false' }}", `)
    .replace('      - uses:', '      - id: pushreplay\n        run: echo replay=true >> "$GITHUB_OUTPUT"\n      - uses:')
    .replace(front, front + " && needs.changes.outputs.replay != 'true'");
  checkWorkflow(replay, 1);
  for (const [condition, runs] of [
    ['always() && ' + front, true], ['success() && ' + front, false],
    ['always() && success() && ' + front, false], [`always() && (success() && ${front})`, false],
    ["always() && needs.build.result == 'success' && " + front, false],
  ]) {
    const explicit = build(other).replace(front, condition);
    checkWorkflow(explicit, runs ? 0 : 1);
    assert.equal(ciJobSkipReason(explicit, 'gated', src) === null, runs, condition);
  }
  checkWorkflow(base.replace('  changes:', '  changes:\n    if: false').replace(front,
    "always() && (needs.changes.result == 'success' || needs.changes.result == 'skipped') && " + front), 1);
  for (const control of [
    "vars.CLAUDE_REVIEW_ENABLED == 'true'", "vars.CI_PR_VIEWER_SELECT == 'shadow'", "vars.CI_PR_E2E_SELECT == 'shadow'",
    "contains(github.event.pull_request.labels.*.name, 'ci:benchmark')",
    "contains(github.event.pull_request.labels.*.name, 'ci:native-adapter')",
  ]) {
    checkWorkflow(base.replace(front, control), 1);
    checkWorkflow(base.replace(front, front + ' && ' + control), 1);
    checkWorkflow(base.replace(front, front + ' || ' + control), 0);
  }
  const noop = base.replace("noop: 'false'", `noop: "\${{ steps.noop.outputs.noop || 'false' }}"`)
    .replace(front, front + " && needs.changes.outputs.noop != 'true'");
  checkWorkflow(noop.replace('      - uses:', '      - id: noop\n        run: echo "noop=true" >> "$GITHUB_OUTPUT"\n      - uses:'), 1);
  const repo = base.replace(front, front + " || github.repository == 'LTplus-AG/ifc-lite'");
  assert.equal(ciJobSkipReason(repo, 'gated', ['docs/x.md']), null);
  const complementary = excluded + `  backup:
    needs: changes
    if: ${other}
    runs-on: ubuntu-latest
    steps:
${DEFAULT_STEPS}
`;
  const backup = complementary.replace('if: ' + other, 'if: ' + front + " && needs.changes.outputs.docs == 'true'")
    .replace('outputs: {', `outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
    .replace('            rust:', "            docs:\n              - 'docs/**'\n            rust:");
  checkWorkflow(backup, 0);
  const narrow = backup.replace("rust:\n              - 'docs/**'", "rust:\n              - 'docs/sub/**'");
  const swapped = backup.replace('docs/**', 'docs/sub/**');
  checkWorkflow(narrow, 0);
  checkWorkflow(swapped, 1);
  checkWorkflow(narrow.replace('docs/sub/**', "docs/sub/**'\n              - 'docs-other/**"), 1);
  for (const [workflow, path, runs] of [
    [narrow, 'docs/sub/a.md', [false, true]],
    [narrow, 'docs/a.md', [true, true]],
    [swapped, 'docs/a.md', [false, false]],
  ]) {
    assert.deepEqual(['gated', 'backup'].map(id => ciJobSkipReason(workflow, id, [...src, path]) === null), runs);
  }
  const shadow = excluded.replace('steps.filter.outputs.rust', 'steps.all.outputs.rust || steps.filter.outputs.rust')
    .replace('      - uses:', '      - id: all\n        run: for k in rust; do echo "$k=true" >> "$GITHUB_OUTPUT"; done\n      - uses:');
  assert.throws(() => ciJobSkipReason(shadow, 'gated', src), /wired to/);
  for (const [workflow, status] of [
    [base.replace(front, front + " && github.repository == 'other/repo'"), 1], [repo, 0],
    [excluded, 1], [shadow, 1], [complementary, 0],
    [base.replace(front, front + " && github.actor == 'alice'"), 1],
    [base.replace(front, front + " || github.actor == 'alice'"), 0],
    [excluded.replace('docs/**', 'src/covered/thing.ts'), 1],
    [optional, 0], [optional.replace('always() && ', ''), 1],
    [build(other), 1], [build(front), 0], [excluded.replace('docs/**', 'src/**'), 1],
    [base.replace(front, "needs.changes.outputs.lane == 'push' || " + front + " && needs.changes.outputs.noop != 'true'"), 0],
    [base.replace('        id: filter', '        id: filter\n        if: false'), 1],
  ]) checkWorkflow(workflow, status);
});

test('#13321 a literal true output cannot skip docs in the CI mirror', () => {
  const base = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace(/    outputs: .*/, "    outputs: {frontend: 'true'}");
  const live = base.replace("frontend: 'true'", `frontend: '\${{ steps.filter.outputs.frontend }}'`);
  assert.equal(ciJobSkipReason(base, 'gated', ['docs/a.md']), null);
  assert.match(ciJobSkipReason(live, 'gated', ['docs/a.md']), /no changed path/);
  for (const workflow of [base, live]) assert.equal(ciJobSkipReason(workflow, 'gated', ['src/covered/thing.ts']), null);
});

function gatedBuild(guard, target = "needs.changes.outputs.frontend == 'true'") {
  return WORKFLOW(DEFAULT_FILTERS + "\n            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replace('    needs: changes', '    needs: [changes, build]')
    .replace("needs.changes.outputs.frontend == 'true'", target)
    .replace('  gated:', `  build:\n    needs: changes\n    if: ${guard}\n    runs-on: ubuntu-latest\n  gated:`);
}

test('#13321 mirror evaluates prerequisite paths on the whole diff', () => {
  const direct = gatedBuild("needs.changes.outputs.rust == 'true'");
  const indirect = direct.replace('  gated:', '  intermediate:\n    needs: build\n    runs-on: ubuntu-latest\n  gated:')
    .replace('[changes, build]', '[changes, intermediate]');
  for (const workflow of [direct, indirect]) {
    assert.match(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), /build/);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts', 'rust/a.rs']), null);
    assert.match(ciJobSkipReason(workflow, 'gated', ['rust/a.rs']), /frontend/);
  }
});

test('#13321 a quoted branch name does not declare a dependency', () => {
  const workflow = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS).replace(
    "needs.changes.outputs.frontend == 'true'", "needs.changes.outputs.frontend == 'true' || github.head_ref == 'needs.build'");
  checkWorkflow(workflow, 0);
  assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), null);
});

test('#13321 result access syntax cannot bypass a skipped Rust prerequisite', () => {
  for (const ref of ['needs.build.result', "needs['build'].result", "needs.build['result']", "needs['build']['result']"]) {
    const workflow = gatedBuild("needs.changes.outputs.rust == 'true'",
      `always() && ${ref} == 'success' && needs.changes.outputs.frontend == 'true'`);
    assert.match(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), /build/, ref);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts', 'rust/a.rs']), null, ref);
    checkWorkflow(workflow, 1);
  }
});

test('#13321 the mirror evaluates result guards against actual skipped needs', () => {
  for (const [term, runsOnSuccess] of [["!= 'failure'", true], ["== 'skipped'", false]]) {
    const workflow = gatedBuild("needs.changes.outputs.rust == 'true'",
      `always() && needs['build']['result'] ${term} && needs.changes.outputs.frontend == 'true'`);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), null);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts', 'rust/a.rs']) === null, runsOnSuccess);
    checkWorkflow(workflow, runsOnSuccess ? 0 : 1);
  }
});

test('#13321 wrapped skip exceptions apply to both CI consumers', () => {
  const guard = "always() && (needs.build.result == 'success' || needs.build.result == 'skipped') && needs.changes.outputs.frontend == 'true'";
  for (const term of [guard, guard.replace('always() && ', '')]) {
    const workflow = gatedBuild("needs.changes.outputs.rust == 'true'", '${{ ' + term + ' }}');
    const allowed = term === guard;
    checkWorkflow(workflow, allowed ? 0 : 1);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']) === null, allowed);
  }
});

test('#13321 a PR merge ref cannot satisfy a branch-only prerequisite', () => {
  for (const op of ['==', '!=']) {
    const workflow = gatedBuild(`needs.changes.outputs.frontend == 'true' && github.ref ${op} 'refs/heads/main'`);
    checkWorkflow(workflow, op === '!=' ? 0 : 1);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']) === null, op === '!=');
  }
});

test('#13321 failure-only guards cannot cover successful PRs', () => {
  const front = "needs.changes.outputs.frontend == 'true'";
  for (const [condition, expected] of [
    ["needs.build.result == 'failure'", 1], ["needs.build.result == 'success'", 0],
    ["always() && needs.build.result == 'failure'", 1], ["always() && needs.build.result == 'success'", 0],
  ]) {
    const workflow = gatedBuild(front, condition + ' && ' + front);
    checkWorkflow(workflow, expected);
    assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']) === null, expected === 0);
  }
});

test('#13321 other PR workflows must run their prerequisites', () => {
  for (const enabled of [true, false]) withTree({ steps: DEFAULT_STEPS.split('\n')[1] }, root => {
    writeFileSync(join(root, '.github/workflows/other.yml'), `on:
  pull_request:
    branches: [main]
jobs:
  build:
    if: ${enabled}
    runs-on: ubuntu-latest
  gate:
    needs: build
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`);
    const result = run(root);
    assert.equal(result.status, enabled ? 0 : 1, result.out);
    if (!enabled) assert.match(result.out, /scripts\/gate.mjs/);
  });
});

test('#13321 stale-base treats an always-enabled measurement as relevant to docs', async () => {
  const { prRelevance } = await import('./lib/base-stale.mjs');
  const live = WORKFLOW(DEFAULT_FILTERS + "\n            rust:\n              - 'rust/**'", DEFAULT_STEPS)
    .replace('  gated:', '  perf-ratchet:')
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";
  const fixed = live.replace(/frontend: [^,]+,/, "frontend: 'true',");
  assert.equal(prRelevance(['docs/a.md'], readFilterGlobs(live)).perf, false);
  assert.equal(prRelevance(['docs/a.md'], readFilterGlobs(fixed)).perf, true);
  assert.deepEqual(readFilterGlobs(live.replace(/    if: needs.changes.outputs.frontend.*\n/, '')).perfGlobs, ['**']);
});

test('#13321 a benchmark label cannot fill a gap on ordinary PRs', () => {
  withTree({ gate: "const doc = 'docs/a.md';" }, root => {
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs/a.md'), 'example');
    const gate = 'node scripts/gate.mjs';
    const benchmark = `  benchmark:
    if: contains(github.event.pull_request.labels.*.name, 'ci:benchmark')
    runs-on: ubuntu-latest
    steps:
      - run: ${gate}
`;
    const ordinary = benchmark.replace('benchmark:', 'ordinary:').replace(/    if: .*\n/, '');
    const dependent = ordinary.replace('    runs-on:', '    needs: benchmark\n    runs-on:');
    const probe = benchmark.replace(gate, 'echo ready');
    for (const [jobs, status] of [[benchmark, 1], [probe + ordinary, 0], [probe + dependent, 1], [dependent + probe, 1]]) {
      writeFileSync(join(root, '.github/workflows/benchmark.yml'), 'on:\n  pull_request:\njobs:\n' + jobs);
      const result = run(root);
      assert.equal(result.status, status, result.out);
      if (status) assert.match(result.out, /cannot trigger it:[\s\S]*docs\/a.md/);
    }
    // A dedicated benchmark gate still gets its own enabled context.
    writeFileSync(join(root, '.github/workflows/test.yml'), WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS.replace(gate, 'echo ready')));
    writeFileSync(join(root, '.github/workflows/benchmark.yml'), 'on:\n  pull_request:\njobs:\n' + benchmark);
    assert.equal(run(root).status, 0);
  });
});

test('#13321 mixed PR limit names the exclusion groups and remedy', () => {
  const names = Array.from({ length: 9 }, (_, i) => 'area' + i);
  const filters = names.map(name => `            ${name}:\n              - '${name}/**'`);
  const exports = names.map(name => `${name}: '\${{ steps.filter.outputs.${name} }}'`);
  const guards = names.map(name => `needs.changes.outputs.${name} != 'true'`);
  const workflow = WORKFLOW([DEFAULT_FILTERS, ...filters].join('\n'), DEFAULT_STEPS)
    .replace('outputs: {', 'outputs: {' + exports.join(', ') + ', ')
    .replace("frontend == 'true'", "frontend == 'true' && " + guards.join(' && '));
  checkWorkflow(workflow, 1, /area0.*area8.*Consolidate negative filters/);
});

test('#13321 mixed PR backup workflow triggers on the excluded path, never alone', () => {
  const mkPrimary = (docGlobs = ["'docs/**'"]) => WORKFLOW(
    [DEFAULT_FILTERS, '            docs:', ...docGlobs.map(g => `              - ${g}`)].join('\n'),
    '      - run: node scripts/gate.mjs',
  ).replace('outputs: {', `outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
    .replace("frontend == 'true'", "frontend == 'true' && needs.changes.outputs.docs != 'true'") +
    `\n  audit:\n    needs: changes\n    if: needs.changes.outputs.frontend == 'true'\n    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/check-ci-path-coverage.mjs\n`;
  const backup = `on:
  pull_request:
    paths:
      - 'docs/**'
jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`;
  withTree({ workflow: mkPrimary() }, root => {
    writeFileSync(join(root, '.github/workflows/backup.yml'), backup);
    assert.equal(run(root).status, 0);
    writeFileSync(join(root, '.github/workflows/test.yml'), mkPrimary(["'docs/**'", "'*.md'"]));
    assert.equal(run(root).status, 1);
    writeFileSync(join(root, '.github/workflows/test.yml'), WORKFLOW(DEFAULT_FILTERS, '      - run: node scripts/check-ci-path-coverage.mjs'));
    const solo = run(root);
    assert.equal(solo.status, 1);
    assert.match(solo.out, /src\/covered/);
  });
});

test('#13321 required-coverage diagnostics distinguish blocked prerequisites from path misses', () => {
  withTree({ steps: DEFAULT_STEPS + '\n      - run: node scripts/check-swallowed-push.mjs' }, root => {
    writeFileSync(join(root, 'scripts/check-swallowed-push.mjs'), '// gate\n');
    writeFileSync(join(root, '.github/workflows/release.yml'), 'on: push\n');
    writeFileSync(join(root, '.github/workflows/docker.yml'), 'on: push\n');
    const withBuild = (guard, filters = DEFAULT_FILTERS) => WORKFLOW(
      filters + "\n            rust:\n              - 'rust/**'",
      DEFAULT_STEPS + '\n      - run: node scripts/check-swallowed-push.mjs',
    ).replace('needs: changes', 'needs: [changes, build]')
      .replace('  gated:', `  build:\n    needs: changes\n    if: ${guard}\n    runs-on: ubuntu-latest\n  gated:`);

    writeFileSync(join(root, '.github/workflows/test.yml'), withBuild('false'));
    const disabled = run(root);
    assert.equal(disabled.status, 1);
    assert.match(disabled.out, /blocked by build.*condition[\s\S]*Enable that prerequisite or route/);
    assert.doesNotMatch(disabled.out, /no glob in that job/);

    writeFileSync(join(root, '.github/workflows/test.yml'), withBuild("needs.changes.outputs.rust == 'true'"));
    const narrow = run(root);
    assert.equal(narrow.status, 1);
    assert.match(narrow.out, /blocked by prerequisite build.*filter \(rust\)[\s\S]*Widen that filter, enable the prerequisite/);
    assert.doesNotMatch(narrow.out, /no glob in that job/);

    writeFileSync(join(root, '.github/workflows/test.yml'), withBuild('true', DEFAULT_FILTERS.replace("\n              - '.github/workflows/**'", '')));
    const missed = run(root);
    assert.equal(missed.status, 1);
    assert.match(missed.out, /no glob in that job’s filters matches this file/);
    assert.match(missed.out, /Add \.github\/workflows\/release\.yml to frontend or route it to a reachable invocation/);
  });
});

test('#13321 validates non-test workflows against their own filters and ignores non-gate jobs', () => {
  withTree({}, root => {
    writeFileSync(join(root, '.github/workflows/other.yml'), `on:
  pull_request:
    branches: [main]
jobs:
  changes:
    outputs: {docs: '\${{ steps.filter.outputs.docs }}', unrelated: 'true'}
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@v4
        id: filter
        with:
          filters: |
            docs:
              - 'src/**'
              - 'scripts/**'
              - '.github/workflows/**'
  unrelated_job:
    needs: changes
    if: needs.changes.outputs.custom == 'true'
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
  other_gate:
    needs: changes
    if: needs.changes.outputs.docs == 'true'
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`);
    const res = run(root);
    assert.equal(res.status, 0, res.out);
  });
});

test('#13321 backup workflow paths use GitHub quantifier semantics rather than lane globs', () => {
  const primary = WORKFLOW(
    DEFAULT_FILTERS + "\n            docs:\n              - 'docs/a?.md'",
    '      - run: node scripts/gate.mjs',
  ).replace('outputs: {', `outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
    .replace("frontend == 'true'", "frontend == 'true' && needs.changes.outputs.docs != 'true'") +
    `\n  audit:\n    needs: changes\n    if: needs.changes.outputs.frontend == 'true'\n    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/check-ci-path-coverage.mjs\n`;
  const mkBackup = (glob) => `on:
  pull_request:
    paths:
      - '${glob}'
jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`;
  withTree({ workflow: primary }, root => {
    writeFileSync(join(root, '.github/workflows/backup.yml'), mkBackup('docs/a?.md'));
    assert.equal(run(root).status, 1);
    writeFileSync(join(root, '.github/workflows/backup.yml'), mkBackup('docs/**'));
    assert.equal(run(root).status, 0);
  });
});

test('#13321 disabled prerequisites allow skipped guards without letting feasible builds pass', () => {
  const guard = "always() && needs.build.result == 'skipped' && needs.changes.outputs.frontend == 'true'";
  checkWorkflow(gatedBuild('false', guard), 0);
  checkWorkflow(gatedBuild("needs.changes.outputs.rust == 'true'", guard), 1);
});

test('#13321 required-coverage diagnostics name exclusions rather than suggesting glob widening', () => {
  withTree({ steps: DEFAULT_STEPS + '\n      - run: node scripts/check-swallowed-push.mjs' }, root => {
    writeFileSync(join(root, 'scripts/check-swallowed-push.mjs'), '// gate\n');
    writeFileSync(join(root, '.github/workflows/release.yml'), 'on: push\n');
    writeFileSync(join(root, '.github/workflows/docker.yml'), 'on: push\n');
    const workflow = WORKFLOW(
      DEFAULT_FILTERS + "\n            docs:\n              - '.github/workflows/release.yml'",
      DEFAULT_STEPS + '\n      - run: node scripts/check-swallowed-push.mjs',
    ).replace('outputs: {', `outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
      .replace("frontend == 'true'", "frontend == 'true' && needs.changes.outputs.docs != 'true'");
    writeFileSync(join(root, '.github/workflows/test.yml'), workflow);
    const res = run(root);
    assert.equal(res.status, 1);
    assert.match(res.out, /blocked by exclusion \(docs\)[\s\S]*Narrow that exclusion or add a reachable invocation/);
    assert.doesNotMatch(res.out, /no glob in that job/);
  });
});

test('#13321 always() || prerequisite result guard runs when prerequisite is skipped', () => {
  const workflow = gatedBuild("needs.changes.outputs.rust == 'true'",
    "always() || needs.build.result == 'success'");
  assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), null);
  checkWorkflow(workflow, 0);
});

test('#13321 audit rejects gates that skip on mixed diffs across separate positive prerequisites', () => {
  const workflow = WORKFLOW(
    DEFAULT_FILTERS + "\n            a:\n              - 'a/**'\n            b:\n              - 'b/**'",
    DEFAULT_STEPS,
  ).replace('outputs: {', `outputs: {a: '\${{ steps.filter.outputs.a }}', b: '\${{ steps.filter.outputs.b }}', `)
    .replace('    needs: changes', '    needs: [changes, a, b]')
    .replace("needs.changes.outputs.frontend == 'true'",
      "always() && (needs.a.result == 'skipped' || needs.b.result == 'success') && needs.changes.outputs.frontend == 'true'")
    .replace('  gated:', [
      '  a:', '    needs: changes', "    if: needs.changes.outputs.a == 'true'", '    runs-on: ubuntu-latest',
      '  b:', '    needs: changes', "    if: needs.changes.outputs.b == 'true'", '    runs-on: ubuntu-latest',
      '  gated:',
    ].join('\n'));
  assert.equal(ciJobSkipReason(workflow, 'gated', ['src/x.ts']), null);
  assert.notEqual(ciJobSkipReason(workflow, 'gated', ['a/1.ts', 'src/x.ts']), null);
  checkWorkflow(workflow, 1);
});

test('#13321 readFilterGlobs derives prerequisite filter globs when measurement job has no own filter', () => {
  const mk = (perfGuard, buildGuard = "needs.changes.outputs.frontend == 'true'") => WORKFLOW(
    DEFAULT_FILTERS + "\n            rust:\n              - 'rust/**'",
    DEFAULT_STEPS,
  ).replace('    needs: changes', '    needs: [changes, build]')
    .replace("    if: needs.changes.outputs.frontend == 'true'", perfGuard ? `    if: ${perfGuard}` : '    needs-perf: true')
    .replace('    needs-perf: true\n', '')
    .replace('  gated:', `  build:\n    needs: changes\n    if: ${buildGuard}\n    runs-on: ubuntu-latest\n  perf-ratchet:`)
    + "  native-instructions:\n    needs: changes\n    if: needs.changes.outputs.rust == 'true'\n    runs-on: ubuntu-latest\n";

  assert.deepEqual(readFilterGlobs(mk(null)).perfGlobs, ['src/**', 'scripts/**', '.github/workflows/**']);
  assert.deepEqual(readFilterGlobs(mk("needs.changes.outputs.rust == 'true'")).perfGlobs, ['src/**', 'scripts/**', '.github/workflows/**', 'rust/**']);
  assert.deepEqual(
    readFilterGlobs(mk("always() && (needs.build.result == 'success' || needs.build.result == 'skipped') && needs.changes.outputs.rust == 'true'")).perfGlobs,
    ['rust/**'],
  );
  assert.throws(() => readFilterGlobs(mk(null, 'false')), /not path-gated/);
  assert.throws(() => readFilterGlobs(mk("always() && needs.build.result != 'skipped'", 'false')), /not path-gated/);

  // Optional opt prerequisite gated on docs must NOT leak docs when AND-combined with required build + rust.
  const andWithOpt = mk(
    "always() && needs.build.result == 'success' && (needs.opt.result == 'success' || needs.opt.result == 'skipped') && needs.changes.outputs.rust == 'true'",
  ).replace("            rust:\n              - 'rust/**'", "            docs:\n              - 'docs/**'\n            rust:\n              - 'rust/**'")
    .replace('    outputs: {', `    outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
    .replace('    needs: [changes, build]', '    needs: [changes, build, opt]')
    .replace('  perf-ratchet:', "  opt:\n    needs: changes\n    if: needs.changes.outputs.docs == 'true'\n    runs-on: ubuntu-latest\n  perf-ratchet:");
  assert.deepEqual(readFilterGlobs(andWithOpt).perfGlobs, ['src/**', 'scripts/**', '.github/workflows/**', 'rust/**']);

  // Exclusions (!= 'true') on an OR arm or optional filter must not break derivation.
  const excludedArm = andWithOpt
    .replace("if: needs.changes.outputs.frontend == 'true'", "if: needs.changes.outputs.frontend == 'true' || needs.changes.outputs.docs == 'true'")
    .replace("&& (needs.opt.result == 'success' || needs.opt.result == 'skipped') && needs.changes.outputs.rust == 'true'", "&& needs.changes.outputs.rust == 'true' && needs.changes.outputs.docs != 'true'")
    .replace('    needs: [changes, build, opt]', '    needs: [changes, build]');
  assert.deepEqual(readFilterGlobs(excludedArm).perfGlobs, ['src/**', 'scripts/**', '.github/workflows/**', 'rust/**']);

  // Prerequisites gated only via `!= 'true'` inverted through `needs.<dep>.result == 'skipped'` must still be derived.
  const invertedSkip = andWithOpt
    .replace("    if: needs.changes.outputs.frontend == 'true'", "    if: needs.changes.outputs.docs != 'true'")
    .replace('    needs: [changes, build, opt]', '    needs: [changes, build]')
    .replace(
      "always() && needs.build.result == 'success' && (needs.opt.result == 'success' || needs.opt.result == 'skipped') && needs.changes.outputs.rust == 'true'",
      "always() && (needs.build.result == 'skipped' || needs.changes.outputs.rust == 'true')",
    );
  assert.deepEqual(readFilterGlobs(invertedSkip).perfGlobs, ['docs/**', 'rust/**']);
  assert.deepEqual(readFilterGlobs(invertedSkip.replace(" || needs.changes.outputs.rust == 'true'", '')).perfGlobs, ['docs/**']);
});

test('#13321 skipped changes producer does not fold constant outputs to true on PR', () => {
  const base = WORKFLOW(DEFAULT_FILTERS + "\n            rust:\n              - 'docs/**'", DEFAULT_STEPS)
    .replace(/    outputs: .*/, `    outputs: {rust: 'true', frontend: '\${{ steps.filter.outputs.frontend }}'}`)
    .replace("needs.changes.outputs.frontend == 'true'", "always() && (needs.changes.outputs.rust == 'true' || github.event_name == 'push')");
  const skippedChanges = base.replace('  changes:', "  changes:\n    if: github.event_name == 'push'");
  checkWorkflow(skippedChanges, 1);
  assert.notEqual(ciJobSkipReason(skippedChanges, 'gated', ['src/covered/thing.ts']), null);
  const liveChanges = base.replace('  changes:', "  changes:\n    if: github.event_name != 'push' || vars.QUEUE_REF_CI == 'on'");
  checkWorkflow(liveChanges, 0);
  assert.equal(ciJobSkipReason(liveChanges, 'gated', ['src/covered/thing.ts']), null);
});

test('#13321 quoted strings containing changes-output syntax do not trigger validation failures', () => {
  const base = WORKFLOW(DEFAULT_FILTERS, DEFAULT_STEPS);
  const quoted = base.replace(
    "needs.changes.outputs.frontend == 'true'",
    "github.head_ref == 'needs.changes.outputs.missing' || github.head_ref == 'needs.changes.outputs' || needs.changes.outputs.frontend == 'true'",
  );
  checkWorkflow(quoted, 0);
  assert.equal(ciJobSkipReason(quoted, 'gated', ['src/covered/thing.ts']), null);
  checkWorkflow(base.replace("needs.changes.outputs.frontend == 'true'", "needs.changes.outputs.missing == 'true'"), 1);
});

test('#13321 disabled self-coverage job names the condition blocker rather than filter widening', () => {
  const disabled = WORKFLOW(DEFAULT_FILTERS, '      - run: node scripts/check-ci-path-coverage.mjs')
    .replace("if: needs.changes.outputs.frontend == 'true'", 'if: false');
  withTree({ workflow: disabled }, root => {
    const { status, out } = run(root);
    assert.equal(status, 1, out);
    assert.match(out, /is this check.s own config[\s\S]*blocked by gated’s condition[\s\S]*Enable that job/);
    assert.doesNotMatch(out, /Add .* to a filter/);
  });
});

test('#13321 mixed PR credits backup job own filter and ignores non-main branch backups', () => {
  const primary = WORKFLOW(
    DEFAULT_FILTERS + "\n            docs:\n              - 'docs/**'",
    '      - run: node scripts/gate.mjs',
  ).replace('outputs: {', `outputs: {docs: '\${{ steps.filter.outputs.docs }}', `)
    .replace("frontend == 'true'", "frontend == 'true' && needs.changes.outputs.docs != 'true'") +
    `\n  audit:\n    needs: changes\n    if: needs.changes.outputs.frontend == 'true'\n    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/check-ci-path-coverage.mjs\n`;
  const filterBackup = (glob) => `on:
  pull_request:
jobs:
  changes:
    outputs: {docs: '\${{ steps.filter.outputs.docs }}'}
    runs-on: ubuntu-latest
    steps:
      - uses: dorny/paths-filter@v4
        id: filter
        with:
          filters: |
            docs:
              - '${glob}'
  backup:
    needs: changes
    if: needs.changes.outputs.docs == 'true'
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`;
  const branchBackup = `on:
  pull_request:
    branches: [release]
    paths:
      - 'docs/**'
jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - run: node scripts/gate.mjs
`;
  withTree({ workflow: primary }, root => {
    writeFileSync(join(root, '.github/workflows/backup.yml'), filterBackup('docs/**'));
    assert.equal(run(root).status, 0);
    writeFileSync(join(root, '.github/workflows/backup.yml'), filterBackup('docs/sub/**'));
    assert.equal(run(root).status, 1);
    writeFileSync(join(root, '.github/workflows/backup.yml'), branchBackup);
    assert.equal(run(root).status, 1);
  });
});
