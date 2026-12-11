/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `device_loss_recovery_failed` used to carry only `reason`, so the 31 field
 * `device-init-failed` events of one month could not say which step failed.
 * These tests run the event through the real `scrubEvent`, because a key the
 * scrubber deletes passes every test that stubs `capture` above it.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceRecoveryResult } from '@ifc-lite/renderer';
import { posthog } from '@/lib/analytics';
import { scrubEvent } from '@/lib/analytics-scrub.js';
import { resetDeviceLossReportForTests, subscribeViewportHealth, type ViewportHealthSource } from './device-loss-report.js';
import { startDeviceLossRecovery, type DeviceRecoveryAttempts } from './device-loss-recovery.js';
import { recoveryFailureProperties } from './device-loss-recovery-failure.js';

type Failure = Extract<DeviceRecoveryResult, { ok: false }>;

let events: Array<{ event: string; props: Record<string, unknown> }> = [];
const realCapture = posthog.capture;
const realCaptureException = posthog.captureException;
const realWarn = console.warn;

beforeEach(() => {
  resetDeviceLossReportForTests();
  events = [];
  posthog.capture = ((event: string, props?: Record<string, unknown>) => {
    events.push({ event, props: props ?? {} });
  }) as typeof posthog.capture;
  posthog.captureException = (() => undefined) as unknown as typeof posthog.captureException;
  console.warn = () => undefined;
});

afterEach(() => {
  posthog.capture = realCapture;
  posthog.captureException = realCaptureException;
  console.warn = realWarn;
});

function source(results: Failure[], vendor?: string) {
  let lost: ((info: { message: string; reason: string }) => void) | null = null;
  const queue = [...results];
  const renderer: ViewportHealthSource = {
    onDeviceLost: (listener) => { lost = listener; return () => { lost = null; }; },
    onPersistentRenderDegradation: () => () => undefined,
    recoverDevice: async () => queue.shift() ?? results[results.length - 1],
    getAdapterInfo: () => (vendor ? { vendor } : null),
  };
  return {
    renderer,
    lose: () => lost?.({ message: 'A valid external Instance reference no longer exists.', reason: 'unknown' }),
  };
}

async function failureEvent(): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100 && !events.some((e) => e.event === 'device_loss_recovery_failed'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const captured = events.find((e) => e.event === 'device_loss_recovery_failed');
  assert.ok(captured, 'the failed recovery must be captured');
  events = events.filter((e) => e !== captured);
  const scrubbed = scrubEvent({ event: captured.event, properties: { ...captured.props } });
  return scrubbed?.properties ?? {};
}

describe('device_loss_recovery_failed carries what failed', () => {
  it('#12980 retains the failure handler only for the recovery that captured it', async () => {
    const h = source([{ ok: false, reason: 'cold-restore-failed' }]);
    let retired = 0;
    let handler: (() => void) | undefined = () => { retired++; };
    const unsubscribe = subscribeViewportHealth(h.renderer, undefined, undefined, () => handler);
    try {
      h.lose();
      handler = undefined; // a model opened before the pending recovery finished
      await failureEvent();
      assert.equal(retired, 1);
      h.lose(); // a later device loss on an active viewport has no prewarm handler
      await failureEvent();
      assert.equal(retired, 1);
    } finally {
      unsubscribe();
    }
  });

  it('keeps both attempts\' error text and the GPU context through the real scrubber', async () => {
    // The shape a forced second GPU-process crash produced in Chrome: no adapter, twice.
    const h = source([
      { ok: false, reason: 'device-init-failed', error: new DOMException('No adapter yet', 'OperationError') },
      { ok: false, reason: 'device-init-failed', error: new Error('Failed to get GPU adapter') },
    ], 'nvidia');
    const unsubscribe = subscribeViewportHealth(h.renderer);
    try {
      h.lose();
      h.renderer.getAdapterInfo = () => null; // no replacement adapter: the vendor must come from the loss
      const props = await failureEvent();
      assert.equal(props.reason, 'device-init-failed');
      assert.equal(props.recovery_error_kind, 'Error');
      assert.equal(props.recovery_error_detail, 'Failed to get GPU adapter');
      assert.equal(props.recovery_first_reason, 'device-init-failed');
      assert.equal(props.recovery_first_error_kind, 'OperationError');
      assert.equal(props.recovery_first_error_detail, 'No adapter yet');
      assert.equal(props.recovery_attempts, 2);
      assert.equal(typeof props.recovery_episode, 'number');
      assert.ok(typeof props.recovery_elapsed_ms === 'number' && props.recovery_elapsed_ms >= 0);
      assert.equal(props.gpu_vendor, 'nvidia');
      assert.equal(typeof props.ms_since_page_load, 'number');
    } finally {
      unsubscribe();
    }
  });

  it('numbers episodes per document, which is the scope Chrome limits adapters by', async () => {
    const h = source([{ ok: false, reason: 'cold-restore-failed', error: new Error('scene') }]);
    const unsubscribe = subscribeViewportHealth(h.renderer);
    try {
      h.lose();
      const first = await failureEvent();
      h.lose();
      const second = await failureEvent();
      assert.equal(second.recovery_episode, Number(first.recovery_episode) + 1);
      assert.equal(first.recovery_attempts, 1, 'a non-retryable reason is not retried');
      assert.equal(first.recovery_first_reason, undefined);
    } finally {
      unsubscribe();
    }
  });

  it('removes a file name from recovery error text', async () => {
    const h = source([{ ok: false, reason: 'scene-restore-failed', error: new Error('could not restore Tower.ifc after loss') }]);
    const unsubscribe = subscribeViewportHealth(h.renderer);
    try {
      h.lose();
      const props = await failureEvent();
      assert.equal(String(props.recovery_error_detail).includes('Tower'), false);
      assert.match(String(props.recovery_error_detail), /\[file\]/);
    } finally {
      unsubscribe();
    }
  });

  it('removes the folders of a file path from recovery error text', () => {
    const attempts = { episode: 1, attempts: 1, elapsedMs: 0 };
    for (const path of ['/clients/acme/Tower.ifc', '/clients/acme corp/Tower.ifc', 'C:\\clients\\acme\\Tower.ifc', 'clients/acme/Tower.ifc']) {
      const props = recoveryFailureProperties(
        { ok: false, reason: 'scene-restore-failed', error: new Error(`could not restore ${path} after loss`) },
        attempts,
      );
      const detail = String(props.recovery_error_detail);
      assert.equal(/acme|clients|Tower/.test(detail), false, detail);
      assert.match(detail, /\[file\]/);
    }
  });

  it('removes a non-ASCII file name from recovery error text', () => {
    const props = recoveryFailureProperties(
      { ok: false, reason: 'scene-restore-failed', error: new Error('while loading 東京塔.ifc') },
      { episode: 1, attempts: 1, elapsedMs: 0 },
    );
    assert.equal(props.recovery_error_detail, 'while loading [file]');
  });

  it('reports one context snapshot for the loss and the failed recovery', async () => {
    const h = source([{ ok: false, reason: 'cold-restore-failed', error: new Error('scene') }]);
    let builds = 0;
    const unsubscribe = subscribeViewportHealth(h.renderer, () => ({ gpu_vendor: `vendor-${++builds}` }));
    try {
      h.lose();
      const props = await failureEvent();
      assert.equal(builds, 1);
      assert.equal(props.gpu_vendor, 'vendor-1');
    } finally {
      unsubscribe();
    }
  });

  it('reads the message of a GPU error, which is not a JavaScript Error', () => {
    class GPUValidationError { message = 'Invalid pipeline'; }
    const props = recoveryFailureProperties(
      { ok: false, reason: 'device-init-failed', error: new GPUValidationError() },
      { episode: 1, attempts: 1, elapsedMs: 0 },
    );
    assert.equal(props.recovery_error_kind, 'GPUValidationError');
    assert.equal(props.recovery_error_detail, 'Invalid pipeline');
  });

  it('bounds browser-supplied text and survives a non-Error rejection', async () => {
    let attempts: DeviceRecoveryAttempts | undefined;
    const run = startDeviceLossRecovery(
      { recoverDevice: async () => { throw 'x'.repeat(1000); } },
      { recovered: () => assert.fail('must fail'), failed: (_result, info) => { attempts = info; } },
      async () => undefined,
    );
    const result = await run.promise;
    if (result.ok || !attempts) return assert.fail('must fail with attempts');
    const props = recoveryFailureProperties(result, attempts);
    assert.equal(props.recovery_error_kind, 'string');
    assert.equal(String(props.recovery_error_detail).length, 300);
    assert.equal(props.recovery_attempts, 2);
  });
});
