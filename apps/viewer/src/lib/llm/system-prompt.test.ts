/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPreflightDiagnostic } from './script-diagnostics.js';
import { buildSystemPrompt } from './system-prompt.js';

describe('buildSystemPrompt', () => {
  it('defaults intent to create and includes core API reference and examples', () => {
    const prompt = buildSystemPrompt();
    assert.ok(prompt.includes('- Primary intent: `create`'));
    assert.ok(prompt.includes('## API REFERENCE'));
    assert.ok(prompt.includes('## ENTITY SHAPE'));
    assert.ok(prompt.includes('### Attachment-driven model edit (common workflow)'));
  });

  it('maps user prompt phrasing to inspect, visualize, modify, and export intents', () => {
    assert.ok(buildSystemPrompt(undefined, undefined, undefined, { userPrompt: 'highlight all beams' }).includes('- Primary intent: `visualize`'));
    assert.ok(buildSystemPrompt(undefined, undefined, undefined, { userPrompt: 'inspect material quantities' }).includes('- Primary intent: `inspect`'));
    assert.ok(buildSystemPrompt(undefined, undefined, undefined, { userPrompt: 'rename wall type' }).includes('- Primary intent: `modify`'));
    assert.ok(buildSystemPrompt(undefined, undefined, undefined, { userPrompt: 'export csv summary' }).includes('- Primary intent: `export`'));
  });

  it('forces repair intent whenever active script diagnostics are present', () => {
    const prompt = buildSystemPrompt(undefined, undefined, undefined, {
      userPrompt: 'export csv summary',
      diagnostics: [createPreflightDiagnostic('bare_identifier', 'Unexpected token')],
    });
    assert.ok(prompt.includes('- Primary intent: `repair`'));
    assert.ok(prompt.includes('## ACTIVE DIAGNOSTICS'));
  });

  it('appends personalOverlay as the final block for prompt-cache locality', () => {
    const prompt = buildSystemPrompt(undefined, undefined, undefined, {
      personalOverlay: '  Prefer SI millimetres.  ',
    });
    assert.ok(prompt.endsWith('## PERSONAL CONTEXT (from the user\'s flavor)\nPrefer SI millimetres.'));
  });
});
