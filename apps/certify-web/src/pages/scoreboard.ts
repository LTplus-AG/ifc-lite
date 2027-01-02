/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { bytes, code, count, fill, h, table } from '../dom.js';

type Outcome = { outcome: 'accepted'; ms: number } | { outcome: 'refused' | 'unsupported' };

export interface Scoreboard {
  format: 'ifc-certify-scoreboard/v1';
  method: { cpu: string; runs: number; timing: string; release: string };
  totals: { models: number; bytes: number; records: number; sameRecords: number };
  speed: { models: number; bytes: number; tools: Array<{ id: string; label: string; scope: string; ms: number; megabytesPerSecond: number }> };
  references: Array<{ model: string; schema: string; reference: string; verified: number; other: number; matched: number; breakdown: Array<{ rule: string; count: number }> }>;
  cases: Array<{ id: string; title: string; kind: string; rule: string; summary: string; evidence: { label: string; code: string }; verified: string; other: string }>;
  models: Array<{ name: string; sha256: string; schema: string; bytes: number; records: number; sameRecords: boolean; checks: Record<string, Outcome> }>;
}

/** Horizontal bars of one measure. Each row carries its label and value as text, so the bar itself is decoration. */
export function bars(rows: ReadonlyArray<{ label: string; note?: string; value: number; text: string; title: string }>): HTMLElement {
  const most = Math.max(...rows.map(row => row.value));
  return h('ul', { class: 'bars' }, ...rows.map(({ label, note, value, text, title }) => {
    const fillBar = h('span', { class: 'bar' });
    fillBar.style.width = `${(value / most) * 100}%`;
    return h('li', { title }, h('span', { class: 'bar-label' }, label, note ? h('small', {}, note) : null), h('span', { class: 'track', 'aria-hidden': 'true' }, fillBar), h('span', { class: 'bar-value' }, text));
  }));
}

const show = (outcome: Outcome | undefined): string => (!outcome ? '' : outcome.outcome === 'accepted' ? `${outcome.ms.toFixed(2)}` : outcome.outcome);

type Column = 'name' | 'schema' | 'bytes' | 'records';

export function modelTable(models: Scoreboard['models']): HTMLElement {
  const host = h('div', {});
  let order: { column: Column; up: boolean } = { column: 'records', up: false };
  const search = h('input', { class: 'ifl-input', id: 'model-search', type: 'search', placeholder: 'File name', input: () => draw() });
  const schema = h('select', { class: 'ifl-select', id: 'model-schema', change: () => draw() },
    h('option', { value: '' }, 'All schemas'), ...[...new Set(models.map(model => model.schema))].sort().map(name => h('option', {}, name)));
  const draw = () => {
    const { column, up } = order;
    const rows = models
      .filter(model => model.name.toLowerCase().includes(search.value.toLowerCase()) && (!schema.value || model.schema === schema.value))
      .sort((a, b) => (typeof a[column] === 'number' ? Number(a[column]) - Number(b[column]) : String(a[column]).localeCompare(String(b[column]), 'en')) * (up ? 1 : -1));
    const view = table(
      ['File', 'Schema', { text: 'Size', number: true }, { text: 'Records', number: true }, 'Same records', { text: 'Parse ms', number: true }, { text: 'Types ms', number: true }],
      rows.map(({ name, schema: declared, bytes: size, records, sameRecords, checks }) =>
        [name, declared, bytes(size), count(records), sameRecords ? 'yes' : 'no', show(checks['ifc-parse']), show(checks.typecli)]), 'Files');
    const heads = view.querySelectorAll('th');
    (['name', 'schema', 'bytes', 'records'] as const).forEach((name, i) => {
      if (name === column) heads[i].setAttribute('aria-sort', up ? 'ascending' : 'descending');
      const label = heads[i].textContent;
      fill(heads[i], h('button', { type: 'button', class: 'sort', click: () => { order = { column: name, up: name === column ? !up : name === 'name' || name === 'schema' }; draw(); host.querySelectorAll<HTMLButtonElement>('.sort')[i].focus(); } },
        label, name === column ? (up ? ' ↑' : ' ↓') : ''));
    });
    fill(host, h('p', { class: 'ifl-hint', role: 'status' }, `${rows.length} of ${models.length} files`), view);
  };
  draw();
  return h('div', { class: 'stack' },
    h('div', { class: 'filters' },
      h('div', { class: 'ifl-field' }, h('label', { class: 'ifl-label', for: 'model-search' }, 'Search'), search),
      h('div', { class: 'ifl-field' }, h('label', { class: 'ifl-label', for: 'model-schema' }, 'Schema'), schema)),
    host);
}

export async function scoreboardPage(): Promise<HTMLElement> {
  const response = await fetch('/scoreboard-data.json');
  if (!response.ok) throw new Error(`The data cannot be loaded (status ${response.status})`);
  const { format, method, totals, speed, references, cases, models } = (await response.json()) as Scoreboard;
  if (format !== 'ifc-certify-scoreboard/v1') throw new Error(`The data has the unknown format ${String(format)}`);
  return h('div', { class: 'stack' },
    h('section', { class: 'hero' },
      h('h1', {}, `${count(totals.models)} public files, ${count(totals.records)} records`),
      h('p', { class: 'lead' }, `The verified parser and the IFClite parser in Rust, which share no code, read the same number of records in ${count(totals.sameRecords)} of ${count(totals.models)} files.`)),
    h('h2', {}, 'Agreement with IfcOpenShell'),
    ...references.map(({ model, reference, verified, other, matched, breakdown }) => h('div', { class: 'stack' },
      h('p', {}, code(model), `: ${count(verified)} findings from the verified programs and ${count(other)} from ${reference}. ${count(matched)} of them are the same rule on the same instance.`),
      bars(breakdown.map(({ rule, count: value }) => ({ label: rule, value, text: count(value), title: `${rule}: ${count(value)} findings, reported by both` }))))),
    h('h2', {}, 'Where answers differ'),
    h('div', { class: 'cases' }, ...cases.map(({ id, title, kind, rule, summary, evidence, verified, other }) => h('article', { id, class: 'stack' },
      h('p', { class: 'kind' }, `${kind} · ${rule}`), h('h3', {}, title), h('p', {}, summary),
      h('figure', { class: 'span' }, h('figcaption', {}, evidence.label), h('pre', { tabindex: 0 }, evidence.code)),
      h('dl', {}, h('dt', {}, 'Verified programs'), h('dd', {}, verified), h('dt', {}, 'Other tools'), h('dd', {}, other))))),
    h('h2', {}, 'Speed'),
    h('p', {}, `Megabytes per second over the ${count(speed.models)} files (${bytes(speed.bytes)}) that every program accepts. The programs do different amounts of work, as noted for each.`),
    bars(speed.tools.map(({ label, scope, megabytesPerSecond, ms }) => ({ label, note: scope, value: megabytesPerSecond, text: `${megabytesPerSecond} MB/s`, title: `${label}: ${count(Math.round(ms))} ms in total` }))),
    h('p', { class: 'ifl-hint' }, `${method.cpu}. ${method.timing} ${method.runs} runs. Release ${method.release.slice(0, 12)}.`),
    h('h2', {}, 'All files'),
    h('p', {}, '“Unsupported” means that there are no verified tables for the declared schema. “Refused” means that the file is broken: see the third case above.'),
    modelTable(models));
}
