/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The parts of a receipt that the check and the verify page both show. */

import type { CertifyReceipt, ReceiptVerdict } from '@ifc-lite/certify-receipt/browser';
import { bytes, code, count, h, table, titleBlock } from './dom.js';

const VERDICTS: Record<ReceiptVerdict, { style: string; word: string; line: string }> = {
  pass: { style: 'ifl-chip--pass', word: 'Pass', line: 'Every check ran to the end and found nothing.' },
  fail: { style: 'ifl-chip--fail', word: 'Fail', line: 'The file breaks rules of its schema.' },
  incomplete: { style: 'ifl-chip--warn', word: 'Incomplete', line: 'This file was not fully checked. This is not a pass.' },
  unsupported: { style: 'ifl-chip--warn', word: 'Unsupported', line: 'There are no verified rules for this schema. IFC4 and IFC4X3 are covered.' },
};

export function verdictBanner({ verdict, findingsTotal }: CertifyReceipt): HTMLElement {
  const { style, word, line } = VERDICTS[verdict];
  const total = verdict === 'fail' ? `${count(findingsTotal)} ${findingsTotal === 1 ? 'finding' : 'findings'}. ` : '';
  return h('div', { class: 'verdict' }, h('span', { class: `ifl-chip verdict__chip ${style}` }, word), h('p', {}, total + line));
}

export function facts({ model, issuer, issuedAt, verifier, coverage }: CertifyReceipt): HTMLElement {
  return titleBlock([
    ['SHA-256', h('span', { class: 'hash' }, model.sha256)],
    ['Size', `${bytes(model.bytes)}, ${count(coverage.records)} records`],
    ['Schema', model.schema ?? `${model.declaredSchema.join(', ') || 'none declared'} (no verified rules)`],
    ['View definition claimed', model.headerViewDefinition ?? 'none'],
    ['Issued', `${new Date(issuedAt).toLocaleString()} by ${issuer}`],
    ['Verifier', h('span', { class: 'hash' }, `rattle-ifc ${verifier.rattleIfcCommit.slice(0, 12)}`)],
  ]);
}

const CHECKS: Record<string, string> = {
  integrity: 'STEP syntax, unique ids, references', 'field-ledger': 'Attribute count, mandatory and derived attributes, signs', 'shape-wr11': 'IfcShapeModel.WR11',
  inverse: 'INVERSE cardinalities', unique: 'UNIQUE rules', 'single-project': 'One IfcProject', placement: 'Local placements, exact', 'entity-where': 'Entity WHERE rules',
  'attribute-type': 'Attribute value types',
};

/** Nothing to list under findings, so the reasons are the result. */
export const reasonsFirst = ({ verdict, findingsTotal }: CertifyReceipt): boolean => verdict === 'incomplete' && findingsTotal === 0;

export function coverageView(receipt: CertifyReceipt): HTMLElement {
  const { coverage, verifier } = receipt;
  const { placements } = coverage;
  const list = (title: string, items: readonly string[]) => (items.length ? h('div', {}, h('h3', {}, title), h('ul', {}, ...items.map(item => h('li', {}, item)))) : null);
  const reasons = list('No answer', coverage.notEvaluated), first = reasonsFirst(receipt);
  return h('div', { class: 'stack' },
    first ? reasons : null,
    titleBlock([
      ['WHERE rules', `${count(coverage.whereCompiled)} of ${count(coverage.whereTotal)}`],
      ['Applied', `${count(coverage.whereApplications)} times, ${count(coverage.whereUnknown)} unknown`],
      ['Attribute values', count(coverage.fields)],
      ['Placements', `${count(placements.total)}: ${count(placements.rational)} rational, ${count(placements.irrational)} irrational, ${count(placements.errors)} wrong`],
    ]),
    table(['Check', 'Result'], Object.entries(coverage.checks).map(([check, status]) => [CHECKS[check] ?? check, status]), 'Checks'),
    first ? null : reasons,
    list('WHERE rules without a verified program', coverage.skippedRules),
    list('Outside this check', coverage.outOfScope),
    h('h3', {}, 'Programs and rule tables that ran'),
    table(['Name', 'SHA-256'], Object.entries({ ...verifier.binarySha256s, ...verifier.bundleSha256s }).map(([name, hash]) => [code(name), h('span', { class: 'hash' }, hash)]), 'Programs'));
}
