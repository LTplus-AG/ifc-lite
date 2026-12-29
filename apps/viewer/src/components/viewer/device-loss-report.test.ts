/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `onDeviceLost` subscriber (#2229).
 *
 * Before this, no part of apps/viewer subscribed to `renderer.onDeviceLost`,
 * so a GPU loss was invisible: the viewer stopped drawing, the user got no
 * explanation, and error tracking got either nothing (Chromium — the renderer
 * contains the loss silently) or an untagged uncaught DOMException (Safari).
 * These tests pin what the subscriber must do, and that it stays cheap enough
 * to be safe on a path that fires from inside the renderer's listener loop.
 */

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { RenderDegradationInfo } from '@ifc-lite/renderer';
import { posthog } from '@/lib/analytics';
import { scrubEvent } from '@/lib/analytics-scrub.js';
import { toast } from '@/components/ui/toast';
import { formatLocaleList } from '@/i18n/intlFormat';
import { registerLocale, resolve, setLocale } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { reportDeviceRecovery } from './device-loss-recovery-report.js';
import {
  reportDeviceLost,
  reportPersistentRenderDegradation,
  resetDeviceLossReportForTests,
  subscribeViewportHealth,
  type ViewportHealthSource,
} from './device-loss-report.js';

// The limit these tests pin: three automatic recoveries per rolling minute.
const RECOVERY_BUDGET_MAX = 3;

/** Verbatim Safari 26.5 wording from the #2229 PostHog frames. */
const SAFARI_LOST = 'The object is in an invalid state.';

interface Captured { err: unknown; props: Record<string, unknown> | undefined }

let captures: Captured[] = [];
let warnings: unknown[][] = [];
const realWarn = console.warn;
const realCapture = posthog.captureException;

beforeEach(() => {
  resetDeviceLossReportForTests();
  captures = [];
  warnings = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  posthog.captureException = ((err: unknown, props?: Record<string, unknown>) => {
    captures.push({ err, props });
  }) as typeof posthog.captureException;
});

afterEach(() => {
  console.warn = realWarn;
  posthog.captureException = realCapture;
});

describe('reportDeviceLost', () => {
  it('captures the loss tagged as device_lost, carrying reason and detail', () => {
    reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });

    assert.equal(captures.length, 1, 'the loss must reach error tracking');
    const props = captures[0].props ?? {};
    assert.equal(
      props.context,
      'device_lost',
      'without the tag the loss lands as an unattributable raw exception — the #2229 status quo',
    );
    assert.equal(props.device_lost_reason, 'render-exception');
    assert.equal(props.device_lost_detail, SAFARI_LOST);
    assert.match(
      String((captures[0].err as Error).message),
      /invalid state/i,
      'the GPU message must survive into the captured exception',
    );
  });

  it('reports once per loss episode, not once per listener call', () => {
    // A device can announce its death more than once (the sync throw latch AND
    // the async device.lost promise, on browsers that eventually resolve it),
    // and the component can remount. The user must not be toasted twice.
    for (let i = 0; i < 10; i++) {
      reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
    }
    assert.equal(captures.length, 1);
    assert.equal(warnings.length, 1);
  });

  it('never throws, even when error tracking itself fails', () => {
    // It runs inside the renderer's listener loop; a throw here would be
    // caught and logged there, but would still cost whatever the loss handler
    // does after it.
    posthog.captureException = (() => { throw new Error('posthog exploded'); }) as typeof posthog.captureException;
    assert.doesNotThrow(() => reportDeviceLost({ message: SAFARI_LOST, reason: 'unknown' }));
  });

  it('leaves a console breadcrumb naming the reason', () => {
    reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
    assert.equal(warnings.length, 1);
    assert.ok(
      warnings[0].some((a) => String(a).includes('render-exception')),
      'the reason distinguishes a synchronous Safari loss from an async device.lost one',
    );
  });

  it('groups every device loss under one fingerprint, whatever the driver said (#3767)', () => {
    // Without a capture-site fingerprint PostHog groups by type + message +
    // STACK, and both halves of that vary: the driver text is Dawn's (a D3D12
    // hang, a Vulkan VRAM exhaustion, a Metal timeout all word themselves
    // differently) and the stack names the hashed bundle, so it changes on
    // every deploy. #3767 and #3774 are the demonstration - the SAME
    // DXGI_ERROR_DEVICE_HUNG message, six hours apart, filed as two separate
    // GitHub issues. `stampFingerprint` in analytics-scrub cannot help: it only
    // fingerprints kinds `classifyLoadError` recognises, and a GPU loss is not
    // one, so the fingerprint has to be chosen here.
    const d3d12 = 'ID3D12Device::GetDeviceRemovedReason failed with DXGI_ERROR_DEVICE_HUNG (0x887A0006)';
    const vulkan = 'vkAllocateMemory failed with VK_ERROR_OUT_OF_DEVICE_MEMORY';

    reportDeviceLost({ message: d3d12, reason: 'unknown' });
    const first = scrubEvent({ event: '$exception', properties: { ...(captures[0].props ?? {}) } });
    resetDeviceLossReportForTests();
    reportDeviceLost({ message: vulkan, reason: 'unknown' });
    const second = scrubEvent({ event: '$exception', properties: { ...(captures[1].props ?? {}) } });

    assert.equal(first?.properties?.$exception_fingerprint, 'ifc-lite:device_lost:unknown');
    assert.equal(second?.properties?.$exception_fingerprint, 'ifc-lite:device_lost:unknown');
    // The driver text is not lost to the grouping - it stays queryable inside
    // the one issue, which is the whole trade.
    assert.equal(first?.properties?.device_lost_detail, d3d12);
    assert.equal(second?.properties?.device_lost_detail, vulkan);
  });

  it('separates loss reasons, and caps how many groups an engine can mint', () => {
    // The reason discriminates: a driver-side loss and Safari's synchronous
    // frame throw are different bugs with different fixes.
    reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
    const safari = scrubEvent({ event: '$exception', properties: { ...(captures[0].props ?? {}) } });
    assert.equal(safari?.properties?.$exception_fingerprint, 'ifc-lite:device_lost:render-exception');

    // But `info.reason` is half browser-supplied, and an unbounded fingerprint
    // is the bug this whole change exists to fix. Anything off the allowlist -
    // a future spec value, a non-conforming engine, a vendor putting driver
    // text where a reason belongs - folds into one bucket instead of minting a
    // group per wording.
    resetDeviceLossReportForTests();
    reportDeviceLost({ message: SAFARI_LOST, reason: 'GPUDevice was removed: 0x887A0006 (vendor text)' });
    const rogue = scrubEvent({ event: '$exception', properties: { ...(captures[1].props ?? {}) } });
    assert.equal(rogue?.properties?.$exception_fingerprint, 'ifc-lite:device_lost:other');
    assert.doesNotMatch(
      String(rogue?.properties?.$exception_fingerprint),
      /887A0006|vendor text/,
      'no engine-supplied text may ever reach a fingerprint',
    );
    // The raw reason still travels, so the fold costs nothing to triage.
    assert.equal(
      rogue?.properties?.device_lost_reason,
      'GPUDevice was removed: 0x887A0006 (vendor text)',
    );
  });

  it('carries the GPU detail THROUGH the real privacy scrubber, not just to the capture call', () => {
    // The trap this pins: every captured event passes `scrubEvent`
    // (`before_send`), which DELETES any property whose key contains `message`
    // as a `_`-delimited word. `device_lost_message` matched, so the detail was
    // dropped in production while the assertion above — which stubs
    // `captureException`, i.e. sits ABOVE the scrubber — stayed green.
    //
    // Asserting through the real scrubber is the only version of this test that
    // can fail if someone renames the key back into that word list.
    reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
    const props = { ...(captures[0].props ?? {}) };
    const sent = scrubEvent({ event: '$exception', properties: props });

    assert.ok(sent, 'the device-loss event must not be dropped as third-party noise');
    assert.equal(
      sent.properties?.device_lost_detail,
      SAFARI_LOST,
      'the GPU text must survive before_send — without it the issue is untriageable',
    );
    assert.equal(
      sent.properties?.device_lost_reason,
      'render-exception',
      'and so must the reason (`reason` is not a sensitive word)',
    );

    // The control, so the assertion above cannot pass for the wrong reason: the
    // scrubber really does delete the old key name.
    const withOldKey = scrubEvent({
      event: '$exception',
      properties: { device_lost_message: SAFARI_LOST },
    });
    assert.equal(
      withOldKey?.properties?.device_lost_message,
      undefined,
      'proof the scrubber is live in this test: the `_message` spelling is deleted',
    );
  });
});

describe('reportDeviceLost tells the USER, not only error tracking', () => {
  // The headline of #2229 is "make the loss visible". Telemetry is the half we
  // see; the toast is the half the user sees, and it was entirely unpinned —
  // deleting the whole toast block left the suite green.
  //
  // Seam: the production code loads the toast module dynamically (to keep this
  // render-path module free of UI imports), but a dynamic import resolves to
  // the SAME module instance as this file's static one, so the repo's existing
  // pattern — `mock.method(toast, 'error')`, as ExportChangesButton.test.tsx
  // uses — works without adding an injection point to production code.

  /** Let the fire-and-forget `import(...).then(...)` in reportDeviceLost settle. */
  const flushDynamicImport = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };

  it('raises exactly one toast, telling the user a reload is what fixes it', async () => {
    // Drain toasts still in flight from EARLIER tests in this file first — the
    // dynamic import settles on a later tick, so without this they land inside
    // this test's spy and the count is whatever the file's test order happens
    // to produce.
    await flushDynamicImport();
    const errorToast = mock.method(toast, 'error', () => 0);
    try {
      reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
      await flushDynamicImport();

      assert.equal(errorToast.mock.callCount(), 1, 'a stopped viewport must say so on screen');
      const text = String(errorToast.mock.calls[0].arguments[0]);
      assert.match(text, /reload/i, 'the toast must name the only action that restores rendering');
      assert.match(text, /graphics device/i, 'and name the cause, not just "something went wrong"');
      assert.doesNotMatch(text, /automatic recovery/i, 'a host with no recovery API must not claim recovery started');
    } finally {
      errorToast.mock.restore();
    }
  });

  it('names what was not restored in a registered locale that Intl does not know (#14708)', async () => {
    await flushDynamicImport();
    const successToast = mock.method(toast, 'success', () => 0);
    registerLocale('custom_locale', {});
    setLocale('custom_locale');
    try {
      reportDeviceRecovery({ ok: true, omissions: ['point-clouds', 'line-overlays'] }, () => {});
      await flushDynamicImport();

      assert.equal(successToast.mock.callCount(), 1);
      const layers = formatLocaleList('en', [resolve('notices.gpu.omitted.point-clouds'), resolve('notices.gpu.omitted.line-overlays')]);
      assert.equal(successToast.mock.calls[0].arguments[0], resolve('notices.gpu.restoredWithout', { layers }));
    } finally {
      setLocale('en');
      successToast.mock.restore();
    }
  });

  it('says automatic recovery started only when the renderer supports it', async () => {
    await flushDynamicImport();
    const errorToast = mock.method(toast, 'error', () => 0);
    try {
      reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' }, undefined, true);
      await flushDynamicImport();

      assert.match(String(errorToast.mock.calls[0].arguments[0]), /automatic recovery is starting/i);
    } finally {
      errorToast.mock.restore();
    }
  });

  it('does not toast a second time in one loss episode', async () => {
    // A device can announce its death twice (the sync throw AND the async
    // device.lost promise), and the Viewport can remount. Neither may re-toast.
    // Drain toasts still in flight from EARLIER tests in this file first — the
    // dynamic import settles on a later tick, so without this they land inside
    // this test's spy and the count is whatever the file's test order happens
    // to produce.
    await flushDynamicImport();
    const errorToast = mock.method(toast, 'error', () => 0);
    try {
      reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
      reportDeviceLost({ message: SAFARI_LOST, reason: 'device-lost-promise' });
      await flushDynamicImport();

      assert.equal(errorToast.mock.callCount(), 1, 'one loss, one toast');
    } finally {
      errorToast.mock.restore();
    }
  });
});

describe('reportPersistentRenderDegradation (#2417)', () => {
  // The neighbouring failure: the renderer deliberately does NOT latch on a
  // throw that is not a device-loss signal, so a failure that never clears has
  // no `deviceLost` state behind it — but the user is looking at the same
  // stopped viewport, and until this existed we saw nothing at all.

  const DEGRADED = {
    consecutiveDegradedFrames: 16,
    detail: 'createBuffer failed, size (193836) is too large',
    origin: 'encode',
  } as const;

  it('captures the degradation tagged as render_degraded, with count and origin', () => {
    reportPersistentRenderDegradation(DEGRADED);

    assert.equal(captures.length, 1, 'a wedged viewport must reach error tracking');
    const props = captures[0].props ?? {};
    assert.equal(
      props.context,
      'render_degraded',
      'a distinct tag from device_lost — the device is alive here, and the triage differs',
    );
    assert.equal(props.render_degraded_consecutive_frames, 16);
    assert.equal(props.render_degraded_origin, 'encode');
    assert.equal(props.render_degraded_detail, DEGRADED.detail);
  });

  it('reports once per session', () => {
    for (let i = 0; i < 10; i++) reportPersistentRenderDegradation(DEGRADED);
    assert.equal(captures.length, 1);
  });

  it('has its own latch, so it does not mute a later device loss', () => {
    // A session can degrade for a while and THEN lose the device. Sharing one
    // latch would drop whichever arrived second — and the device loss is the
    // more serious of the two.
    reportPersistentRenderDegradation(DEGRADED);
    reportDeviceLost({ message: SAFARI_LOST, reason: 'render-exception' });
    assert.equal(captures.length, 2, 'two different failures, two reports');
    assert.equal(captures[0].props?.context, 'render_degraded');
    assert.equal(captures[1].props?.context, 'device_lost');
  });

  it('never throws, even when error tracking itself fails', () => {
    posthog.captureException = (() => { throw new Error('posthog exploded'); }) as typeof posthog.captureException;
    assert.doesNotThrow(() => reportPersistentRenderDegradation(DEGRADED));
  });

  it('groups persistent degradation under its OWN fingerprint, separate from a loss', () => {
    reportPersistentRenderDegradation(DEGRADED);
    const sent = scrubEvent({ event: '$exception', properties: { ...(captures[0].props ?? {}) } });
    assert.equal(sent?.properties?.$exception_fingerprint, 'ifc-lite:render_degraded');
  });

  it('carries the GPU detail THROUGH the real privacy scrubber', () => {
    // Same trap as `device_lost_detail`: `scrubEvent` DELETES any property key
    // containing `message` as a `_`-delimited word, and a test that stubs
    // `captureException` sits ABOVE the scrubber, so a `_message` spelling would
    // ship with the text silently dropped and this file still green.
    reportPersistentRenderDegradation(DEGRADED);
    const sent = scrubEvent({ event: '$exception', properties: { ...(captures[0].props ?? {}) } });

    assert.ok(sent, 'the degradation event must not be dropped as third-party noise');
    assert.equal(
      sent.properties?.render_degraded_detail,
      DEGRADED.detail,
      'the GPU text must survive before_send — without it the issue is untriageable',
    );
    assert.equal(sent.properties?.render_degraded_origin, 'encode');
    assert.equal(sent.properties?.render_degraded_consecutive_frames, 16);

    // The control, so the assertion above cannot pass for the wrong reason.
    const withOldKey = scrubEvent({
      event: '$exception',
      properties: { render_degraded_message: DEGRADED.detail },
    });
    assert.equal(
      withOldKey?.properties?.render_degraded_message,
      undefined,
      'proof the scrubber is live in this test: the `_message` spelling is deleted',
    );
  });
});

describe('subscribeViewportHealth wires every way the view can stop', () => {
  // Both channels are subscribed in one tested unit rather than inline in
  // Viewport's init effect, so adding a channel and forgetting to wire it is a
  // failing test instead of an omission nobody sees.

  function makeSource() {
    const listeners = {
      deviceLost: [] as Array<(info: { message: string; reason: string }) => void>,
      degradation: [] as Array<(info: RenderDegradationInfo) => void>,
    };
    const info: RenderDegradationInfo = { consecutiveDegradedFrames: 16, detail: 'boom', origin: 'frame' };
    let unsubscribes = 0;
    const source: ViewportHealthSource = {
      onDeviceLost(listener) {
        listeners.deviceLost.push(listener);
        return () => { unsubscribes++; };
      },
      onPersistentRenderDegradation(listener) {
        listeners.degradation.push(listener);
        return () => { unsubscribes++; };
      },
    };
    return { source, listeners, info, unsubscribeCount: () => unsubscribes };
  }

  it('subscribes to BOTH device loss and persistent degradation', () => {
    const h = makeSource();
    subscribeViewportHealth(h.source);
    assert.equal(h.listeners.deviceLost.length, 1, 'device loss must stay wired');
    assert.equal(h.listeners.degradation.length, 1, 'and degradation must be wired too');
  });

  it('routes each channel to its own reporter', () => {
    const h = makeSource();
    subscribeViewportHealth(h.source);

    h.listeners.degradation[0](h.info);
    assert.equal(captures.length, 1);
    assert.equal(captures[0].props?.context, 'render_degraded');

    h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'render-exception' });
    assert.equal(captures.length, 2);
    assert.equal(captures[1].props?.context, 'device_lost');
  });

  it('starts a fresh recovery for a later replacement-device loss', async () => {
    const h = makeSource();
    let recoveries = 0;
    h.source.recoverDevice = async () => {
      recoveries++;
      return { ok: true, omissions: [] };
    };
    subscribeViewportHealth(h.source);

    h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'unknown' });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    h.listeners.deviceLost[0]({ message: 'replacement lost', reason: 'unknown' });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    assert.equal(recoveries, 2);
    assert.equal(captures.length, 2, 'each recovered device starts a new reportable loss episode');
  });

  it('stops recovering a device that keeps failing, and says a reload is needed', async () => {
    const h = makeSource();
    let recoveries = 0;
    h.source.recoverDevice = async () => {
      recoveries++;
      return { ok: true, omissions: [] };
    };
    const events: Array<[string, unknown]> = [];
    const realEvent = posthog.capture;
    posthog.capture = ((event: string, props?: unknown) => { events.push([event, props]); }) as typeof posthog.capture;
    const errorToast = mock.method(toast, 'error', () => 0);
    const unsubscribe = subscribeViewportHealth(h.source);
    try {
      for (let i = 0; i < RECOVERY_BUDGET_MAX + 2; i++) {
        h.listeners.deviceLost[0]({ message: 'Device was destroyed.', reason: 'destroyed' });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      assert.equal(recoveries, RECOVERY_BUDGET_MAX, 'recovery stops at the budget');
      const refused = events.filter(([event]) => event === 'device_loss_recovery_failed');
      assert.deepEqual(refused[0][1], { reason: 'recovery-budget-exhausted' });
      assert.equal(refused.length, 1, 'further signals for the refused loss capture nothing more');
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
      const messages = errorToast.mock.calls.map((call) => JSON.stringify(call.arguments));
      assert.ok(messages.some((text) => /keeps failing[^"]*reload/i.test(text)), 'the refusal tells the user to reload');
    } finally {
      errorToast.mock.restore();
      posthog.capture = realEvent;
      unsubscribe();
    }
  });

  it('captures a refusal for a remounted viewport after an earlier refusal', async () => {
    const h = makeSource();
    h.source.recoverDevice = async () => ({ ok: true, omissions: [] });
    const refusals: unknown[] = [];
    const realEvent = posthog.capture;
    posthog.capture = ((event: string, props?: unknown) => {
      if (event === 'device_loss_recovery_failed') refusals.push(props);
    }) as typeof posthog.capture;
    try {
      for (let mount = 0; mount < 2; mount++) {
        const unsubscribe = subscribeViewportHealth(h.source);
        for (let i = 0; i < RECOVERY_BUDGET_MAX + 1; i++) {
          h.listeners.deviceLost.at(-1)!({ message: 'Device was destroyed.', reason: 'destroyed' });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        unsubscribe();
      }
      assert.equal(refusals.length, 2, 'one refusal for each mounted viewport');
    } finally {
      posthog.capture = realEvent;
    }
  });

  it('reports a destroyed prewarm once and reserves all retries for the model (#12980)', async () => {
    const h = makeSource();
    const loss = { message: 'Device was destroyed.', reason: 'destroyed' };
    let recoveries = 0;
    h.source.recoverDevice = async () => {
      recoveries++;
      return { ok: true, omissions: [] };
    };
    const stop = subscribeViewportHealth(h.source, undefined, undefined, undefined, () => true);
    h.listeners.deviceLost[0](loss);
    h.listeners.deviceLost[0](loss);
    stop();
    assert.equal(recoveries, 0);
    assert.equal(captures.length, 1);
    assert.equal(captures[0].props?.device_lost_reason, 'destroyed');

    const active = makeSource();
    active.source.recoverDevice = h.source.recoverDevice;
    const unsubscribe = subscribeViewportHealth(active.source, undefined, undefined, undefined, () => false);
    try {
      for (let i = 0; i < RECOVERY_BUDGET_MAX; i++) {
        active.listeners.deviceLost[0](loss);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      assert.equal(recoveries, RECOVERY_BUDGET_MAX);
      assert.equal(captures.length, RECOVERY_BUDGET_MAX + 1);
    } finally {
      unsubscribe();
    }
  });

  for (const [name, busy] of [
    ['loading', { loading: true }],
    ['activeLoadCanceller', { activeLoadCanceller: () => {} }],
    ['activeStreamCanceller', { activeStreamCanceller: () => {} }],
  ] as const) {
    it(`does not retire the prewarm while ${name} is set: it recovers (#13668)`, async () => {
      const h = makeSource();
      let recoveries = 0;
      h.source.recoverDevice = async () => {
        recoveries++;
        return { ok: true, omissions: [] };
      };
      useViewerStore.setState(busy);
      const unsubscribe = subscribeViewportHealth(h.source, undefined, undefined, undefined, () => true);
      try {
        h.listeners.deviceLost[0]({ message: 'Device was destroyed.', reason: 'destroyed' });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        assert.equal(recoveries, 1);
      } finally {
        unsubscribe();
        useViewerStore.setState({ loading: false, activeLoadCanceller: null, activeStreamCanceller: null });
      }
    });
  }

  it('does not retire the prewarm while a recovery is in flight (#13668)', async () => {
    const h = makeSource();
    const loss = { message: 'Device was destroyed.', reason: 'destroyed' };
    let recoveries = 0;
    let finish = () => {};
    h.source.recoverDevice = () => {
      recoveries++;
      return new Promise((resolve) => { finish = () => resolve({ ok: true, omissions: [] }); });
    };
    let allowRetire = false;
    const unsubscribe = subscribeViewportHealth(h.source, undefined, undefined, undefined, () => allowRetire);
    try {
      h.listeners.deviceLost[0](loss);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(recoveries, 1);
      allowRetire = true;
      h.listeners.deviceLost[0](loss);
      // A retire here would latch the subscription and drop the next loss.
      allowRetire = false;
      finish();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      h.listeners.deviceLost[0](loss);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(recoveries, 2, 'the loss after recovery is still handled');
    } finally {
      finish();
      unsubscribe();
    }
  });

  it('retiring does not capture an already-reported loss again (#13668)', () => {
    const loss = { message: 'Device was destroyed.', reason: 'destroyed' };
    reportDeviceLost(loss);
    const h = makeSource();
    let recoveries = 0;
    h.source.recoverDevice = async () => {
      recoveries++;
      return { ok: true, omissions: [] };
    };
    subscribeViewportHealth(h.source, undefined, undefined, undefined, () => true);
    h.listeners.deviceLost[0](loss);
    assert.equal(recoveries, 0, 'the loss took the retire path');
    assert.equal(captures.length, 1);
  });

  it('retiring leaves the report latch open for a later loss (#13668)', () => {
    const h = makeSource();
    subscribeViewportHealth(h.source, undefined, undefined, undefined, () => true);
    h.listeners.deviceLost[0]({ message: 'Device was destroyed.', reason: 'destroyed' });
    reportDeviceLost({ message: 'later loss', reason: 'unknown' });
    assert.equal(captures.length, 2);
  });

  it('keeps the recovery budget across a viewport remount', async () => {
    const h = makeSource();
    let recoveries = 0;
    h.source.recoverDevice = async () => {
      recoveries++;
      return { ok: true, omissions: [] };
    };
    for (let i = 0; i < RECOVERY_BUDGET_MAX + 1; i++) {
      const unsubscribe = subscribeViewportHealth(h.source);
      h.listeners.deviceLost.at(-1)!({ message: 'Device was destroyed.', reason: 'destroyed' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      unsubscribe();
    }
    assert.equal(recoveries, RECOVERY_BUDGET_MAX, 'a remount does not refill the budget');
  });

  it('notifies overlay owners only after successful GPU recovery (#5778)', async () => {
    const h = makeSource();
    let restored = 0;
    h.source.recoverDevice = async () => ({ ok: true, omissions: ['line-overlays'] });
    const unsubscribe = subscribeViewportHealth(h.source, undefined, () => { restored++; });
    try {
      h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'unknown' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(restored, 1);
    } finally {
      unsubscribe();
    }
  });

  it('cancels an active point-cloud ingest before starting recovery', async () => {
    const h = makeSource();
    const order: string[] = [];
    useViewerStore.setState({
      activeStreamCanceller: () => { order.push('cancel'); },
    });
    h.source.recoverDevice = async () => {
      order.push('recover');
      return { ok: true, omissions: ['point-clouds'] };
    };
    const unsubscribe = subscribeViewportHealth(h.source);
    try {
      h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'unknown' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.deepStrictEqual(order, ['cancel', 'recover']);
      assert.strictEqual(useViewerStore.getState().activeStreamCanceller, null);
    } finally {
      unsubscribe();
      useViewerStore.getState().setActiveStreamCanceller(null);
    }
  });

  it('leaves a primary model load running: recovery re-uploads it, it is not cancelled (#5849)', async () => {
    const h = makeSource();
    let cancelled = 0;
    const cancelModelLoad = () => { cancelled += 1; };
    useViewerStore.setState({ activeLoadCanceller: cancelModelLoad });
    h.source.recoverDevice = async () => ({ ok: true, omissions: [] });
    const unsubscribe = subscribeViewportHealth(h.source);
    try {
      h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'unknown' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(cancelled, 0, 'a device loss must not cancel the model load');
      assert.strictEqual(useViewerStore.getState().activeLoadCanceller, cancelModelLoad);
    } finally {
      unsubscribe();
      useViewerStore.setState({ activeLoadCanceller: null });
    }
  });

  it('invalidates deviation results when recovery omits point clouds (#4885)', async () => {
    const h = makeSource();
    h.source.recoverDevice = async () => ({ ok: true, omissions: ['point-clouds'] });
    useViewerStore.setState({
      models: new Map([['scan', { id: 'scan', pointCloudHandleId: 7 } as never]]),
      pointCloudDeviationComputed: true,
      pointCloudAssetCount: 1,
    });
    const unsubscribe = subscribeViewportHealth(h.source);
    try {
      h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'unknown' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      const state = useViewerStore.getState();
      assert.strictEqual(state.models.get('scan')?.pointCloudHandleId, undefined);
      assert.strictEqual(state.pointCloudDeviationComputed, false);
      assert.strictEqual(state.pointCloudAssetCount, 0);
    } finally {
      unsubscribe();
      useViewerStore.setState({ models: new Map(), pointCloudDeviationComputed: false, pointCloudAssetCount: 0 });
    }
  });

  it('a context builder that throws costs the enrichment, never the base report', () => {
    // `buildDeviceLossContext` contains every field read and no known input
    // makes it throw - so this pins the CALL-SITE containment
    // (`buildContextSafely`), the layer that matters if a future edit breaks
    // the builder's own guarantee. Without it, the renderer's per-listener
    // catch would swallow the ENTIRE loss report, base fields included: the
    // #2229 invisibility back in full. The builder parameter is a test seam;
    // production passes only the renderer.
    const h = makeSource();
    subscribeViewportHealth(h.source, () => { throw new Error('builder exploded'); });

    h.listeners.deviceLost[0]({ message: SAFARI_LOST, reason: 'render-exception' });

    assert.equal(captures.length, 1, 'the base report must survive its own enrichment');
    const props = captures[0].props ?? {};
    assert.deepEqual(
      Object.keys(props).sort(),
      ['$exception_fingerprint', 'context', 'device_lost_detail', 'device_lost_reason'],
      'base fields intact, and a throwing builder contributes no context fields',
    );
    assert.equal(props.context, 'device_lost');
    assert.equal(props.device_lost_reason, 'render-exception');
    assert.equal(props.device_lost_detail, SAFARI_LOST);
    assert.ok(
      warnings.some((args) => args.some((a) => String(a).includes('context build failed'))),
      'the degraded build is logged, not swallowed silently',
    );

    h.listeners.degradation[0](h.info);
    assert.equal(captures.length, 2, 'the degradation wiring has the same containment');
    assert.equal(captures[1].props?.context, 'render_degraded');
    assert.equal(captures[1].props?.render_degraded_detail, 'boom');
  });

  it('returns one unsubscribe that detaches every channel', () => {
    // Viewport calls this exactly once on teardown; a partial detach leaks a
    // listener into a renderer that is about to be destroyed.
    const h = makeSource();
    const unsubscribe = subscribeViewportHealth(h.source);
    unsubscribe();
    assert.equal(h.unsubscribeCount(), 2, 'every subscription must be released');
  });
});
