/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** IDS-033: a refused edit's remedies are new batches that pass the gate, not bypasses of it. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkOps } from '@ifc-lite/ids-authoring';
import { wallFixture } from '@/test/ids-studio-fixture';
import { declarePsetOp, setFieldOp } from './ops';
import { withCandidate, withCustomDeclaration } from './rejection';

describe('gate rejection remedies', () => {
  it('substitutes a ranked candidate where the issue points, and the gate then accepts the batch', async () => {
    const { contexts, doc, propertyId } = await wallFixture();
    const ops = [setFieldOp(propertyId, 'property.baseName', { kind: 'equals', value: 'FireRatng' })];
    const refused = checkOps(ops, doc, contexts.gate);
    assert.equal(refused.ok, false);
    const issue = refused.issues[0];
    const fixed = withCandidate(ops, issue, issue.candidates[0].value);
    assert.ok(fixed);
    assert.notEqual(fixed[0].opId, ops[0].opId, 'a resubmission is a new batch');
    assert.equal(checkOps(fixed, doc, contexts.gate).ok, true);
  });

  it('declares an undeclared custom property set only on request, then the same batch passes', async () => {
    const { contexts, doc, propertyId } = await wallFixture();
    const ops = [setFieldOp(propertyId, 'property.propertySet', { kind: 'equals', value: 'Acme_FireSafety' })];
    const refused = checkOps(ops, doc, contexts.gate);
    const issue = refused.issues.find((i) => i.code === 'GATE-CUST-001');
    assert.ok(issue, 'the gate refuses an undeclared custom set');
    const declared = withCustomDeclaration(ops, issue);
    assert.ok(declared);
    assert.equal(declared[0].kind, 'meta.custom.declarePset');
    assert.equal(checkOps(declared, doc, contexts.gate).ok, true);
    assert.equal(withCustomDeclaration(ops, { ...issue, code: 'GATE-PROP-001' }), null, 'only for GATE-CUST-001');
  });

  it('declines to substitute when the issue does not point at a literal', async () => {
    const { propertyId } = await wallFixture();
    const ops = [setFieldOp(propertyId, 'property.value', { kind: 'oneOf', values: ['a'] })];
    assert.equal(withCandidate(ops, { ok: false, code: 'GATE-VAL-001', path: 'ops[0].payload.value', message: '', candidates: [], opIndex: 0 }, 'x'), null);
    assert.equal(withCandidate(ops, { ok: false, code: 'GATE-VAL-001', path: 'nonsense', message: '', candidates: [], opIndex: 0 }, 'x'), null);
  });

  it('substitutes plain string payload literals without mutating input ops', () => {
    const ops = [declarePsetOp('Pset_Reserved')];
    const fixed = withCandidate(
      ops,
      { ok: false, code: 'GATE-CUST-002', path: 'ops[0].payload.decl.name', message: '', candidates: [], opIndex: 0 },
      'Project_Custom',
    );
    assert.ok(fixed);
    assert.equal(fixed.length, 1);
    assert.equal(fixed[0].kind, 'meta.custom.declarePset');
    assert.equal(fixed[0].payload.decl.name, 'Project_Custom');
    assert.notEqual(fixed[0].opId, ops[0].opId);
    assert.equal(ops[0].kind, 'meta.custom.declarePset');
    assert.equal(ops[0].payload.decl.name, 'Pset_Reserved', 'input batch is not mutated');
  });

  it('declines op envelope fields, prototype segments, and out-of-range op indices', async () => {
    const { propertyId } = await wallFixture();
    const ops = [setFieldOp(propertyId, 'property.baseName', { kind: 'equals', value: 'FireRatng' })];
    const issue = (path: string) => ({ ok: false as const, code: 'GATE-VAL-001' as const, path, message: '', candidates: [], opIndex: 0 });
    assert.equal(withCandidate(ops, issue('ops[0].kind'), 'spec.remove'), null);
    assert.equal(withCandidate(ops, issue('ops[0].opId'), '00000000-0000-7000-8000-000000000000'), null);
    assert.equal(withCandidate(ops, issue('ops[0].payload'), 'x'), null);
    assert.equal(withCandidate(ops, issue('ops[0].payload.__proto__.toString'), 'x'), null);
    assert.equal(withCandidate(ops, issue('ops[0].payload.constructor.name'), 'x'), null);
    assert.equal(withCandidate(ops, issue('ops[0].payload.value.prototype'), 'x'), null);
    assert.equal(withCandidate(ops, issue('ops[1].payload.value'), 'FireRating'), null);
  });
});
