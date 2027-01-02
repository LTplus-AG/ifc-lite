/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The list of findings with the exact place of each in the file. */

import type { CertifyReceipt, ReceiptFinding } from '@ifc-lite/certify-receipt/browser';
import { code, count, fill, h } from '../dom.js';
import { spanView } from '../span.js';

const PAGE = 100;

function place(source: Uint8Array, { byteStart, byteEnd }: ReceiptFinding): HTMLElement {
  const view = byteStart === undefined || byteEnd === undefined ? undefined : spanView(source, byteStart, byteEnd);
  if (!view) return h('p', { class: 'ifl-hint' }, 'This finding concerns the file as a whole.');
  return h('figure', { class: 'span' },
    h('figcaption', {}, `Bytes ${count(byteStart!)} to ${count(byteEnd!)}, line ${count(view.line)}, column ${count(view.column)}`),
    h('pre', { tabindex: 0 }, view.cutBefore ? '…' : null, view.before, h('mark', {}, view.marked), view.after, view.cutAfter ? '…' : null));
}

function detail(source: Uint8Array, finding: ReceiptFinding): HTMLElement {
  const { rule, instance, entity, attribute, message, check } = finding;
  return h('div', { class: 'stack' },
    h('h3', {}, rule),
    h('p', {}, [instance === undefined ? '' : `#${instance}`, attribute ?? entity ?? ''].filter(Boolean).join(' ')),
    h('p', {}, code(message)),
    place(source, finding),
    h('p', { class: 'ifl-hint' }, `Found by the check ${check}. Offsets count bytes from the start of the file, so any editor or script can go there.`),
    instance === undefined ? null : h('p', {},
      h('a', { class: 'ifl-btn ifl-btn--secondary', href: 'https://www.ifclite.com/', target: '_blank', rel: 'noopener' }, 'Open the 3D viewer'),
      h('span', { class: 'ifl-hint' }, ` Drop the same file there and search for #${instance}. The file stays in your browser.`)));
}

export function findingsView(receipt: CertifyReceipt, source: Uint8Array): HTMLElement {
  const { findings, findingsTotal } = receipt;
  if (findings.length === 0) return h('p', {}, 'No findings.');
  const rules = new Map<string, number>();
  for (const { rule } of findings) rules.set(rule, (rules.get(rule) ?? 0) + 1);

  const list = h('ol', { class: 'findings', 'aria-label': 'Findings' });
  const inspector = h('div', { class: 'inspector', 'aria-live': 'polite' });
  const more = h('button', { type: 'button', class: 'ifl-btn ifl-btn--secondary', click: () => grow() }, 'Show more');
  let shown = 0;
  let selected: ReceiptFinding[] = [];

  const select = (finding: ReceiptFinding, button: HTMLElement) => {
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    button.setAttribute('aria-current', 'true');
    fill(inspector, detail(source, finding));
  };
  const grow = () => {
    for (const finding of selected.slice(shown, shown + PAGE)) {
      const button = h('button', { type: 'button', click: () => select(finding, button) },
        h('strong', {}, finding.rule), h('span', {}, [finding.instance === undefined ? '' : `#${finding.instance}`, finding.entity ?? ''].join(' ')));
      list.append(h('li', {}, button));
    }
    shown += PAGE;
    more.hidden = shown >= selected.length;
  };
  const filter = (rule: string) => {
    selected = rule ? findings.filter(finding => finding.rule === rule) : findings;
    shown = 0;
    list.replaceChildren();
    grow();
    select(selected[0], list.querySelector('button')!);
  };
  const picker = h('select', { class: 'ifl-select', id: 'rule-filter', change: () => filter(picker.value) },
    h('option', { value: '' }, `All rules (${count(findings.length)})`),
    ...[...rules].sort((a, b) => b[1] - a[1]).map(([rule, total]) => h('option', { value: rule }, `${rule} (${count(total)})`)));
  filter('');
  return h('div', { class: 'stack' },
    findingsTotal > findings.length ? h('p', {}, `The receipt lists the first ${count(findings.length)} of ${count(findingsTotal)} findings.`) : null,
    h('div', { class: 'ifl-field filter' }, h('label', { class: 'ifl-label', for: 'rule-filter' }, 'Rule'), picker),
    h('div', { class: 'split' }, h('div', { class: 'findings-pane' }, list, more), inspector));
}
