/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral parity and revert-oracle tests for the `script-detached-scope`
 * extraction off `script-preflight`. Top-level imports use only pre-existing
 * modules so reverting production produces a clean assertion failure.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateScriptReplacementCandidate } from './script-preservation.js';
import { validateScriptPreflightDetailed } from './script-preflight.js';

type DetachedScopeModule = typeof import('./script-detached-scope.js');

describe('script-detached-scope extraction', () => {
  it('detects missing context bindings with concrete positions and feeds preflight and script-preservation', async () => {
    const detachedMod = await import('./script-detached-scope.js').then(
      (mod) => mod as DetachedScopeModule,
      () => null,
    );
    assert.ok(detachedMod, 'script-detached-scope module must be present');

    const detachedSnippet = [
      'for (let x = 0; x < width; x += 3) {',
      '  bim.create.addIfcMember(h, storey, {',
      '    Start: [x, -0.2, z],',
      '    End: [x, -0.2, z + 3.5],',
      '    Width: 0.25,',
      '    Height: 0.15,',
      '  });',
      '}',
    ].join('\n');

    const splitDiagnostics = detachedMod.validateDetachedSnippetScope(detachedSnippet);
    const summarize = (items: typeof splitDiagnostics) =>
      items.map((d) => ({
        code: d.code,
        severity: d.severity,
        repairScope: d.repairScope,
        symbol: d.evidence?.[0]?.symbol,
        failureKind: d.evidence?.[0]?.failureKind,
        line: d.evidence?.[0]?.line,
        column: d.evidence?.[0]?.column,
      }));

    const expectedDetachedSummary = [
      { code: 'detached_snippet_scope', severity: 'error', repairScope: 'structural', symbol: 'h', failureKind: 'missing_context_binding', line: 2, column: 27 },
      { code: 'detached_snippet_scope', severity: 'error', repairScope: 'structural', symbol: 'storey', failureKind: 'missing_context_binding', line: 2, column: 30 },
      { code: 'detached_snippet_scope', severity: 'error', repairScope: 'structural', symbol: 'width', failureKind: 'missing_context_binding', line: 1, column: 21 },
      { code: 'detached_snippet_scope', severity: 'error', repairScope: 'structural', symbol: 'z', failureKind: 'missing_context_binding', line: 3, column: 22 },
    ];
    assert.deepEqual(summarize(splitDiagnostics), expectedDetachedSummary);

    const fullDetachedDiagnostics = validateScriptPreflightDetailed(detachedSnippet).filter(
      (d) => d.code === 'detached_snippet_scope',
    );
    assert.deepEqual(summarize(fullDetachedDiagnostics), expectedDetachedSummary);

    const check = validateScriptReplacementCandidate({
      previousContent:
        'const project = bim.create.project({ Name: "A" });\n'
        + 'const storey = bim.create.addIfcBuildingStorey(project, { Name: "L0", Elevation: 0 });',
      candidateContent: detachedSnippet,
      intent: 'repair',
      source: 'manual_replace_all',
    });
    assert.equal(check.ok, false);
    assert.equal(check.diagnostic?.code, 'destructive_partial_rewrite');
    assert.deepEqual(summarize(check.detachedDiagnostics), expectedDetachedSummary);

    // Template expressions still report undeclared bindings, while strings/comments/keys/declared params do not.
    const templateSnippet = ['const label = `bay-', '$', '{depth}`;'].join('');
    assert.deepEqual(summarize(detachedMod.validateDetachedSnippetScope(templateSnippet)), [
      { code: 'detached_snippet_scope', severity: 'error', repairScope: 'structural', symbol: 'depth', failureKind: 'missing_context_binding', line: 1, column: 22 },
    ]);

    const completeScript = [
      'const h = bim.create.project({ Name: "House" });',
      'const storey = bim.create.addIfcBuildingStorey(h, { Name: "L0", Elevation: 0 });',
      'const buildBay = ({ width, z }: { width: number; z: number }) => {',
      '  // depth and i in comments/strings/property keys must not be flagged',
      '  const meta = { depth: width, i: "z" };',
      '  bim.create.addIfcWall(h, storey, { Start: [0, 0, z], End: [meta.depth, 0, z], Thickness: 0.2, Height: 3 });',
      '};',
      'buildBay({ width: 5, z: 0 });',
    ].join('\n');
    assert.deepEqual(detachedMod.validateDetachedSnippetScope(completeScript), []);
  });
});
