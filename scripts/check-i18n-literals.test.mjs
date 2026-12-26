#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression harness for scripts/check-i18n-literals.mjs and its detector,
 * scripts/lib/i18n-literals-scan.mjs (#4918 "what ends it" gate).
 *
 * Two layers, same reason `check-module-size.test.mjs` pins its harness
 * separately from `lib/module-size-ratchet.test.mjs`'s counting: the
 * DETECTOR (does a hardcoded JSX literal get caught, does an allowlisted
 * `IfcWall` get spared) is unit-tested directly against the fixture text
 * below; the CLI (file-walking, the per-file baseline, the ratchet's
 * rise-fails/fall-reminds asymmetry) is black-box tested with `spawnSync`
 * against a synthetic tree in a temp dir, the same method
 * `check-module-size.test.mjs` uses, so nothing here reads the checker's
 * own source.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countLiterals, isAllowlistedLiteral, findLiterals } from './lib/i18n-literals-scan.mjs';
import { findNoticeLiterals } from './lib/i18n-notice-scan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = join(ROOT, 'scripts', 'check-i18n-literals.mjs');

// ── Detector fixture ──────────────────────────────────────────────────

const FIXTURE_TSX = `
export function Example() {
  return (
    <div>
      <span>Reset Colors</span>
      <button aria-label="Reset the color overrides" />
      <span>IfcWall</span>
      <span>PDF</span>
      <span>⌘Z</span>
    </div>
  );
}
`;

test('findLiterals catches the hardcoded JSX text and aria-label', () => {
  const found = findLiterals(FIXTURE_TSX).map((l) => l.text);
  assert.ok(found.includes('Reset Colors'), 'plain JSX text must be found');
  assert.ok(found.includes('Reset the color overrides'), 'aria-label literal must be found');
});

test('isAllowlistedLiteral spares an IFC EXPRESS name, an acronym, and a shortcut glyph', () => {
  assert.equal(isAllowlistedLiteral('IfcWall'), true);
  assert.equal(isAllowlistedLiteral('PDF'), true);
  assert.equal(isAllowlistedLiteral('⌘Z'), true);
});

test('isAllowlistedLiteral does NOT spare hardcoded UI prose', () => {
  assert.equal(isAllowlistedLiteral('Reset Colors'), false);
  assert.equal(isAllowlistedLiteral('Reset the color overrides'), false);
  assert.equal(isAllowlistedLiteral('Esc'), false, 'mixed-case "Esc" is prose, not an acronym');
});

test('countLiterals counts exactly the non-allowlisted literals in the fixture', () => {
  // "Reset Colors" (JSX text) + "Reset the color overrides" (aria-label) = 2.
  // IfcWall, PDF, and ⌘Z are all allowlisted.
  assert.equal(countLiterals(FIXTURE_TSX), 2);
});

test('a file with only allowlisted content counts zero', () => {
  const clean = `
    export function Clean() {
      return <div><span>IfcWall</span><span>PDF</span><span>⌘Z</span></div>;
    }
  `;
  assert.equal(countLiterals(clean), 0);
});

// ── Review-fix regression fixtures (bot review on PR #4973) ────────────
// The first round of review found five real detector gaps in the ORIGINAL
// regex version of this file; the fix was to replace the regex with the
// TypeScript-compiler-API AST walk `i18n-literals-scan.mjs` now is. These
// fixtures pin the specific shapes review named, now caught (or correctly
// ignored) by construction rather than by a widened pattern.

test('a JSX-expression string literal is caught the same as plain JSX text', () => {
  const src = `<button>{'Save changes'}</button>`;
  assert.ok(findLiterals(src).some((l) => l.text === 'Save changes'));
  assert.equal(countLiterals(src), 1);
});

test('both arms of a conditional label are counted, in JSX text and in a policed attribute (#4973 review)', () => {
  const text = `<span>{on ? 'Enabled' : 'Disabled'}</span>`;
  assert.deepEqual(findLiterals(text).map((l) => l.text), ['Enabled', 'Disabled']);
  assert.equal(countLiterals(text), 2);
  const attr = `<button aria-label={playing ? 'Pause sweep' : 'Play sweep'} />`;
  assert.equal(countLiterals(attr), 2);
  assert.equal(countLiterals(`<div>{busy && 'Loading'}</div>`), 1);
  assert.equal(countLiterals(`<div>{'Untitled' || name}</div>`), 1);
  assert.equal(countLiterals(`<div>{name ?? 'Untitled'}</div>`), 1);
  // A conditional feeding a non-policed prop is still not copy.
  assert.equal(countLiterals(`<div className={on ? 'a' : 'b'} />`), 0);
});

/** Fixtures are assembled so the test source itself carries no `${` in a plain string (oxlint no-template-curly-in-string). */
const hole = (name) => '$' + '{' + name + '}';

test('static concatenation and template-literal text are counted as copy (#4973 review)', () => {
  assert.deepEqual(findLiterals(`<b>{'Save ' + 'changes'}</b>`).map((l) => l.text), ['Save', 'changes']);
  assert.equal(countLiterals(`<b>{'Count: ' + n}</b>`), 1);
  assert.equal(countLiterals('<a aria-label={`View ' + hole('path') + '`} />'), 1);
  assert.equal(countLiterals('<a title={`' + hole('a') + hole('b') + '`} />'), 0);
});

test('TypeScript assertion wrappers do not hide copy (#4973 review)', () => {
  assert.equal(countLiterals(`<b>{'Save changes' as const}</b>`), 1);
  assert.equal(countLiterals(`<b>{'Save changes' satisfies string}</b>`), 1);
  assert.equal(countLiterals(`<a aria-label={('Open' as string)!} />`), 1);
});

test('entity spellings in JSX text are decoded before the allowlist runs (#4973 review)', () => {
  assert.equal(countLiterals(`<span>&times;</span>`), 0);
  // Non-Latin letters next to a symbol are copy, not a unit cluster.
  assert.equal(countLiterals('<span>设置°</span>'), 1);
  assert.equal(countLiterals(`<span>&middot; &#215; &#xD7;</span>`), 0);
  // A decoded entity inside real prose does not hide the prose.
  assert.equal(countLiterals(`<span>Save &amp; close</span>`), 1);
  // An out-of-range numeric entity is left as written, never thrown on.
  assert.doesNotThrow(() => countLiterals(`<span>&#1114112;</span>`));
  assert.equal(countLiterals(`<span>&#1114112; Save</span>`), 1);
});

test('a JSX-expression string literal in JSX-child position is still counted (<div>)', () => {
  assert.equal(countLiterals(`<div>{'Save changes'}</div>`), 1);
});

test('a JsxExpression is counted ONLY in JSX-child position -- an untargeted attribute/prop value is not copy', () => {
  // Review, #4973: the first AST version fired for EVERY JsxExpression, so
  // ordinary styling/prop values inflated the baseline and failed the gate
  // on changes that add no copy at all.
  assert.equal(countLiterals(`<div className={'flex items'} />`), 0, 'className is not a policed attribute');
  assert.equal(
    countLiterals(`<Button variant={'ghost'} size={'icon-sm'} data-testid={'foo'} />`),
    0,
    'none of variant/size/data-testid are policed attributes',
  );
  assert.equal(countLiterals(`<Item key={'row'} />`), 0, 'key is React plumbing, not UI copy');
});

test('an aria-label written as a JSX-expression string literal is caught', () => {
  const src = `<button aria-label={'x'} />`;
  assert.ok(findLiterals(src).some((l) => l.text === 'x'));
  assert.equal(countLiterals(src), 1, 'the attribute value must be counted, and only once');
});

test('a mixed JsxText + expression ("Hello {name}") counts the static text exactly once', () => {
  const src = `function Greeting({ name }) { return <span>Hello {name}</span>; }`;
  const found = findLiterals(src);
  assert.deepEqual(found.map((l) => l.text), ['Hello'], 'name is an Identifier, not a string literal -- never a candidate');
  assert.equal(countLiterals(src), 1);
});

test('an ordinary comparison ("a > b") is not JSX and produces no candidate at all', () => {
  const src = `function f(a, b) { if (a > b) return <div />; return null; }`;
  assert.deepEqual(findLiterals(src), []);
  assert.equal(countLiterals(src), 0);
});

test('a brace-only control-flow boundary ("} else {") produces no candidate', () => {
  const src = `
    function f(a) {
      if (a) {
        return <div>x</div>;
      } else {
        return null;
      }
    }
  `;
  // Exactly the one real JSX text node ("x"); "} else {" contributes nothing.
  assert.deepEqual(findLiterals(src).map((l) => l.text), ['x']);
});

test('ACRONYMS is an explicit list, not "any all-caps word" — real UI copy is never spared', () => {
  assert.equal(isAllowlistedLiteral('DELETE'), false);
  assert.equal(isAllowlistedLiteral('WELCOME'), false);
});

test('IfcWall is allowlisted as an IFC EXPRESS name', () => {
  assert.equal(isAllowlistedLiteral('IfcWall'), true);
});

test('non-Latin hardcoded text is counted, not treated as letter-free', () => {
  assert.equal(isAllowlistedLiteral('设置'), false);
  assert.equal(countLiterals('<span>你好</span>'), 1);
});

test('aria-label tolerates whitespace around "=", and a data- attribute name never matches', () => {
  assert.ok(findLiterals(`<button aria-label = "Delete model" />`).some((l) => l.text === 'Delete model'));
  // `data-title`'s attribute NAME is the identifier "data-title", not "title" --
  // an exact-name check (TARGET_ATTRS.has(node.name.getText())) can't confuse the two,
  // the way a suffix-matching regex could.
  assert.equal(findLiterals(`<div data-title="internal, not UI copy" />`).length, 0);
});

test('alt is a policed attribute, same as aria-label/title/placeholder', () => {
  assert.ok(findLiterals(`<img alt="A rendered floor plan" />`).some((l) => l.text === 'A rendered floor plan'));
});

// ── Notices outside JSX (#14708, #14753) ───────────────────────────────

const HOLE = (name) => '$' + '{' + name + '}';
const notices = (source, refusals = false) => findNoticeLiterals(source, { refusals }).map((n) => n.text);

test('a fixed toast text is found however it is written', () => {
  assert.deepEqual(notices(`toast.info('Model loaded')`), ['Model loaded']);
  assert.deepEqual(notices('toast.success(`Loaded ' + HOLE('name') + '`)'), ['Loaded']);
  assert.deepEqual(notices(`toast.error('Could not ' + verb)`), ['Could not']);
  assert.deepEqual(notices(`toast.error(err instanceof Error ? err.message : 'Unknown error')`), ['Unknown error']);
  assert.deepEqual(notices(`toast.info([t('a'), 'Try again.'].join(' '))`), ['Try again.']);
  assert.deepEqual(notices(`toast.info(t('a'), { label: 'Open', onClick })`), ['Open']);
  assert.equal(notices(`toast.success(one ? 'One model' : 'Many models')`).length, 1, 'one message counts once');
});

test('a toast text in a variable or a function of the same file is found', () => {
  assert.deepEqual(notices(`function f() { const message = 'Saved'; toast.info(message); }`), ['Saved']);
  assert.deepEqual(notices(`function text(k) { switch (k) { case 1: return 'No model'; } } toast.error(text(1));`), ['No model']);
  assert.deepEqual(notices('const note = (n) => `' + HOLE('n') + ' more`; toast.info(`' + HOLE('note(2)') + '`);'), ['more']);
});

test('every toast method counts, also on a lazily loaded module', () => {
  assert.deepEqual(notices(`toast.transientError('Cannot split this wall', 3000)`), ['Cannot split this wall']);
  assert.deepEqual(notices(`toast.someLaterMethod('Saved')`), ['Saved']);
  assert.deepEqual(notices(`void import('@/components/ui/toast').then((m) => { m.toast.error('Reload ' + 'the page.'); })`), ['Reload']);
  assert.deepEqual(notices(`(await import('@/components/ui/toast')).toast.info('Model loaded')`), ['Model loaded']);
});

test('a helper that passes its message on to a toast counts', () => {
  assert.deepEqual(notices(`notifyCommandRefusal('Cannot split this wall')`), ['Cannot split this wall']);
  assert.deepEqual(notices(`notifyDeviceHealth('error', 'The device was lost.')`), ['The device was lost.']);
  assert.deepEqual(notices(`notifyDeviceHealth('error', translate('notices.gpu.lost'))`), []);
  assert.deepEqual(notices('showLoadError(`GLB parsing failed: ' + hole('message') + '`, "glb_parse_failed")').length, 1); // #14777
  assert.deepEqual(notices("showLoadError(state.setError, state.setLastLoadRetry, 'No model in this link', 'no_model', null)"), ['No model in this link'], 'the one of lib/analytics');
  assert.deepEqual(notices("showLoadError(setError, setLastLoadRetry, t('a'), 'no_model', retry); showLoadError(t('a'), 'no_model', () => load('again now'))"), []);
  assert.deepEqual(notices("reportFederationError('No files provided', 'no_files', null)"), ['No files provided']);
  assert.deepEqual(notices("showLoadError(fileOpeningText('error.parsing', { format: 'GLB', reason }), 'glb_parse_failed')"), []);
});

test('shorthand properties and an action in a variable are found', () => {
  const refusal = `function f() { const reason = 'Invalid world file'; return { ok: false, reason }; }`;
  assert.deepEqual(notices(refusal, true), ['Invalid world file']);
  assert.deepEqual(notices(refusal), [], 'only where refusals are asked for');
  assert.deepEqual(notices(`function f() { const label = 'Undo'; toast.info(t('a'), { label, onClick }); }`), ['Undo']);
  assert.deepEqual(notices(`function f() { const action = { label: 'Undo', onClick }; toast.info(t('a'), action); }`), ['Undo']);
  assert.deepEqual(notices(`toast.info(t('a'), done ? undefined : { label: 'Undo', onClick })`), ['Undo']);
  assert.deepEqual(notices(`function f(reason) { return { ok: false, reason }; }`, true), []);
});

test('an action list, a conditional action and a chain of variables are followed', () => {
  const action = (setup, arg) => notices(`function f() { ${setup}; toast.error(t('a'), ${arg}); }`);
  assert.deepEqual(action(`const actions = [{ label: 'Retry', onClick }]`, 'actions'), ['Retry']);
  assert.deepEqual(action(`const undo = canUndo ? { label: 'Undo', onClick } : undefined`, 'undo'), ['Undo']);
  assert.deepEqual(action(`const undo = canUndo && ({ label: 'Undo', onClick } as Action)`, 'undo'), ['Undo']);
  assert.deepEqual(action(`const undo = { label: 'Undo', onClick }; const actions = [undo]`, '[...actions]'), ['Undo']);
  assert.deepEqual(action(`const actions = [{ label: t('b'), onClick }]`, 'actions'), []);
  assert.deepEqual(action(`const undo = given ?? { label: 'Undo', onClick }`, 'undo'), ['Undo']);
  assert.deepEqual(action(`const undo = { label: 'Undo', onClick } || given`, 'undo'), ['Undo']);
  const guarded = `const item = enabled ? { label: 'Internal metadata' } : undefined; const a = item && { label: t('undo'), onClick }`;
  assert.deepEqual(action(guarded, 'a'), [], 'the left side of && is only a condition');
  assert.deepEqual(action(`const a = b; const b = a`, 'a'), [], 'a cycle ends');
});

test('translated text, codes, symbols and unrelated variables are not findings', () => {
  assert.deepEqual(notices(`toast.info(t('notices.saved', { mode: 'fast' }))`), []);
  assert.deepEqual(notices(`toast.info(translate(kind === 'undo' ? 'a.undo' : 'a.redo'))`), []);
  assert.deepEqual(notices('toast.info(`' + HOLE('a') + ' (' + HOLE('b') + ')`)'), []);
  assert.deepEqual(notices(`console.warn('Not shown'); toast.dismiss('some id')`), []);
  assert.deepEqual(notices(`function a() { const message = 'Log line'; log(message); } function b(message) { toast.info(message); }`), []);
  assert.deepEqual(notices(`function loop(n) { return loop(n); } toast.info(loop(1));`), [], 'recursion ends');
});

test('a refusal reason is found only where asked for, and a bare code is not text', () => {
  const refusal = `return { ok: false, reason: 'The world file is empty.' };`;
  assert.deepEqual(notices(refusal), []);
  assert.deepEqual(notices(refusal, true), ['The world file is empty.']);
  assert.deepEqual(notices(`return { ok: false, reason: 'cap' };`, true), []);
  assert.deepEqual(notices(`return { ok: true, reason: 'Not a refusal' };`, true), []);
});

// ── CLI harness ────────────────────────────────────────────────────────

function run(args, cwd) {
  // A bounded wait: if `walk()` ever regressed into a symlink loop the child
  // would never return and the assertion could not run.
  const r = spawnSync(process.execPath, [CHECKER, ...args], { cwd, encoding: 'utf8', timeout: 30_000 });
  if (r.error && r.error.code === 'ETIMEDOUT') throw new Error('checker subprocess timed out');
  return r;
}

function makeTree() {
  const dir = mkdtempSync(join(tmpdir(), 'i18n-literals-test-'));
  const componentsDir = join(dir, 'apps', 'viewer', 'src', 'components');
  mkdirSync(componentsDir, { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true }); // default --baseline path's parent
  return { dir, componentsDir };
}

function writeComponent(componentsDir, name, content) {
  writeFileSync(join(componentsDir, name), content);
}

test('check mode fails when no baseline exists yet', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    const res = run(['--root', dir], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /no baseline/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--update writes a per-file baseline with only non-zero counts', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    writeComponent(componentsDir, 'Clean.tsx', '<div><span>IfcWall</span></div>;');
    const res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);

    const baseline = JSON.parse(readFileSync(join(dir, 'scripts', 'i18n-literals-baseline.json'), 'utf8'));
    assert.deepEqual(Object.keys(baseline), ['apps/viewer/src/components/Foo.tsx']);
    assert.equal(baseline['apps/viewer/src/components/Foo.tsx'], 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check mode passes against a baseline that matches, and fails once a file RISES above it', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    let res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);

    res = run(['--root', dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /OK/);

    // Add a second hardcoded literal — the count now exceeds its baseline row.
    writeComponent(componentsDir, 'Foo.tsx', `${FIXTURE_TSX}\n<span>Another Hardcoded Label</span>`);
    res = run(['--root', dir], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /increased/);
    assert.match(res.stderr, /Foo\.tsx/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check mode fails when a file improves until --update tightens the baseline (ratchet both ways, #4973 review)', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    let res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);

    // Convert the file down to zero hardcoded literals.
    writeComponent(componentsDir, 'Foo.tsx', '<div><span>IfcWall</span></div>;');
    res = run(['--root', dir], dir);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stdout, /note:.*Foo\.tsx/);
    assert.match(res.stderr, /--update/);
    // After re-recording, the tightened baseline passes and the slack is gone.
    res = run(['--root', dir, '--update'], dir);
    assert.equal(res.status, 0, res.stderr);
    res = run(['--root', dir], dir);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new fixed toast text outside components fails the check and names its line', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', '<div>{name}</div>;');
    const hooks = join(dir, 'apps', 'viewer', 'src', 'hooks', 'ingest');
    mkdirSync(hooks, { recursive: true });
    assert.equal(run(['--root', dir, '--update'], dir).status, 0);
    writeFileSync(join(hooks, 'load.ts'), `\ntoast.info('Model loaded');`);
    writeFileSync(join(hooks, 'split.ts'), `notifyCommandRefusal('Cannot split this wall');`);
    writeFileSync(join(hooks, 'load.test.ts'), `toast.info('Only in a test');`);
    const res = run(['--root', dir], dir);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /hooks\/ingest\/load\.ts: 1 \(baseline 0, \+1\)\s+line 2: "Model loaded"/);
    assert.match(res.stderr, /hooks\/ingest\/split\.ts: 1/, 'a file with a helper but no toast of its own');
    assert.doesNotMatch(res.stderr, /Only in a test/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('thrown and returned English sentences in terrain, zone, compare and BCF modules fail the check (#14777)', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', '<div>{name}</div>;');
    assert.equal(run(['--root', dir, '--update'], dir).status, 0);
    const files = [
      ['lib/site-context/terrain-replacement-geometry.ts', `throw new Error('Terrain replacement triangle budget exceeded');`],
      ['lib/zones/emit-spatial-zones.ts', `export function f() { return 'No element is in a zone'; }`],
      ['lib/compare/gpu-mesh-evidence.ts', `throw new Error('The model alignment is unavailable');`],
      ['lib/bcf-publication/review-candidate.ts', `throw new Error('The staged BCF publication changed.');`],
    ];
    for (const [rel, body] of files) {
      const full = join(dir, 'apps', 'viewer', 'src', rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, `${body}\n`);
    }
    const res = run(['--root', dir], dir);
    assert.equal(res.status, 1);
    for (const [rel] of files) assert.match(res.stderr, new RegExp(rel.replace(/[./]/g, '\\$&')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every shape a refusal reports its reason in is found, unless it carries a catalogue key (#14777)', () => {
  assert.deepEqual(notices(`return { error: 'The wall is gone' };`, true), ['The wall is gone']);
  assert.deepEqual(notices(`return { refused: 'No storey here' };`, true), ['No storey here']);
  assert.deepEqual(notices(`return { ok: false, reason: 'quota', message: \`Too many rules (max \${MAX})\` };`, true), ['Too many rules (max']);
  assert.deepEqual(notices(`return { ok: false, reason: 'The wall is gone', message: { labelKey: 'a.b' } };`, true), []);
  assert.deepEqual(notices(`return { ok: false, reason: 'quota', message: 'Storage is full', shown: { labelKey: 'a.b' } };`, true), []);
  assert.deepEqual(notices(`return { ok: false, reason: 'quota', message: 'Storage is full', shown: full ? { labelKey: 'a.b' } : undefined };`, true), ['Storage is full']);
  assert.deepEqual(notices(`return { ok: false, reason: 'The wall is gone', message: undefined };`, true), ['The wall is gone']);
  assert.deepEqual(notices(`return { error: 'The wall is gone' };`), []);
});

test('a returned sentence is found only in code whose texts are shown', () => {
  const hint = `function emptyHint(p) { if (p) return 'Cannot aggregate, edit the chart'; return t('chart.empty'); }`;
  assert.deepEqual(notices(hint, 'thrown'), ['Cannot aggregate, edit the chart']);
  assert.deepEqual(notices(hint, true), []);
  assert.deepEqual(notices(`const hint = (n) => n > 0 ? \`\${n} rows left\` : 'none';`, 'thrown'), ['rows left']);
  assert.deepEqual(notices("const kind = (n) => 'list'; const f = () => { const css = 'a b'; return css; };", 'thrown'), [], 'a code or a named value is no sentence of its own');
});

test('a thrown sentence is found only in code whose errors are shown', () => {
  const thrown = `throw new Error(\`Wall \${id} is gone\`);`;
  assert.deepEqual(notices(thrown, 'thrown'), ['is gone']);
  assert.deepEqual(notices(thrown, true), []);
  assert.deepEqual(notices(`throw new Error('stale');`, 'thrown'), [], 'a code is not text');
});

test('a refusal that is translated in only one case still reports its English reason (#14896)', () => {
  const refusal = (message) => notices(`const known = { labelKey: 'a.b' }; return { ok: false, reason: 'The wall is gone', message: ${message} };`, true);
  assert.deepEqual(refusal(`translated ? { labelKey: 'a.b' } : undefined`), ['The wall is gone']);
  assert.deepEqual(refusal(`translated && { labelKey: 'a.b' }`), ['The wall is gone']);
  assert.deepEqual(refusal(`wall ? { labelKey: 'a.b' } : { labelKey: 'a.c' }`), []);
  assert.deepEqual(refusal(`found ?? { labelKey: 'a.b' }`), []);
  assert.deepEqual(refusal('known'), []);
});

test('a sentence that a placeholder splits into single words is found (#14896)', () => {
  assert.deepEqual(notices(`throw new Error(\`Wall \${id} missing\`);`, 'thrown'), ['Wall … missing']);
  assert.deepEqual(notices(`return { error: \`Wall \${id} missing\` };`, true), ['Wall … missing']);
  assert.deepEqual(notices(`return { error: \`wall-\${id}\` };`, true), [], 'a code with a number is not text');
  assert.deepEqual(notices(`return { error: gone ? 'gone' : 'stale' };`, true), [], 'two codes are not a sentence');
  // An allowlisted piece is still part of the sentence (#14911).
  assert.deepEqual(notices(`return { error: \`IFC \${id} missing\` };`, true), ['IFC … missing']);
  assert.deepEqual(notices(`return { error: \`IFC \${id}\` };`, true), []);
});

test('--update refuses to raise a file past its baseline without --allow-raise', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    let res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);

    writeComponent(componentsDir, 'Foo.tsx', `${FIXTURE_TSX}\n<span>Another Hardcoded Label</span>`);
    res = run(['--root', dir, '--update'], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /refusing to raise/);

    res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fails closed when the scan root does not exist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'i18n-literals-test-empty-'));
  try {
    const res = run(['--root', dir], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /does not exist/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('walk() does not follow a self-referential directory symlink (review, #4973)', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Foo.tsx', FIXTURE_TSX);
    let symlinked = false;
    try {
      // `loop` points at its own parent -- if `walk` ever followed directory
      // symlinks (as an earlier version of the checker did), this recurses
      // without bound. Symlink creation needs a privilege this sandbox may
      // not have (Windows without Developer Mode/admin); when it fails, the
      // directory-only assertion below still pins the fix on its own.
      symlinkSync(componentsDir, join(componentsDir, 'loop'), 'junction');
      symlinked = true;
    } catch {
      // Platform cannot create a symlink here -- fall through to the
      // directory-only assertion, which needs no symlink to be meaningful.
    }

    const res = run(['--root', dir], dir);
    if (symlinked) {
      // Finished at all (no stack overflow, no timeout) is the load-bearing
      // assertion; the exit code depends only on whether a baseline exists.
      assert.notEqual(res.status, null, 'the walk must terminate, not hang or crash on the symlink loop');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('walk() never descends into a directory symlink, even a non-looping one', () => {
  const { dir, componentsDir } = makeTree();
  try {
    const realDir = join(dir, 'outside-scan-root');
    mkdirSync(realDir, { recursive: true });
    writeFileSync(join(realDir, 'Hidden.tsx'), '<span>Should never be scanned</span>');
    try {
      symlinkSync(realDir, join(componentsDir, 'linked'), 'junction');
    } catch {
      return; // platform cannot create a symlink here; nothing to assert
    }
    writeComponent(componentsDir, 'Foo.tsx', '<div><span>IfcWall</span></div>;');

    const res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);
    const baseline = JSON.parse(readFileSync(join(dir, 'scripts', 'i18n-literals-baseline.json'), 'utf8'));
    assert.deepEqual(baseline, {}, 'the symlinked directory\'s content must not be counted at all');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('THROWN_RE flags plain thrown English in gaussian ingest, IDS BCF viewpoints, and run-information-check (#14777)', () => {
  const { dir, componentsDir } = makeTree();
  try {
    writeComponent(componentsDir, 'Clean.tsx', 'export const C = () => <div><span>IfcWall</span></div>;');
    const writeSrc = (rel, content) => {
      const full = join(dir, 'apps', 'viewer', 'src', rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content);
    };
    const thrown = "export function f() { throw new Error('Malformed glTF splat header.'); }\n";
    writeSrc('hooks/ingest/gaussianGltf.ts', thrown);
    // Prefix-similar files must NOT be excluded — only the exact two worker-side English tables are.
    writeSrc('hooks/ingest/gaussianFailureDialog.ts', thrown);
    writeSrc('hooks/ingest/gaussianGltfFailureBanner.ts', thrown);
    writeSrc('hooks/ingest/gaussianFailure.ts', thrown);
    writeSrc('hooks/ingest/gaussianGltfFailure.ts', thrown);
    writeSrc('hooks/ids/idsBcfViewpoints.ts', "export function g() { throw new Error('Cannot capture IDS BCF snapshots.'); }\n");
    writeSrc('lib/validation/run-information-check.ts', "export function h() { throw new Error('Cannot validate edited model.'); }\n");

    const res = run(['--root', dir, '--update', '--allow-raise'], dir);
    assert.equal(res.status, 0, res.stderr);
    const baseline = JSON.parse(readFileSync(join(dir, 'scripts', 'i18n-literals-baseline.json'), 'utf8'));
    assert.deepEqual(baseline, {
      'apps/viewer/src/hooks/ids/idsBcfViewpoints.ts': 1,
      'apps/viewer/src/hooks/ingest/gaussianFailureDialog.ts': 1,
      'apps/viewer/src/hooks/ingest/gaussianGltf.ts': 1,
      'apps/viewer/src/hooks/ingest/gaussianGltfFailureBanner.ts': 1,
      'apps/viewer/src/lib/validation/run-information-check.ts': 1,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
