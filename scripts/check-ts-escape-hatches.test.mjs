/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #12211: real source snippets, and CLI runs over committed temporary git trees.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isScanned, scanSource } from './lib/ts-escape-hatches.mjs';

const cli = fileURLToPath(new URL('./check-ts-escape-hatches.mjs', import.meta.url));
const sourcePath = 'packages/example/src/example.ts';
const scan = (text, path = sourcePath) => scanSource(text, { path }).counts;

test('#12211 `as any` is banned; every other written `any` is ratcheted', () => {
  const counts = scan(`
    const a = value as any;
    const b = <any>value;
    const p = value as (any);
    const c = value as any[];
    function f(x: any): Record<string, any> { return x; }
    // value as any, in a comment
    const s = 'value as any: any';
  `);
  assert.equal(counts['as-any'], 3);
  assert.equal(counts['any-type'], 3);
});

test('#12211 @ts-ignore and @ts-nocheck count only where TypeScript reads them; @ts-expect-error is allowed', () => {
  const counts = scan(`// @ts-nocheck
    // @ts-ignore
    const a = 1;
    /* @ts-ignore */ const b = 2;
    /* see below
       @ts-ignore */ const c = 3;
    /**
     * @ts-ignore is not read from a block comment's earlier lines
     */
    const d = 4;
    // @ts-expect-error upstream typings miss this overload
    const e = 5;
    // see the @ts-ignore rule in AGENTS.md
    const f = '// @ts-ignore';
    function g() {
      // @ts-nocheck is a pragma only before the first token
    }
  `);
  assert.equal(counts['ts-ignore'], 4);
  // The pragma is case-insensitive and takes a trailing reason; a lookalike name is not it.
  for (const [header, expected] of [['// @ts-NoCheck', 1], ['// @ts-nocheck: legacy', 1], ['// licence\n// @ts-nocheck', 1],
    ['// @ts-nocheck-foo', 0], ['/* @ts-nocheck */', 0]]) {
    assert.equal(scan(`${header}\nexport const n = 1;`)['ts-ignore'], expected, header);
  }
  // JSX text is not a comment, even when it reads like one.
  assert.equal(scan('const el = <pre>// @ts-ignore</pre>;\nconst t = `/* @ts-ignore */`;', 'apps/viewer/src/a.tsx')['ts-ignore'], 0);
});

test('#12211 a double cast through unknown counts once, in every spelling', () => {
  const counts = scan(`
    const a = value as unknown as Foo;
    const b = (value as unknown) as Foo;
    const p = value as (unknown) as Foo;
    const c = <Foo><unknown>value;
    const d = value as unknown;
  `);
  assert.equal(counts['as-unknown-as'], 4);
});

test('#12211 empty and comment-only catch blocks count; a swallow-ok reason sanctions one', () => {
  const counts = scan(`
    try { a(); } catch {}
    try { a(); } catch (error) { /* ignore */ }
    try { a(); } catch {
      // best effort
    }
    try { a(); } catch (error) { console.warn(error); }
    try { a(); } catch {
      // swallow-ok: storage is blocked in private mode
    }
    try { a(); } catch { /* swallow-ok: */ }
    try { a(); } catch { // swallow-ok:
    }
    try { a(); } catch { ; }
    try { a(); } catch { {} }
    try { a(); } catch { /// swallow-ok: triple slash
    }
    try { a(); } catch { /** swallow-ok: doc style */ }
    try { a(); } catch {
      /*
       * swallow-ok: multi-line block
       */
    }
  `);
  assert.equal(counts['catch-swallow'], 7);
});

test('#12211 promise handlers that drop the rejection count; named and working handlers do not', () => {
  const counts = scan(`
    p.catch(() => {});
    p.catch(() => undefined);
    p.catch((_error) => null);
    p.catch(function () {});
    p.catch(() => void 0);
    p.catch(() => void undefined);
    p.catch(() => void true);
    p.catch(() => void 'x');
    p.catch(() => void 0n);
    p.catch(() => void -1);
    p.catch(() => void this);
    p.catch(() => void log(error));
    p.catch(() => undefined /* swallow-ok: after the body, still inside the call */);
    p.catch(() => void '// swallow-ok: a string is not a comment');
    p['catch'](() => {});
    p.catch(() => { /* gone */ });
    p.catch(log);
    p.catch((error) => { log(error); });
    p.catch(() => {
      // swallow-ok: awaited again below, where the rejection surfaces
    });
    p.catch(() => /* swallow-ok: probe only */ undefined);
  `);
  assert.equal(counts['promise-swallow'], 14);
});

test('#12211 TSX parses as JSX, and files with no candidate word are skipped', () => {
  const counts = scan('const el = <div onClick={() => { try { go(); } catch {} }}>{(x as any).y}</div>;', 'apps/viewer/src/a.tsx');
  assert.equal(counts['catch-swallow'], 1);
  assert.equal(counts['as-any'], 1);
  assert.deepEqual(scanSource('export const n = 1;', { path: sourcePath }).sites, []);
});

test('#12211 scope is production TypeScript only', () => {
  for (const path of ['apps/viewer/src/a.ts', 'packages/x/src/b.tsx', 'packages/x/src/c.mts']) assert.ok(isScanned(path), path);
  for (const path of ['packages/x/src/a.test.ts', 'packages/x/src/a.spec.tsx', 'packages/x/src/a.test.mts', 'packages/x/src/a.d.ts',
    'packages/x/test/a.ts', 'apps/viewer/src/test/a.ts', 'packages/x/src/__tests__/a.ts', 'packages/x/src/__test__/a.ts',
    'packages/x/test-support/a.ts', 'packages/x/src/__fixtures__/a.ts', 'packages/x/fixtures/a.ts',
    'packages/x/src/generated/a.ts', 'packages/wasm/pkg/a.ts', 'packages/x/dist/a.ts', 'packages/x/src/a.js']) {
    assert.ok(!isScanned(path), path);
  }
});

function tree(t, source, branch = 'main') {
  const root = mkdtempSync(join(tmpdir(), 'ts-escape-hatches-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = () => {
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'fixture'], { cwd: root });
  };
  mkdirSync(join(root, 'scripts'));
  execFileSync('git', ['init', '--quiet', `--initial-branch=${branch}`], { cwd: root });
  write(sourcePath, source);
  commit();
  const childEnv = { ...process.env };
  delete childEnv.CI;
  const run = (...args) => spawnSync(process.execPath, [cli, '--root', root, ...args], { encoding: 'utf8', env: childEnv });
  return { root, write, run, baselinePath: join(root, 'scripts/ts-escape-hatch-baseline.json') };
}

const twoCasts = 'const a = x as unknown as A;\nconst b = y as unknown as B;\n';

// Each CLI run pays a TypeScript import (~1.7s) and has its own temp tree, so they run concurrently.
describe('#12211 CLI', { concurrency: true }, () => {
  test('#12211 a rise fails and names the fix; a fall passes and asks to lock it in', (t) => {
    const { write, run, baselinePath } = tree(t, twoCasts);
    assert.equal(run('--update').status, 0);
    assert.equal(JSON.parse(readFileSync(baselinePath, 'utf8')).totals['as-unknown-as'], 2);
    assert.equal(run().status, 0);

    write(sourcePath, `${twoCasts}const c = z as unknown as C;\n`);
    const rose = run();
    assert.equal(rose.status, 1);
    assert.match(rose.stderr, /as-unknown-as: baseline 2, current 3 \(\+1\)\. Fix: narrow with a type guard/);
    // The fixture's branch is main, so the merge base is HEAD and the uncommitted edit is "this change".
    assert.match(rose.stderr, /sites in files where it rose since refs\/heads\/main \([0-9a-f]{9}\):\n  packages\/example\/src\/example\.ts:1\n  packages\/example\/src\/example\.ts:2\n  packages\/example\/src\/example\.ts:3\n/);
    assert.equal(run('--update').status, 1, '--update alone must not raise a total');
    assert.equal(run('--update', '--allow-increase').status, 0);
    assert.equal(JSON.parse(readFileSync(baselinePath, 'utf8')).totals['as-unknown-as'], 3);

    write(sourcePath, 'export const none = 1;\n');
    const fell = run();
    assert.equal(fell.status, 0, fell.stderr);
    assert.match(fell.stdout, /as-unknown-as went down by 3; lock it in with `pnpm ts-escape-hatches:update`/);
  });

  test('#12211 a banned form fails with its site even under --update --allow-increase', (t) => {
    const { write, run } = tree(t, 'export const n = 1;\n');
    assert.equal(run('--update').status, 0);
    write(sourcePath, 'export const n = 1;\n// @ts-ignore\nexport const m = (n as any).x;\n');
    for (const args of [[], ['--update', '--allow-increase']]) {
      const result = run(...args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /as-any is banned \(1 found\): narrow with a type guard/);
      assert.match(result.stderr, /packages\/example\/src\/example\.ts:3/);
      assert.match(result.stderr, /ts-ignore is banned \(1 found\): fix the type error or add a `\.d\.ts`/);
    }
  });

  test('#12211 a swallowing catch fails with the log-or-rethrow fix, and swallow-ok clears it', (t) => {
    const { write, run } = tree(t, 'export const n = 1;\n', 'trunk');
    assert.equal(run('--update').status, 0);
    write(sourcePath, 'try { go(); } catch { /* fine */ }\npromise.catch(() => {});\n');
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /catch-swallow: baseline 0, current 1 \(\+1\)\. Fix: log or rethrow the error/);
    assert.match(result.stderr, /promise-swallow: baseline 0, current 1 \(\+1\)\. Fix: log or rethrow in the handler/);
    // No main to diff against: fall back to the files holding the most.
    assert.match(result.stderr, /\(no merge base with .*\) files with the most:\n  1\tpackages\/example\/src\/example\.ts/);
    write(sourcePath, 'try { go(); } catch { /* swallow-ok: fine */ }\npromise.catch(() => { /* swallow-ok: awaited below */ });\n');
    assert.equal(run().status, 0);
  });

  test('#12211 an untracked file is scanned and a deleted, unstaged one is skipped', (t) => {
    const { write, run, root } = tree(t, 'export const n = 1;\n');
    assert.equal(run('--update').status, 0);
    rmSync(join(root, sourcePath));
    write('packages/example/src/new.ts', 'export const m = (1 as unknown) as any;\n');
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /as-any is banned \(1 found\)[^\n]*\n  packages\/example\/src\/new\.ts:1/);
  });

  test('#12211 a category missing from the baseline is allowed zero; a stale extra one reads as a fall', (t) => {
    const { run, baselinePath } = tree(t, 'try { go(); } catch {}\n');
    writeFileSync(baselinePath, JSON.stringify({ version: 1, totals: { 'as-unknown-as': 0, retired: 2 } }));
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /catch-swallow: baseline 0, current 1 \(\+1\)/);
    assert.match(result.stdout, /retired went down by 2/);
  });
});
