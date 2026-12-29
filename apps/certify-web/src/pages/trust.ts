/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { code, count, fill, h, table, tabs, titleBlock } from '../dom.js';

interface Counted { files: number; lines: number }

export interface Trust {
  format: 'ifc-certify-trust/v1';
  commit: string;
  rattleCommit: string;
  manifestSha256: string;
  source: { programs: Counted; proofs: Counted };
  axioms: { targets: number; declaring: number };
  foreignCode: number;
  libraries: { count: number; total: number };
  entryPoints: { count: number; total: number };
  rules: Array<{ schema: string; compiled: number; total: number }>;
  controls: Array<{ crate: string; name: string; function: string; before: string; after: string }>;
  artifacts: Array<{ name: string; sha256: string; kind: 'program' | 'rules' | 'evidence' }>;
  buildLog: string;
}

/** What a reader has to trust, next to what the proofs settle. */
const BOUNDARY: Array<[string, string]> = [
  ['Rattle’s proof checker, compiler and standard library', 'A mistake there could accept a wrong proof or miscompile a program. The version is pinned.'],
  ['The Linux kernel and the processor', 'The proofs are about the machine code on an ideal x86-64 machine. A program can still run out of memory.'],
  ['The rule tables', 'The shipped .wherebin (1,403 of 1,404) and .typebin bundles are compiled directly from the .exp schemas by the total Rattle compilers ifc-expwhere and ifc-exptype (zero Python). Complex predicate patterns and schema-function checksums in expwhere are tested in addition to their structural proofs.'],
  ['The specifications', 'The proofs show that the programs meet their specifications. That a specification says what the IFC standard means is for people to review.'],
  ['The adapter', 'Ordinary TypeScript starts the programs, names their numbered rules and writes the messages. It cross-checks their totals.'],
  ['This service', 'Its signature says that this service ran those programs. If you do not want to rely on that, run the same binaries yourself.'],
];

function controls(rows: Trust['controls']): HTMLElement {
  const host = h('div', {});
  const picker = h('select', { class: 'ifl-select', id: 'control-crate', change: () => draw() },
    h('option', { value: '' }, `All libraries (${rows.length})`), ...[...new Set(rows.map(row => row.crate))].map(crate => h('option', {}, crate)));
  const draw = () => fill(host, table(['Library', 'Planted mistake', 'Original', 'Changed to'],
    rows.filter(row => !picker.value || row.crate === picker.value).map(row => [code(row.crate), `${row.name} (${row.function})`, code(row.before.trim()), code(row.after.trim())]), 'Negative controls'));
  draw();
  return h('div', { class: 'stack' },
    h('p', {}, 'A proof that accepts anything is worth nothing. So each row changes one expression of a program and leaves its specification alone. The proof checker must then refuse the program, at the expected place. It did so in every row.'),
    h('div', { class: 'ifl-field filter' }, h('label', { class: 'ifl-label', for: 'control-crate' }, 'Library'), picker), host);
}

export async function trustPage(): Promise<HTMLElement> {
  const response = await fetch('/trust-data.json');
  if (!response.ok) throw new Error(`The data cannot be loaded (status ${response.status})`);
  const data = (await response.json()) as Trust;
  if (data.format !== 'ifc-certify-trust/v1') throw new Error(`The data has the unknown format ${String(data.format)}`);
  const { source, axioms, libraries, entryPoints, rules } = data;
  return h('div', { class: 'stack' },
    h('section', { class: 'hero' },
      h('img', { src: '/logo/ifc-rattle-badge.svg', alt: 'ifc-rattle: Proved · 0 Axioms', width: '240', height: '86', style: 'display:block;margin-bottom:0.75rem;max-width:100%;height:auto' }),
      h('h1', {}, 'What is proved, and what is not'),
      h('p', { class: 'lead' }, 'The checks are written in Rattle, a language in which a program comes with a machine-checked proof about every possible input. This page lists the evidence and its limits.')),
    titleBlock([
      ['Programs (.rt)', `${count(source.programs.lines)} lines`], ['Specifications and proofs (.antt)', `${count(source.proofs.lines)} lines`],
      ['Axioms added', `${count(axioms.declaring)} in ${count(axioms.targets)} build files`], ['Foreign code linked', count(data.foreignCode)],
      ['Libraries declared total', `${libraries.total} of ${libraries.count}`],
      ...rules.map(({ schema, compiled, total }) => [`WHERE rules of ${schema}`, `${count(compiled)} of ${count(total)}`] as const),
    ]),
    h('h2', {}, 'What “proved” means here'),
    h('ul', {},
      h('li', {}, h('strong', {}, 'No missed or invented finding, by its specification. '), 'For any file, the parser returns exactly the records of the grammar, or the exact place where the file departs from it. The rule checks return exactly the verdicts their specification defines.'),
      h('li', {}, h('strong', {}, 'Always an answer. '), `All ${libraries.count} libraries are declared total: they end without a crash on every input. The ${entryPoints.count} small main programs, which only read input and write output, are not.`),
      h('li', {}, h('strong', {}, 'Exact numbers. '), 'Coordinates are never rounded. A placement that needs a square root is reported as irrational instead of being approximated.')),
    h('h2', {}, 'What you still have to trust'),
    table(['Part', 'Why'], BOUNDARY.map(([part, why]) => [h('strong', {}, part), why]), 'Trusted parts'),
    h('h2', {}, 'Evidence'),
    tabs('Evidence', [
      { name: `Negative controls (${data.controls.length})`, build: () => controls(data.controls) },
      {
        name: `Files (${data.artifacts.length})`,
        build: () => h('div', { class: 'stack' },
          h('p', {}, 'A receipt names the programs that ran by these hashes. The service compares them before every check.'),
          h('p', {}, 'SHA-256 of the manifest: ', h('span', { class: 'hash' }, data.manifestSha256)),
          table(['Name', 'Kind', 'SHA-256'], data.artifacts.map(({ name, kind, sha256 }) => [code(name), kind, h('span', { class: 'hash' }, sha256)]), 'Files of the release')),
      },
      { name: 'Build log', build: () => h('div', { class: 'stack' }, h('p', {}, `rattle-ifc ${data.commit}, built with Rattle ${data.rattleCommit}.`), h('pre', { class: 'tall', tabindex: 0 }, data.buildLog)) },
    ]));
}
