/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveFederation, requestStillShown, startViewScope } from './processed-model';

describe('requestStillShown (the start view applies only to the request\'s own models)', () => {
  const A = 'a'.repeat(64), B = 'b'.repeat(64);
  const single = { sha256: A, bytes: 1, name: 'a.ifc' };
  const federation = { kind: 'federation' as const, id: 'f', slots: [
    { slot: 'arch', label: 'A', sha256: A, bytes: 1, name: 'a.ifc', visible: true },
    { slot: 'struct', label: 'S', sha256: B, bytes: 1, name: 'b.ifc', visible: true },
  ] };
  const SINGLE_ID = 'processed:' + A;
  it('holds for the configured single model alone, under its stable id', () => {
    assert.equal(requestStillShown(single, [{ id: SINGLE_ID, processedModel: { sha256: A } }]), true);
  });
  it('fails for a model with the right hash under another id (hash alone is never identity)', () => {
    assert.equal(requestStillShown(single, [{ id: 'm1', processedModel: { sha256: A } }]), false);
  });
  it('fails for a single model once a user file joined, even one added before its load finished', () => {
    assert.equal(requestStillShown(single, [{ id: SINGLE_ID, processedModel: { sha256: A } }, { id: 'user-file' }]), false);
    assert.equal(requestStillShown(single, [{ id: 'user-file' }]), false);
    assert.equal(requestStillShown(single, []), false);
  });
  it('holds for a federation\'s slots and fails when anything else is open', () => {
    const slots = [{ id: 'arch', processedModel: { sha256: A } }, { id: 'struct', processedModel: { sha256: B } }];
    assert.equal(requestStillShown(federation, slots), true);
    assert.equal(requestStillShown(federation, [...slots, { id: 'user-file' }]), false);
    assert.equal(requestStillShown(federation, [{ id: 'struct', processedModel: { sha256: B } }]), false, 'primary gone');
  });
  it('matches slots by id and hash, so two slots holding the same result are not confused', () => {
    const twins = { ...federation, slots: [{ ...federation.slots[0] }, { ...federation.slots[1], sha256: A }] };
    assert.equal(requestStillShown(twins, [{ id: 'struct', processedModel: { sha256: A } }]), false, 'the primary arch is gone though struct has its hash');
    assert.equal(requestStillShown(twins, [{ id: 'arch', processedModel: { sha256: A } }, { id: 'struct', processedModel: { sha256: A } }]), true);
    assert.equal(requestStillShown(federation, [{ id: 'arch', processedModel: { sha256: A } }, { id: 'struct', processedModel: { sha256: A } }]), false, 'struct holds another result than its slot names');
  });
});

describe('startViewScope: a single model', () => {
  const A = 'a'.repeat(64);
  const single = { sha256: A, bytes: 1, name: 'a.ifc' };
  it('is none, never complete, when its load failed', () => {
    assert.deepEqual(startViewScope(single, [{ id: 'processed:' + A, processedModel: { sha256: A }, loadState: 'error' }]), { state: 'none' });
    assert.deepEqual(startViewScope(single, [{ id: 'processed:' + A, processedModel: { sha256: A }, loadState: 'complete' }]), { state: 'complete' });
  });
});

describe('startViewScope', () => {
  const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
  const federation = { kind: 'federation' as const, id: 'f', slots: [
    { slot: 'arch', label: 'A', sha256: A, bytes: 1, name: 'a.ifc', visible: true },
    { slot: 'struct', label: 'S', sha256: B, bytes: 1, name: 'b.ifc', visible: true },
    { slot: 'hvac', label: 'H', sha256: C, bytes: 1, name: 'c.ifc', visible: true },
  ] };
  const arch = { id: 'arch', processedModel: { sha256: A }, loadState: 'complete' };
  it('is complete only when every slot loaded', () => {
    assert.deepEqual(startViewScope(federation, [arch, { id: 'struct', processedModel: { sha256: B }, loadState: 'complete' }, { id: 'hvac', processedModel: { sha256: C }, loadState: 'complete' }]), { state: 'complete' });
  });
  it('is partial, naming the slots that failed or never started, when the primary loaded but others did not', () => {
    assert.deepEqual(startViewScope(federation, [arch, { id: 'struct', processedModel: { sha256: B }, loadState: 'error' }]), { state: 'partial', missingSlots: ['struct', 'hvac'] });
  });
  it('is none when the request is no longer what is open', () => {
    assert.deepEqual(startViewScope(federation, [arch, { id: 'user-file', loadState: 'complete' }]), { state: 'none' });
  });
});

describe('effectiveFederation (what the viewer opens, and what the bridge pins runs to)', () => {
  const federation = { id: 'f', slots: [{ slot: 'arch', label: 'A', sha256: 'a'.repeat(64), bytes: 1, name: 'a.ifc', visible: true }] };
  const config = { open: { federation } };
  it('is the configured federation without an explicit start model', () => {
    assert.equal(effectiveFederation(config), federation);
  });
  it('is none when an explicit start model overrides the configuration', () => {
    assert.equal(effectiveFederation(config, { sha256: 'b'.repeat(64), bytes: 1, name: 'b.ifc' }), undefined);
  });
});
