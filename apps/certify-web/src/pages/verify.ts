/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parsePublicKeys, sha256Hex, TRUSTED_ISSUERS, verifyReceipt, type CertifyKey, type VerifyResult } from '@ifc-lite/certify-receipt/browser';
import { publishedKeys } from '../api.js';
import { bytes, filePicker, fill, h } from '../dom.js';
import { facts, verdictBanner } from '../receipt-view.js';
import { steps } from '../signature.js';

/** Without a key nothing in a receipt is confirmed, but it is not false either. What is wrong without a key stays. */
function withoutKey(result: VerifyResult): VerifyResult {
  const { format, issuer, model } = result.steps;
  const open = (step: typeof issuer) => (step === 'ok' ? 'skipped' : step);
  const missing = `No trusted key has the id ${result.receipt?.signature.keyId}`;
  return { ...result, steps: { format, issuer: open(issuer), key: 'skipped', signature: 'skipped', model: open(model) }, problems: result.problems.filter(problem => problem !== missing) };
}

export function verifyPage(): HTMLElement {
  let receipt: { name: string; value: unknown } | undefined;
  let model: { name: string; size: number; sha256: string } | undefined;
  let published: CertifyKey[] = [];
  let turn = 0;

  const receiptState = h('p', { class: 'ifl-hint' }, 'No receipt yet.');
  const modelState = h('p', { class: 'ifl-hint' }, 'No IFC file yet.');
  const keyState = h('p', { class: 'ifl-hint' }, 'Loading the published keys.');
  const output = h('div', { class: 'stack', 'aria-live': 'polite' });
  const own = h('textarea', { class: 'ifl-textarea', id: 'own-key', rows: 3, spellcheck: 'false', placeholder: 'PEM, JWK, key set or base64url', input: () => void verify() });

  async function verify(): Promise<void> {
    const mine = ++turn;
    if (!receipt) return fill(output);
    try {
      const custom = own.value.trim();
      const keys = custom ? parsePublicKeys(custom) : published;
      const checked = await verifyReceipt(receipt.value, {
        keys, ...(custom ? {} : { issuers: TRUSTED_ISSUERS }), ...(model ? { modelSha256: model.sha256 } : {}),
      });
      if (mine !== turn) return;
      const noKey = keys.length === 0 && checked.steps.format === 'ok', result = noKey ? withoutKey(checked) : checked;
      const signed = result.steps.signature === 'ok' && result.steps.key === 'ok' && result.steps.issuer !== 'failed';
      const headline = result.ok ? 'Genuine. The receipt belongs to this file.'
        : signed && !model ? 'The signature is genuine. Add the IFC file to see whether the receipt belongs to it.'
          : noKey ? 'This receipt cannot be verified yet, because no public key is loaded.'
            : 'Not genuine for this file.';
      fill(output,
        h('h2', {}, headline), steps(result),
        // An unconfirmed receipt is not repeated as if it said something.
        signed && result.steps.model !== 'failed' && result.receipt ? h('div', { class: 'stack' }, h('h3', {}, 'What the receipt says'), verdictBanner(result.receipt), facts(result.receipt)) : null);
    } catch (error) {
      if (mine === turn) fill(output, h('p', { class: 'ifl-error' }, (error as Error).message));
    }
  }

  async function pickReceipt(file: File): Promise<void> {
    receipt = undefined;
    try {
      receipt = { name: file.name, value: JSON.parse(await file.text()) };
      fill(receiptState, file.name);
    } catch (error) {
      fill(receiptState, `${file.name} is not a receipt: ${(error as Error).message}`);
    }
    await verify();
  }

  async function pickModel(file: File): Promise<void> {
    model = undefined;
    fill(modelState, `Hashing ${file.name}`);
    try {
      model = { name: file.name, size: file.size, sha256: await sha256Hex(new Uint8Array(await file.arrayBuffer())) };
      fill(modelState, `${file.name}, ${bytes(file.size)}, SHA-256 `, h('span', { class: 'hash' }, model.sha256));
    } catch (error) {
      fill(modelState, `${file.name} cannot be read: ${(error as Error).message}`);
    }
    await verify();
  }

  void publishedKeys().then(({ keys, cached }) => {
    published = keys;
    fill(keyState, cached ? 'Using the published keys saved at your last visit.' : 'The published keys are loaded. You can go offline now.');
    return verify();
  }).catch((error: Error) => fill(keyState, `${error.message}. Enter a key below.`));

  return h('div', { class: 'stack' },
    h('section', { class: 'hero' },
      h('h1', {}, 'Verify a receipt'),
      h('p', { class: 'lead' }, 'Find out whether a receipt is genuine and belongs to your file. Everything runs in this browser. Neither file is sent anywhere.')),
    h('div', { class: 'pair' },
      h('div', {}, filePicker({ label: '1. The receipt', hint: 'model.receipt.json', accept: '.json,application/json', pick: file => void pickReceipt(file) }), receiptState),
      h('div', {}, filePicker({ label: '2. The IFC file', hint: 'The exact file. Saving it again in another program changes it.', accept: '.ifc,.stp,.step', pick: file => void pickModel(file) }), modelState)),
    keyState,
    h('details', {}, h('summary', {}, 'Use another key'),
      h('div', { class: 'ifl-field' }, h('label', { class: 'ifl-label', for: 'own-key' }, 'Ed25519 public key'), own,
        h('p', { class: 'ifl-hint' }, 'For receipts of your own certify-service. The key then decides whom you trust, so the issuer is not checked.'))),
    output);
}
