/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Everything shown after a check: the verdict, the downloads and the details. */

import { DEFAULT_ISSUER, TRUSTED_ISSUERS, verifyReceipt, type CertifyReceipt } from '@ifc-lite/certify-receipt/browser';
import { certificate, publishedKeys, type Health } from '../api.js';
import { download, fill, h, tabs } from '../dom.js';
import { coverageView, facts, reasonsFirst, verdictBanner } from '../receipt-view.js';
import { steps } from '../signature.js';
import { diffView } from './diff.js';
import { findingsView } from './findings.js';

export interface Checked {
  name: string;
  source: Uint8Array<ArrayBuffer>;
  receipt: CertifyReceipt;
  health: Health;
}

/** One shell argument. The file name can contain anything, and people paste this command. */
export const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** The browser does not take the server's word for it: it checks the signature and the hash of its own copy. */
async function verifyHere({ receipt, source, health }: Checked, target: HTMLElement, headline: HTMLElement): Promise<void> {
  try {
    const { keys } = await publishedKeys();
    const result = await verifyReceipt(receipt, { keys, model: source, issuers: TRUSTED_ISSUERS });
    fill(headline, !result.ok ? h('span', { class: 'ifl-error' }, 'This browser could not confirm the receipt. Do not rely on it.')
      : health.ephemeralKey ? h('span', { class: 'ifl-error' }, 'This is a test server. Its key is temporary, so the receipt cannot be verified later.')
        : 'This browser verified the signature and the hash of your file.');
    fill(target, steps(result));
  } catch (error) {
    fill(headline, h('span', { class: 'ifl-error' }, `The signature was not checked: ${(error as Error).message}`));
    fill(target, 'Not checked.');
  }
}

export function resultView(checked: Checked): HTMLElement {
  const { name, source, receipt, health } = checked;
  const base = name.replace(/\.ifc$/i, '');
  const text = `${JSON.stringify(receipt, null, 2)}\n`;
  const problem = h('p', { class: 'ifl-error', role: 'alert', hidden: true });
  const pdf = h('button', {
    type: 'button', class: 'ifl-btn ifl-btn--secondary',
    click: async () => {
      pdf.disabled = true;
      problem.hidden = true;
      try {
        download(`${base}.certificate.pdf`, await certificate(receipt), 'application/pdf');
      } catch (error) {
        fill(problem, (error as Error).message);
        problem.hidden = false;
      } finally {
        pdf.disabled = false;
      }
    },
  }, receipt.verdict === 'pass' ? 'Certificate (PDF)' : 'Report (PDF)');
  const findings = { name: `Findings (${receipt.findingsTotal})`, build: () => findingsView(receipt, source) };
  const coverage = { name: 'Coverage', build: () => coverageView(receipt) };
  const headline = h('p', { role: 'status' }, 'Checking the signature.');
  const signature = h('div', { class: 'stack' });
  void verifyHere(checked, signature, headline);
  return h('section', { class: 'stack result', tabindex: -1, 'aria-label': 'Result' },
    h('h2', {}, name),
    verdictBanner(receipt),
    headline,
    facts(receipt),
    h('p', { class: 'actions' },
      h('button', { type: 'button', class: 'ifl-btn ifl-btn--primary', click: () => download(`${base}.receipt.json`, text, 'application/json') }, 'Signed receipt (JSON)'), pdf),
    problem,
    tabs('Details of the result', [
      ...(reasonsFirst(receipt) ? [coverage, findings] : [findings, coverage]),
      { name: 'buildingSMART diff', build: () => diffView(source, health.comparison) },
      {
        name: 'Signature',
        build: () => h('div', { class: 'stack' }, signature,
          h('p', {}, 'Anyone with the file and the receipt can repeat this at ', h('a', { href: '/verify', 'data-link': true }, `${new URL(DEFAULT_ISSUER).host}/verify`), ' or on the command line:'),
          h('pre', { tabindex: 0 }, `npx @ifc-lite/cli verify-receipt ${quote(`${base}.receipt.json`)} ${quote(name)}`),
          h('details', {}, h('summary', {}, 'The receipt as JSON'), h('pre', { class: 'tall', tabindex: 0 }, text.length > 60_000 ? `${text.slice(0, 60_000)}\n… (download it to see the rest)` : text))),
      },
    ]));
}
