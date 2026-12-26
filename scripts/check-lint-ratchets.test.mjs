#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression harness for scripts/check-lint-ratchets.mjs (#5607, #12212, #12220) and
 * the comparison under it, scripts/lib/count-ratchet.mjs.
 *
 * Black-box only: the CLI (real oxlint, the per-file baseline, the
 * rise-fails / fall-is-reported ratchet) runs with `spawnSync` against a
 * synthetic tree in a temp dir, the same method check-i18n-literals.test.mjs
 * uses, so nothing here reads the checker's own source. The comparison is
 * covered through it (a raised row, a key new to the baseline, a lowered
 * row, a row gone to zero) rather than imported: this file must still LOAD
 * with the gate reverted, so that the revert oracle sees its assertions go
 * red instead of a module that never loaded.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS } from './check-lint-ran.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = join(ROOT, 'scripts', 'check-lint-ratchets.mjs');

// ── CLI, against a synthetic tree ─────────────────────────────────────

/** A clickable div with no role and no key handler: two jsx-a11y warnings
 *  (click-events-have-key-events + no-static-element-interactions). */
const CLICKABLE_DIV = '<div onClick={() => go()}>x</div>';
const WARNINGS_PER_DIV = 2;

function component(divs) {
  return `export function C({ go }: { go: () => void }) {\n  return (\n    <section>\n${
    Array.from({ length: divs }, () => `      ${CLICKABLE_DIV}\n`).join('')
  }    </section>\n  );\n}\n`;
}

/** A root with every lint target the checker requires, its own config, one
 *  component with `divs` clickable divs, and a viewer with one effect. */
function makeTree(divs) {
  const root = mkdtempSync(join(tmpdir(), 'lint-ratchets-'));
  for (const { dir } of TARGETS) mkdirSync(join(root, dir), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify({
    plugins: ['jsx-a11y', 'react'], categories: {}, rules: { 'react/exhaustive-deps': 'warn', 'react/set-state-in-effect': 'warn' },
  }));
  writeComponent(root, divs);
  writeViewer(root, 'Panel.tsx', effects(1));
  // A non-a11y warning the ratchet must NOT count.
  writeFileSync(join(root, 'packages', 'unused.ts'), 'const unused = 1;\n');
  return root;
}

function writeComponent(root, divs, name = 'Widget') {
  mkdirSync(join(root, 'apps', 'ui'), { recursive: true });
  writeFileSync(join(root, 'apps', 'ui', `${name}.tsx`), component(divs));
}

/** A component with `n` effects, each with a complete dependency array. */
function effects(n) {
  return `import { useEffect } from 'react';\nexport function P({ a }: { a: number }) {\n${
    '  useEffect(() => { console.log(a); }, [a]);\n'.repeat(n)
  }  return null;\n}\n`;
}

/** A hook whose dependency array omits `a`: one exhaustive-deps warning. */
const MISSING_DEP = `import { useMemo } from 'react';\nexport function M({ a }: { a: number }) {\n  return useMemo(() => a * 2, []);\n}\n`;

/** An effect that resets state when a prop changes: one set-state-in-effect warning. */
const RESET_IN_EFFECT = `import { useEffect, useState } from 'react';\nexport function R({ id }: { id: number }) {\n  const [open, setOpen] = useState(false);\n  useEffect(() => {\n    setOpen(false);\n  }, [id]);\n  return open ? id : null;\n}\n`;

function writeViewer(root, rel, source) {
  const path = join(root, 'apps', 'viewer', 'src', rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

function run(root, ...flags) {
  // No gate at all must fail as an assertion here, never as the loader's own
  // module-not-found text echoed into an assertion message below.
  assert.ok(existsSync(CHECKER), 'scripts/check-lint-ratchets.mjs does not exist, so nothing ratchets lint debt');
  return spawnSync(process.execPath, [CHECKER, '--root', root, ...flags], { encoding: 'utf8' });
}

function baselineOf(root, name = 'jsx-a11y-baseline.json') {
  return JSON.parse(readFileSync(join(root, 'scripts', name), 'utf8'));
}

function withTree(divs, fn) {
  const root = makeTree(divs);
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('no baseline fails and names the command that records one', () => {
  withTree(1, (root) => {
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no baseline/);
    assert.match(r.stderr, /--update/);
  });
});

test('--update refuses to raise without --allow-raise, and records per-file counts with it', () => {
  withTree(1, (root) => {
    const refused = run(root, '--update');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing to raise/);

    const seeded = run(root, '--update', '--allow-raise');
    assert.equal(seeded.status, 0, seeded.stderr);
    // Only jsx-a11y diagnostics are counted: packages/unused.ts carries a
    // no-unused-vars warning and gets no row.
    assert.deepEqual(baselineOf(root), { 'apps/ui/Widget.tsx': WARNINGS_PER_DIV });
    assert.equal(run(root).status, 0);
  });
});

test('an INCREASE in a file fails and names the file', () => {
  withTree(1, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    writeComponent(root, 2);
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`apps/ui/Widget\\.tsx: ${2 * WARNINGS_PER_DIV} \\(baseline ${WARNINGS_PER_DIV}, \\+${WARNINGS_PER_DIV}\\)`));
  });
});

test('a file NEW to the baseline is allowed zero warnings', () => {
  withTree(1, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    writeComponent(root, 1, 'Fresh');
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`apps/ui/Fresh\\.tsx: ${WARNINGS_PER_DIV} \\(baseline 0, \\+${WARNINGS_PER_DIV}\\)`));
  });
});

test('a DECREASE passes, is reported, and --update lowers the row without --allow-raise', () => {
  withTree(2, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    writeComponent(root, 1);
    // Unrecorded, the decrease passes (a stale row must not turn main red
    // when a concurrent PR fixes warnings) and says how to tighten.
    const stale = run(root);
    assert.equal(stale.status, 0, stale.stderr);
    assert.match(stale.stdout, new RegExp(`jsx-a11y: apps/ui/Widget\\.tsx: ${WARNINGS_PER_DIV}, baseline ${2 * WARNINGS_PER_DIV}; lower the baseline`));

    const lowered = run(root, '--update');
    assert.equal(lowered.status, 0, lowered.stderr);
    assert.deepEqual(baselineOf(root), { 'apps/ui/Widget.tsx': WARNINGS_PER_DIV });
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OK/);
  });
});

test('a file fixed to zero drops its row', () => {
  withTree(1, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    writeComponent(root, 0);
    const stale = run(root);
    assert.equal(stale.status, 0, stale.stderr);
    assert.match(stale.stdout, /jsx-a11y: apps\/ui\/Widget\.tsx: 0, baseline \d+; lower the baseline/);
    assert.equal(run(root, '--update').status, 0);
    assert.deepEqual(baselineOf(root), {});
    assert.equal(run(root).status, 0);
  });
});

test('zero files linted fails closed rather than certifying an empty tree', () => {
  withTree(1, (root) => {
    // Every target exists but holds nothing oxlint would lint.
    for (const { dir } of TARGETS) rmSync(join(root, dir), { recursive: true, force: true });
    for (const { dir } of TARGETS) mkdirSync(join(root, dir), { recursive: true });
    const r = run(root, '--update', '--allow-raise');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /0 file\(s\) linted; exiting 0 would certify a tree nobody looked at/);
  });
});

test('a report that does not parse fails closed', () => {
  withTree(1, (root) => {
    // A config oxlint rejects: it prints an error, not a JSON report.
    writeFileSync(join(root, '.oxlintrc.json'), '{ this is not json');
    const r = run(root, '--update', '--allow-raise');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /oxlint's JSON report did not parse/);
  });
});

test('a missing lint target fails closed rather than going unmeasured', () => {
  withTree(1, (root) => {
    rmSync(join(root, 'examples'), { recursive: true, force: true });
    const r = run(root, '--update', '--allow-raise');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /lint target\(s\) missing/);
  });
});

test('a new exhaustive-deps warning fails, names the file, and says how to fix it', () => {
  withTree(0, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    assert.deepEqual(baselineOf(root, 'exhaustive-deps-baseline.json'), {});
    writeFileSync(join(root, 'apps', 'ui', 'Memo.tsx'), MISSING_DEP);
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /react-hooks\(exhaustive-deps\) warnings increased/);
    assert.match(r.stderr, /apps\/ui\/Memo\.tsx: 1 \(baseline 0, \+1\)/);
    assert.match(r.stderr, /deriving state/);
    assert.match(r.stderr, /A moved or renamed file keeps its old row/);
  });
});

test('the exhaustive-deps directive this repo uses suppresses the warning', () => {
  withTree(0, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    writeFileSync(join(root, 'apps', 'ui', 'Memo.tsx'), MISSING_DEP.replace(
      '  return useMemo', '  // eslint-disable-next-line react-hooks/exhaustive-deps -- fixture\n  return useMemo'));
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
  });
});

test('a new set-state-in-effect warning fails, says how to fix it, and its directive suppresses it (#12220)', () => {
  withTree(0, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    assert.deepEqual(baselineOf(root, 'set-state-in-effect-baseline.json'), {});
    const file = join(root, 'apps', 'ui', 'Reset.tsx');
    writeFileSync(file, RESET_IN_EFFECT);
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /react\(set-state-in-effect\) warnings increased/);
    assert.match(r.stderr, /apps\/ui\/Reset\.tsx: 1 \(baseline 0, \+1\)/);
    assert.match(r.stderr, /`key` on the component/);
    assert.match(r.stderr, /A moved or renamed file keeps its old row/);

    writeFileSync(file, RESET_IN_EFFECT.replace(
      '    setOpen(false);', '    // eslint-disable-next-line react/set-state-in-effect -- fixture\n    setOpen(false);'));
    const suppressed = run(root);
    assert.equal(suppressed.status, 0, suppressed.stderr);
  });
});

test('one more useEffect in viewer production code fails and points away from effects', () => {
  withTree(0, (root) => {
    assert.equal(run(root, '--update', '--allow-raise').status, 0);
    assert.deepEqual(baselineOf(root, 'viewer-use-effect-baseline.json'), { 'apps/viewer/src': 1 });
    // Not counted: tests, test helpers, declaration files, and the word in a comment or string.
    writeViewer(root, 'Panel.test.tsx', effects(3));
    writeViewer(root, 'test/helper.tsx', effects(3));
    writeViewer(root, 'notes.ts', '// useEffect(() => {}, []);\nexport const s = "useEffect(";\n');
    const quiet = run(root);
    assert.equal(quiet.status, 0, quiet.stderr);

    writeViewer(root, 'deep/Other.tsx', effects(1).replace('useEffect(() =>', 'React.useEffect(() =>'));
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /useEffect calls in apps\/viewer\/src production code increased/);
    assert.match(r.stderr, /apps\/viewer\/src: 2 \(baseline 1, \+1\)/);
    assert.match(r.stderr, /useViewerStore\(selector\)/);
    assert.match(r.stderr, /mutation-view-store-binding\.ts/);
    // One total row: moving a file cannot change it, so no moved-file hint.
    assert.doesNotMatch(r.stderr, /moved or renamed/);
  });
});

test('a missing viewer source tree fails closed rather than counting zero effects', () => {
  withTree(0, (root) => {
    rmSync(join(root, 'apps', 'viewer'), { recursive: true, force: true });
    const r = run(root, '--update', '--allow-raise');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /apps\/viewer\/src is missing/);
  });
});

test('--allow-raise without --update is rejected', () => {
  withTree(1, (root) => {
    const r = run(root, '--allow-raise');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /only means something with --update/);
  });
});

test('standalone check-lint-ratchets invokes workspace oxlint directly without spawning pnpm', () => {
  withTree(1, (root) => {
    const trapDir = mkdtempSync(join(tmpdir(), 'ratchets-pnpm-trap-'));
    try {
      const trapPnpm = join(trapDir, 'pnpm');
      writeFileSync(trapPnpm, '#!/usr/bin/env node\nconsole.error("UNEXPECTED_PNPM_INVOCATION");\nprocess.exit(99);\n');
      chmodSync(trapPnpm, 0o755);
      const env = { ...process.env, PATH: `${trapDir}:${process.env.PATH}` };
      const seeded = spawnSync(process.execPath, [CHECKER, '--root', root, '--update', '--allow-raise'], {
        encoding: 'utf8',
        env,
      });
      assert.equal(seeded.status, 0, seeded.stderr);
      assert.doesNotMatch(seeded.stderr, /UNEXPECTED_PNPM_INVOCATION/);

      const checked = spawnSync(process.execPath, [CHECKER, '--root', root], { encoding: 'utf8', env });
      assert.equal(checked.status, 0, checked.stderr);
      assert.doesNotMatch(checked.stderr, /UNEXPECTED_PNPM_INVOCATION/);
    } finally {
      rmSync(trapDir, { recursive: true, force: true });
    }
  });
});
