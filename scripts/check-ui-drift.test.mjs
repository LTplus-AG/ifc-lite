/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The UI drift scanner's `preserved` bucket (#13381): existing native
 * `<select>` elements and 2D drafting paper/ink hex are reported but not
 * counted, and only up to their snapshot caps. Both directions are covered:
 * snapshot sites classify as preserved, and a new `<select>`, a non-drafting
 * hex in a drafting file, or an unrelated colour anywhere still count.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
// A namespace import, not named ones: with the production change reverted the
// new exports are missing, and the tests must fail on their assertions rather
// than the file failing to link.
import * as drift from './lib/ui-drift.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = join(REPO_ROOT, 'scripts/check-ui-drift.mjs');
const PANEL = 'apps/viewer/src/components/viewer/Panel.tsx';
const OTHER = 'apps/viewer/src/components/viewer/Other.tsx';
const CANVAS = 'apps/viewer/src/components/viewer/Drawing2DCanvas.tsx';

const SNAPSHOT = {
  selects: { [PANEL]: 1 },
  draftingHex: { [CANVAS]: { '#000000': 1 } },
};

function classify(path, text) {
  return drift.classifySource(text, { path, preserved: SNAPSHOT });
}

describe('ui-drift preserved bucket', () => {
  it('keeps a snapshotted <select> out of the count', () => {
    const { counted, preserved } = classify(PANEL, '<select value={v}><option /></select>');
    assert.equal(preserved['native-control'], 1);
    assert.equal(counted['native-control'], 0);
  });

  it('counts a <select> past the file cap', () => {
    const { counted, preserved } = classify(PANEL, '<select a /><select b />');
    assert.equal(preserved['native-control'], 1);
    assert.equal(counted['native-control'], 1);
  });

  it('counts a <select> in a file with no snapshot row', () => {
    const { counted, preserved } = classify(OTHER, '<select a />');
    assert.equal(preserved['native-control'], 0);
    assert.equal(counted['native-control'], 1);
  });

  it('never preserves other native controls in a snapshotted file', () => {
    const { counted, preserved } = classify(PANEL, '<select a /><button b /><input c />');
    assert.equal(preserved['native-control'], 1);
    assert.equal(counted['native-control'], 2);
    // A select cap never transfers: with the <select> migrated away, a new button is drift, not preserved.
    const migrated = classify(PANEL, '<button a /><input b />');
    assert.equal(migrated.preserved['native-control'], 0, 'a <select> cap must not cover a <button>');
    assert.equal(migrated.counted['native-control'], 2);
  });

  it('keeps a listed drafting ink value out of the count, up to its cap', () => {
    const { counted, preserved } = classify(CANVAS, "const ink = '#000000'; const again = '#000000';");
    assert.equal(preserved['hex-literal'], 1);
    assert.equal(counted['hex-literal'], 1, 'the second #000000 is past its cap');
  });

  it('counts a non-drafting hex in a drafting file', () => {
    const { counted, preserved } = classify(CANVAS, "const accent = '#ff0000';");
    assert.equal(preserved['hex-literal'], 0);
    assert.equal(counted['hex-literal'], 1);
  });

  it('counts a drafting value in any other file', () => {
    const { counted, preserved } = classify(OTHER, "const ink = '#000000';");
    assert.equal(preserved['hex-literal'], 0);
    assert.equal(counted['hex-literal'], 1);
  });

  it('counts an unrelated colour anywhere, even in snapshotted files', () => {
    for (const path of [PANEL, CANVAS, OTHER]) {
      const { counted, preserved } = classify(path, '<div className="bg-red-500 text-white" />');
      assert.equal(counted['palette-class'], 1, path);
      assert.equal(counted['bw-class'], 1, path);
      assert.equal(drift.sum(preserved), 0, path);
    }
  });

  it('ignores a <select> inside a comment either way', () => {
    const { counted, preserved } = classify(OTHER, '// <select>\nconst x = 1;');
    assert.equal(counted['native-control'] + preserved['native-control'], 0);
  });

  it('classifies every committed snapshot site as preserved on this tree', () => {
    const snapshot = drift.loadPreserved(REPO_ROOT);
    const { totals, preserved } = drift.scanTree(REPO_ROOT, { preserved: snapshot });
    assert.deepEqual(preserved.files, drift.preservedCaps(snapshot),
      'scripts/ui-drift-preserved.json no longer matches the tree; see node scripts/check-ui-drift.mjs and --report');
    // raw = preserved + counted, against a scan with no exceptions.
    const raw = drift.scanTree(REPO_ROOT, { preserved: drift.NO_PRESERVED }).totals;
    for (const category of Object.keys(raw)) {
      assert.equal(raw[category], totals[category] + preserved.totals[category], category);
    }
  });
});

describe('check-ui-drift gate', () => {
  const roots = [];
  after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

  function fixture(panelSource) {
    const root = mkdtempSync(join(tmpdir(), 'ui-drift-'));
    roots.push(root);
    mkdirSync(join(root, dirname(PANEL)), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, PANEL), panelSource);
    // Only Panel.tsx exists here, so only its row: a cap for a missing file is stale.
    writeFileSync(join(root, 'scripts/ui-drift-preserved.json'), JSON.stringify({ version: 1, selects: SNAPSHOT.selects, draftingHex: {} }));
    writeFileSync(join(root, 'scripts/ui-drift-baseline.json'), JSON.stringify({ version: 1, totals: {
      'arbitrary-value': 0, 'bw-class': 0, 'hex-literal': 0, 'native-control': 0, 'palette-class': 0,
    } }));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '-A'], { cwd: root });
    return root;
  }

  function run(root, ...args) {
    return spawnSync(process.execPath, [CHECK, '--root', root, ...args], { encoding: 'utf8' });
  }

  it('passes a zero baseline when the only native control is the snapshotted <select>', () => {
    const result = run(fixture('export const P = () => <select />;\n'));
    assert.equal(result.status, 0, result.stderr);
  });

  it('fails a zero baseline when a new <select> is added', () => {
    const result = run(fixture('export const P = () => <><select /><select /></>;\n'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /native-control: baseline 0, current 1/);
  });

  it('reports raw = preserved + counted', () => {
    const result = run(fixture('export const P = () => <><select /><button /></>;\n'), '--report');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /native-control: 2 = 1 \+ 1/);
    assert.match(result.stdout, /Grand total: 2 = 1 \+ 1$/m);
  });

  it('fails on a snapshot cap the file no longer reaches, so the slack cannot be reused', () => {
    const result = run(fixture('export const P = () => null;\n'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Panel\.tsx native-control: cap 1, preserved 0/);
  });

  it('fails when the snapshot file is missing instead of counting raw', () => {
    const root = fixture('export const P = () => <select />;\n');
    rmSync(join(root, 'scripts/ui-drift-preserved.json'));
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing scripts\/ui-drift-preserved\.json/);
  });

  it('rejects a malformed snapshot', () => {
    const root = fixture('export const P = () => null;\n');
    const bad = [
      { selects: { [PANEL]: 0 }, draftingHex: {} },
      { selects: { 'apps/viewer/src/lib/a.ts': 1 }, draftingHex: {} },
      { selects: {}, draftingHex: [] },
      { selects: {}, draftingHex: { [CANVAS]: { '000000': 1 } } },
      { selects: {}, draftingHex: { [CANVAS]: { '#FFFFFF': 1, '#ffffff': 2 } } },
      { selects: { 'apps/viewer/src/components/ui/select.tsx': 1 }, draftingHex: {} },
      { selects: { 'apps/viewer/src/components/viewer/Panel.test.tsx': 1 }, draftingHex: {} },
    ];
    writeFileSync(join(root, 'scripts/ui-drift-preserved.json'), 'null');
    assert.match(run(root).stderr, /Invalid scripts\/ui-drift-preserved\.json: expected an object/);
    for (const snapshot of bad) {
      writeFileSync(join(root, 'scripts/ui-drift-preserved.json'), JSON.stringify({ version: 1, ...snapshot }));
      const result = run(root);
      assert.equal(result.status, 1, JSON.stringify(snapshot));
      assert.match(result.stderr, /Invalid scripts\/ui-drift-preserved\.json/, JSON.stringify(snapshot));
    }
  });
});
