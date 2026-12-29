/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The answer of IfcOpenShell beside the verified one. It runs on request and is never part of the receipt. */

import { certify, type Comparison, type DiffRow } from '../api.js';
import { count, fill, h, table, titleBlock } from '../dom.js';

const about = (): HTMLElement => h('p', {},
  'buildingSMART’s validation service checks schema rules with ', h('code', {}, 'ifcopenshell.validate'),
  '. Here the same open source validator reads your file, and the two answers are paired by rule and instance. Its answer is not verified and not signed.');

function side(message: string | undefined): HTMLElement {
  return message === undefined ? h('span', { class: 'ifl-chip' }, 'Not reported') : h('code', { class: 'message' }, message);
}

function rows(comparison: Extract<Comparison, { status: 'complete' }>): HTMLElement {
  const subject = ({ rule, instance, entity }: DiffRow) => h('div', {}, h('strong', {}, rule), h('br'), [instance === undefined ? '' : `#${instance}`, entity ?? ''].join(' '));
  const different = comparison.onlyVerified + comparison.onlyReference;
  return h('div', { class: 'stack' },
    titleBlock([
      ['Reported by both', count(comparison.matched)], ['Only by the verified programs', count(comparison.onlyVerified)],
      ['Only by IfcOpenShell', count(comparison.onlyReference)], ['Time of IfcOpenShell', `${(comparison.milliseconds / 1000).toFixed(1)} s`],
    ]),
    h('p', {}, comparison.rows.length === 0 ? 'Neither reports a problem.' : different === 0 ? 'Both report the same problems.' : 'Differences come first. A difference can also mean that one side does not check the rule.'),
    comparison.rows.length ? table(['Rule', 'Verified programs', 'IfcOpenShell'], comparison.rows.slice(0, 300).map(row => [subject(row), side(row.verified), side(row.reference)]), 'Findings side by side') : null,
    comparison.truncated || comparison.rows.length > 300 ? h('p', { class: 'ifl-hint' }, 'The table shows the first 300 rows.') : null);
}

export function diffView(source: Uint8Array<ArrayBuffer>, available: boolean): HTMLElement {
  const result = h('div', { 'aria-live': 'polite' });
  if (!available) return h('div', { class: 'stack' }, about(), h('p', { class: 'ifl-error' }, 'This server runs without the comparison.'));
  const button = h('button', {
    type: 'button', class: 'ifl-btn ifl-btn--primary',
    click: async () => {
      button.disabled = true;
      fill(result, h('p', {}, 'Both validators are reading the file. IfcOpenShell can take a minute.'));
      try {
        const { comparison } = await certify(source, true);
        if (comparison?.status === 'complete') fill(result, rows(comparison));
        else throw new Error(comparison?.reason ?? 'The server sent no comparison');
      } catch (error) {
        fill(result, h('p', { class: 'ifl-error' }, (error as Error).message));
        button.disabled = false;
      }
    },
  }, 'Send the file again and compare');
  return h('div', { class: 'stack' }, about(), h('p', {}, button), result);
}
