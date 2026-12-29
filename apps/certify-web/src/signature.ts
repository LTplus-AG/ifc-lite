/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shows the steps of a verification, in words. */

import type { StepResult, VerifyResult } from '@ifc-lite/certify-receipt/browser';
import { h } from './dom.js';

const STEPS: Array<[keyof VerifyResult['steps'], string]> = [
  ['format', 'The receipt is complete and well formed'],
  ['issuer', 'The issuer is certify.ifclite.dev or certify.ifclite.com'],
  ['key', 'The signing key is known and was valid'],
  ['signature', 'The Ed25519 signature covers every field'],
  ['model', 'The SHA-256 of the file is the one in the receipt'],
];
const WORDS: Record<StepResult, [string, string]> = { ok: ['ifl-chip--pass', 'OK'], failed: ['ifl-chip--fail', 'Failed'], skipped: ['ifl-chip--progress', 'Not checked'] };

export function steps(result: VerifyResult): HTMLElement {
  return h('div', {},
    h('ul', { class: 'steps' }, ...STEPS.map(([step, text]) => {
      const [style, word] = WORDS[result.steps[step]];
      return h('li', {}, h('span', { class: `ifl-chip ${style}` }, word), h('span', {}, text));
    })),
    ...result.problems.map(problem => h('p', { class: 'ifl-error' }, problem)));
}
