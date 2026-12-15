/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * judgeTscRun is check-doc-samples.mjs's reading of tsc's answer (#3200): a
 * snippet counts as checked only when `--listFiles` names it, diagnostics in
 * imported package sources are ignored, and snippet diagnostics map back to
 * the doc line. A failure exits the process, so every case runs in a child.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const MODULE = new URL('./doc-samples-verdict.mjs', import.meta.url).href;
const TMP = '/tmp/ifc-doc-samples-T';

const BLOCKS = [
  ['snippet-000.ts', { file: 'README.md', fenceIndex: 0, startLine: 10 }],
  ['snippet-001.ts', { file: 'docs/guide/a.md', fenceIndex: 2, startLine: 40 }],
];

/** Run judgeTscRun in a child so its process.exit can be observed. */
function judgeInChild(res) {
  const script = `
    import { judgeTscRun } from ${JSON.stringify(MODULE)};
    const byTmpName = new Map(${JSON.stringify(BLOCKS)});
    const confirmed = judgeTscRun({
      res: ${JSON.stringify(res)},
      tsc: '/x/tsc',
      tmp: ${JSON.stringify(TMP)},
      byTmpName,
      checkedCount: byTmpName.size,
    });
    console.log('confirmed=' + [...confirmed].sort().join(','));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  return { status: child.status, out: `${child.stdout}${child.stderr}` };
}

const listed = (...names) => names.map((n) => `${TMP}/${n}`).join('\n');

test('every listed snippet is confirmed; package-source errors and a non-zero status do not fail it', () => {
  const r = judgeInChild({
    status: 2,
    stdout: `${listed('snippet-000.ts', 'snippet-001.ts')}\npackages/renderer/src/gpu.ts(3,1): error TS2304: Cannot find name 'GPUDevice'.\n`,
    stderr: '',
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^confirmed=snippet-000\.ts,snippet-001\.ts$/m);
});

test('a snippet diagnostic is reported against its doc line and fence', () => {
  const r = judgeInChild({
    status: 2,
    stdout: `${listed('snippet-000.ts', 'snippet-001.ts')}\n${TMP}/snippet-001.ts(3,5): error TS2345: Argument of type 'string' is not assignable.\n`,
    stderr: '',
  });
  assert.equal(r.status, 1);
  assert.match(r.out, /Doc code samples failed to typecheck \(1 error\)/);
  assert.match(r.out, /docs\/guide\/a\.md:42 \(fence #2\)/);
});

test('a snippet tsc never listed fails the run', () => {
  const r = judgeInChild({ status: 0, stdout: listed('snippet-000.ts'), stderr: '' });
  assert.equal(r.status, 1);
  assert.match(r.out, /confirmed only 1 of 2 snippets/);
  assert.match(r.out, /never compiled: docs\/guide\/a\.md:40 \(fence #2\)/);
});

test('a compiler that could not be spawned or was killed fails the run', () => {
  const spawnFailed = judgeInChild({ error: { message: 'spawn /x/tsc ENOENT' }, status: null, stdout: '', stderr: '' });
  assert.equal(spawnFailed.status, 1);
  assert.match(spawnFailed.out, /could not be RUN: spawn \/x\/tsc ENOENT/);

  const killed = judgeInChild({ signal: 'SIGKILL', status: null, stdout: listed('snippet-000.ts'), stderr: '' });
  assert.equal(killed.status, 1);
  assert.match(killed.out, /KILLED by SIGKILL/);
});

test('an invocation error or a support-file error fails the run before any snippet verdict', () => {
  const config = judgeInChild({ status: 1, stdout: 'error TS18003: No inputs were found in config file.\n', stderr: '' });
  assert.equal(config.status, 1);
  assert.match(config.out, /could not be CONFIGURED \(tsc exited 1\)/);
  assert.match(config.out, /none of the 2 snippets was typechecked/);

  const support = judgeInChild({
    status: 2,
    stdout: `${listed('snippet-000.ts', 'snippet-001.ts')}\n${TMP}/doc-samples-globals.d.ts(1,1): error TS1005: ';' expected.\n`,
    stderr: '',
  });
  assert.equal(support.status, 1);
  assert.match(support.out, /harness is misconfigured/);
});
