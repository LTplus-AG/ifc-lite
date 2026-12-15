/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The prompt ceiling and its shares (#3668, #3679). The envelope is checked
// against the real buildPrompt, because a byte model of the renderers drifted
// from them once already.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PACK_BYTES,
  MAX_PROMPT_BYTES,
  PROMPT_BASE_OVERHEAD_BYTES,
  packBudgetFor,
  promptEnvelopeBytes,
} from './prompt-budget.mjs';
import { buildInput } from '../build-review-input.mjs';
import { buildPrompt } from '../review-prompt.mjs';

const SHA = 'a'.repeat(40);
const row = (filename, status = 'modified') => ({
  filename,
  status,
  patch: status === 'removed' ? undefined : '@@ -1,1 +1,2 @@\n a\n+b',
});
const promptBytes = (input) => Buffer.byteLength(buildPrompt('', input), 'utf8');
const patchBytes = (input) => input.files.reduce((n, f) => n + Buffer.byteLength(f.patch, 'utf8'), 0);

test('a small diff gets the whole pack; a large one gets less, never below zero', () => {
  assert.equal(packBudgetFor(50_000), MAX_PACK_BYTES);
  const squeezed = packBudgetFor(MAX_PROMPT_BYTES - PROMPT_BASE_OVERHEAD_BYTES - 1_000);
  assert.equal(squeezed, 1_000);
  assert.equal(packBudgetFor(MAX_PROMPT_BYTES * 2), 0);
});

test('an envelope of 0, NaN or a negative keeps the base reserve instead of dropping it', () => {
  const withBase = packBudgetFor(300_000);
  for (const bad of [0, Number.NaN, -5]) {
    assert.equal(packBudgetFor(300_000, bad), withBase, `envelope ${bad}`);
  }
  assert.ok(packBudgetFor(300_000, PROMPT_BASE_OVERHEAD_BYTES + 5_000) < withBase);
});

test('an empty input charges exactly the base overhead', () => {
  assert.equal(promptEnvelopeBytes(undefined), PROMPT_BASE_OVERHEAD_BYTES);
  assert.equal(promptEnvelopeBytes({ files: [], unreviewable: [] }), PROMPT_BASE_OVERHEAD_BYTES);
});

test('promptEnvelopeBytes AGREES with what buildPrompt actually renders', () => {
  // A GROWN input against a BARE one: anything genuinely fixed cancels on both
  // sides, so only the terms that grow with the input are under test. Paths
  // with quotes and backslashes are the case the old raw-byte charge missed.
  // BARE holds the longest grown path because the applicability reserve is
  // sized by the longest path; with a shorter one the reserve's growth left
  // ~300 bytes of slack, enough to hide a byte-per-row undercharge.
  const path = (i) => `packages/p/src/"quoted\\${i}".ts`;
  const bare = buildInput([row(path(100))], SHA);
  const grown = buildInput(Array.from({ length: 120 }, (_, i) => row(path(i))), SHA);
  assert.equal(grown.files.length, 120, 'fixture precondition');
  const rendered = promptBytes(grown) - promptBytes(bare) - (patchBytes(grown) - patchBytes(bare));
  const charged = promptEnvelopeBytes(grown) - promptEnvelopeBytes(bare);
  assert.ok(rendered <= charged, `structure grew by ${rendered} bytes but was charged ${charged}`);
});

test('unreviewable rows and their section heading are charged as rendered', () => {
  // Kept files identical on both sides, so the applicability reserve and the
  // kept-row charges cancel and cannot hide an undercharged unreviewable row.
  // A hundred rows, so a byte-per-row undercharge outweighs the fixed cushion
  // the 128-byte heading charge leaves over the rendered heading.
  const kept = [row('src/a.ts')];
  const bare = buildInput(kept, SHA);
  const grown = buildInput([
    ...kept,
    ...Array.from({ length: 100 }, (_, i) => row(`packages/p/src/gone-"${i}"\\x.ts`, 'removed')),
  ], SHA);
  assert.equal(grown.unreviewable.length, 100, 'fixture precondition');
  const rendered = promptBytes(grown) - promptBytes(bare);
  const charged = promptEnvelopeBytes(grown) - promptEnvelopeBytes(bare);
  assert.ok(rendered <= charged, `the section rendered ${rendered} bytes but was charged ${charged}`);
});
