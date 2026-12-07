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
  it('detects detached snippets identically to full script-preflight and feeds script-preservation', async () => {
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
    const fullDetachedDiagnostics = validateScriptPreflightDetailed(detachedSnippet).filter(
      (d) => d.code === 'detached_snippet_scope',
    );
    assert.ok(splitDiagnostics.length > 0, 'detects detached snippet missing project/storey bindings');
    assert.deepEqual(splitDiagnostics, fullDetachedDiagnostics, 'detached-scope split matches full preflight output');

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
    assert.deepEqual(check.detachedDiagnostics, splitDiagnostics);

    // Self-contained script produces zero detached-scope diagnostics on both paths.
    const completeScript = [
      'const h = bim.create.project({ Name: "House" });',
      'const storey = bim.create.addIfcBuildingStorey(h, { Name: "L0", Elevation: 0 });',
      'bim.create.addIfcWall(h, storey, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });',
    ].join('\n');
    assert.deepEqual(detachedMod.validateDetachedSnippetScope(completeScript), []);
  });
});
