/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyProcessingConfig, effectiveFederation, openProcessedModel, requestStillShown, resetProcessedModelRequestsForTests, startViewScope, takeProcessedModelRequest } from './processed-model';
import { onStartView, resetHostViewsForTests, type StartViewOutcome } from './host-view/host-view-bridge';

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
  it('names a failed secondary slot that never got its hash among the missing slots, and applies to the rest', () => {
    // The slot failed before its stored result was read: no processedModel hash on its row.
    assert.deepEqual(startViewScope(federation, [arch, { id: 'struct', loadState: 'error' }, { id: 'hvac', processedModel: { sha256: C }, loadState: 'complete' }]), { state: 'partial', missingSlots: ['struct'] });
    // Not for a model that loaded without a hash, nor for a failed primary: identity stays slot id plus hash.
    assert.deepEqual(startViewScope(federation, [arch, { id: 'struct', loadState: 'complete' }]), { state: 'none' });
    assert.deepEqual(startViewScope(federation, [{ id: 'arch', loadState: 'error' }, { id: 'struct', processedModel: { sha256: B }, loadState: 'complete' }]), { state: 'none' });
    // A failed row without a hash under an id that is not a slot is another model: not the request's.
    assert.deepEqual(startViewScope(federation, [arch, { id: 'user-file', loadState: 'error' }]), { state: 'none' });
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

describe('a configured view whose request is replaced before it was taken', () => {
  afterEach(() => { resetHostViewsForTests(); resetProcessedModelRequestsForTests(); });
  const view = { version: 1 as const, camera: { projection: 'perspective' as const, position: [0, 0, 10] as [number, number, number], direction: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] } };
  it('ends as superseded (dropped), exactly once, when the host opens another model right after mount', () => {
    const outcomes: StartViewOutcome[] = [];
    onStartView((outcome) => { outcomes.push(outcome); });
    applyProcessingConfig({ server: { url: '/srv' }, open: { processedModel: { sha256: 'a'.repeat(64), bytes: 1, name: 'a.ifc' }, view } });
    openProcessedModel({ sha256: 'b'.repeat(64), bytes: 1, name: 'b.ifc' }); // before the viewer took the configured request
    assert.deepEqual(outcomes, [{ state: 'dropped' }]);
    openProcessedModel({ sha256: 'c'.repeat(64), bytes: 1, name: 'c.ifc' }); // the replacement carried no view: nothing more to report
    assert.deepEqual(outcomes, [{ state: 'dropped' }]);
    const taken = takeProcessedModelRequest();
    assert.ok(taken && 'sha256' in taken && taken.sha256 === 'c'.repeat(64));
  });

  it('ends as superseded (dropped) when an explicit start model overrides the configured one', () => {
    const outcomes: StartViewOutcome[] = [];
    onStartView((outcome) => { outcomes.push(outcome); });
    applyProcessingConfig(
      { server: { url: '/srv' }, open: { federation: { id: 'f', slots: [{ slot: 'arch', label: 'A', sha256: 'a'.repeat(64), bytes: 1, name: 'a.ifc', visible: true }] }, view } },
      { sha256: 'b'.repeat(64), bytes: 1, name: 'b.ifc' }, // mountViewer({ processedModel })
    );
    assert.deepEqual(outcomes, [{ state: 'dropped' }]);
    const taken = takeProcessedModelRequest();
    assert.ok(taken && 'sha256' in taken && taken.sha256 === 'b'.repeat(64), 'the explicit model opens');
  });
});
