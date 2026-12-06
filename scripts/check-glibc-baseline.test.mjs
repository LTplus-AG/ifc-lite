/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * check-glibc-baseline.sh against a stub `readelf` on PATH (#12658), so the
 * cases run without real binaries and on any host. The stub's output is
 * shaped like `readelf --version-info` / `--dyn-syms` on a linux-gnu build.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), 'check-glibc-baseline.sh');

/** Run the gate with a readelf stub that reports `needs` as version needs. */
function runGate(needs, baseline = '2.35') {
  const dir = mkdtempSync(join(tmpdir(), 'glibc-gate-'));
  try {
    const versionInfo = needs.map((v, i) => `  0x00${i}0: Name: ${v}  Flags: none  Version: ${i + 2}`).join('\n');
    const dynSyms = needs
      .map((v, i) => `   ${i + 1}: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND sym_${i}@${v} (${i + 2})`)
      .join('\n');
    writeFileSync(join(dir, 'version-info.txt'), `Version needs section '.gnu.version_r':\n${versionInfo}\n`);
    writeFileSync(join(dir, 'dyn-syms.txt'), `Symbol table '.dynsym':\n${dynSyms}\n`);
    const stub = join(dir, 'readelf');
    writeFileSync(
      stub,
      `#!/usr/bin/env bash\ncase "$1" in\n  --version-info) cat "${dir}/version-info.txt" ;;\n  --dyn-syms) cat "${dir}/dyn-syms.txt" ;;\n  *) exit 9 ;;\nesac\n`,
    );
    chmodSync(stub, 0o755);
    return spawnSync('bash', [GATE, 'ifc-lite-server', baseline], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('passes when the highest need equals the baseline', () => {
  const r = runGate(['GLIBC_2.2.5', 'GLIBC_2.34', 'GLIBC_2.35']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /needs GLIBC up to 2\.35 \(baseline 2\.35\)/);
});

test('compares versions numerically, not as strings', () => {
  // 2.4 < 2.17 numerically but sorts after it as a string.
  const r = runGate(['GLIBC_2.4', 'GLIBC_2.17']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /up to 2\.17/);
});

test('fails above the baseline and names only the offending symbols', () => {
  const r = runGate(['GLIBC_2.34', 'GLIBC_2.38']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /requires GLIBC_2\.38, above the GLIBC_2\.35 baseline/);
  assert.match(r.stderr, /sym_1@GLIBC_2\.38/);
  assert.doesNotMatch(r.stderr, /sym_0@GLIBC_2\.34/);
});

test('fails on a GLIBC_ABI_* tag newer than the baseline', () => {
  const r = runGate(['GLIBC_2.34', 'GLIBC_ABI_DT_RELR']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GLIBC_ABI_DT_RELR \(glibc 2\.36\), above the GLIBC_2\.35 baseline/);
});

test('passes a GLIBC_ABI_* tag the baseline provides', () => {
  const r = runGate(['GLIBC_2.34', 'GLIBC_ABI_DT_RELR'], '2.36');
  assert.equal(r.status, 0, r.stderr);
});

test('fails on a GLIBC_ABI_* tag it cannot date', () => {
  const r = runGate(['GLIBC_2.34', 'GLIBC_ABI_SOMETHING_NEW'], '2.99');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GLIBC_ABI_SOMETHING_NEW, which this gate cannot date/);
});

test('reports numbered and ABI offenders together', () => {
  const r = runGate(['GLIBC_2.38', 'GLIBC_ABI_DT_RELR']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sym_0@GLIBC_2\.38/);
  assert.match(r.stderr, /GLIBC_ABI_DT_RELR/);
});

test('fails closed when the binary needs no GLIBC version at all', () => {
  const r = runGate([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /requires no GLIBC symbol version/);
});
