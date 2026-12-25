/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEvent } from './analytics-scrub.js';
import { beforeSend, ensureCapturableStack } from './analytics.js';
import * as analytics from './analytics.js';
import { __setChunkReloadPendingForTests } from './chunk-version-skew.js';

// `scrubEvent` is the single `before_send` gate every captured event passes
// through: it drops unactionable third-party noise, tags the geometry
// error family with a stable `error_kind`, and scrubs PII / confidential
// model identifiers. These tests pin that contract.

type CaptureEvent = { event?: string; properties?: Record<string, unknown> };

const exceptionEvent = (value: string, extraProps: Record<string, unknown> = {}): CaptureEvent => ({
  event: '$exception',
  properties: {
    $exception_list: [{ type: 'Error', value }],
    ...extraProps,
  },
});

it('stored analytics opt-out suppresses explicit and automatic captures (#5866)', () => {
  // These additions are checked at runtime so the production-revert oracle
  // reaches assertions when it removes them from the existing module.
  const added = analytics as typeof analytics & {
    setAnalyticsOptOut?: (value: boolean) => void;
    consentAwareAnalyticsClient?: (target: typeof analytics.posthog) => typeof analytics.posthog;
  };
  assert.ok(added.setAnalyticsOptOut);
  assert.ok(added.consentAwareAnalyticsClient);
  let explicitEvents = 0;
  let exceptions = 0;
  const guarded = added.consentAwareAnalyticsClient({
    capture: () => { explicitEvents++; return undefined; },
    captureException: () => { exceptions++; return undefined; },
  });
  try {
    added.setAnalyticsOptOut(true);
    guarded.capture('command_executed', { command_id: 'test' });
    guarded.captureException(new Error('test'));
    assert.equal(beforeSend({ event: 'command_executed', properties: { command_id: 'test' } }), null);
    assert.equal(explicitEvents, 0);
    assert.equal(exceptions, 0);

    added.setAnalyticsOptOut(false);
    guarded.capture('command_executed', { command_id: 'test' });
    assert.equal(explicitEvents, 1);
  } finally {
    added.setAnalyticsOptOut(false);
  }
});

it('records consenting session starts across opt-in and idle session rotation (#5614)', () => {
  // Keep the import valid under a production-hunk revert so the oracle reaches
  // the missing-recorder assertion instead of failing at module load.
  const added = analytics as typeof analytics & {
    createViewerSessionStartRecorder?: (
      capture: () => void,
      getSessionId: () => string,
      isOptedOut: () => boolean,
    ) => { onSessionId: (sessionId: string) => void; startNow: () => void };
  };
  assert.ok(added.createViewerSessionStartRecorder);
  let optedOut = true;
  let sessionId = '';
  let nextSessionId: string | null = null;
  const captures: string[] = [];
  const record = added.createViewerSessionStartRecorder(
    () => {
      if (nextSessionId) {
        sessionId = nextSessionId;
        nextSessionId = null;
        record.onSessionId(sessionId); // SDK callback during capture().
      }
      captures.push(`viewer_session_started:${sessionId}`);
    },
    () => sessionId,
    () => optedOut,
  );

  record.startNow();
  assert.deepEqual(captures, [], 'an opted-out visit has no denominator event');
  optedOut = false;
  nextSessionId = 'session-a';
  record.startNow(); // A fresh no-interaction visit must create its SDK session.
  record.onSessionId('session-a'); // Window-ID callback must not duplicate it.
  sessionId = 'session-b';
  record.onSessionId('session-b'); // An idle tab entered a new SDK session.
  optedOut = true;
  record.onSessionId('session-c');
  optedOut = false;
  nextSessionId = 'session-c';
  record.startNow(); // Opt-in capture rotates the SDK session before sending.
  record.onSessionId('session-c');
  assert.deepEqual(captures, [
    'viewer_session_started:session-a',
    'viewer_session_started:session-b',
    'viewer_session_started:session-c',
  ]);

  const scrubbed = beforeSend({
    event: 'viewer_session_started',
    properties: { $session_id: 'session-c', $current_url: 'https://ifclite.com/?model=secret' },
  });
  assert.equal(scrubbed?.properties?.$session_id, 'session-c');
  assert.equal(scrubbed?.properties?.$current_url, 'https://ifclite.com/');
});

it('does not let session telemetry failure interrupt a viewer event (#5614)', () => {
  const added = analytics as typeof analytics & {
    createViewerSessionStartRecorder?: (
      capture: () => void,
      getSessionId: () => string,
      isOptedOut: () => boolean,
    ) => { onSessionId: (sessionId: string) => void; startNow: () => void };
  };
  assert.ok(added.createViewerSessionStartRecorder);
  const warnings: unknown[] = [];
  const originalWarn = console.warn;
  console.warn = (...messages: unknown[]) => { warnings.push(messages[0]); };
  try {
    let attempts = 0;
    const record = added.createViewerSessionStartRecorder(
      () => { attempts++; if (attempts === 1) throw new Error('network unavailable'); },
      () => 'session-a',
      () => false,
    );
    assert.doesNotThrow(() => record.onSessionId('session-a'));
    record.onSessionId('session-a'); // Failed starts remain retryable.
    assert.equal(attempts, 2);
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
});

describe('scrubEvent — error_kind tagging', () => {
  it('tags a wrapped worker trap but NOT a bare one (issue #1196)', () => {
    // The worker pool wraps failures, so the attributable form is tagged…
    const wrapped = scrubEvent(exceptionEvent('Geometry worker error: unreachable'));
    assert.equal(wrapped?.properties?.error_kind, 'geometry_worker_crash');
    // …but a bare wasm trap stays untagged (could be any viewer wasm, not just
    // geometry), so it is neither mislabelled nor suppressed as the family.
    const bare = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(bare?.properties?.error_kind, undefined);
  });

  it('tags the main-thread RangeError OOM (issue #1215)', () => {
    const out = scrubEvent(exceptionEvent('Array buffer allocation failed'));
    assert.equal(out?.properties?.error_kind, 'out_of_memory');
  });

  it('tags the geometry stream watchdog timeout (issues #1194/#1204)', () => {
    const out = scrubEvent(exceptionEvent('Geometry stream stalled after 40000ms. Last rendered meshes: 0.'));
    assert.equal(out?.properties?.error_kind, 'geometry_stream_stalled');
  });

  it('reads the message from $exception_values when no $exception_list is present', () => {
    const out = scrubEvent({
      event: '$exception',
      properties: { $exception_values: ['Geometry worker failed: undefined'] },
    } as CaptureEvent);
    assert.equal(out?.properties?.error_kind, 'geometry_worker_crash');
  });

  it('does not clobber an error_kind set explicitly at the capture site', () => {
    const out = scrubEvent(exceptionEvent('unreachable', { error_kind: 'out_of_memory' }));
    assert.equal(out?.properties?.error_kind, 'out_of_memory');
  });

  it('leaves non-exception events untagged', () => {
    const out = scrubEvent({ event: 'ifc_model_loaded', properties: { file_size_mb: 12 } } as CaptureEvent);
    assert.equal(out?.properties?.error_kind, undefined);
  });
});

describe('scrubEvent — noise filter + PII guard (regression)', () => {
  it('drops the Cesium RequestErrorEvent noise (issue #1175)', () => {
    const out = scrubEvent({
      event: '$exception',
      properties: {
        $exception_list: [
          { type: 'Error', value: "'D_' captured as exception with keys: response, responseHeaders, statusCode" },
        ],
      },
    });
    assert.equal(out, null);
  });

  it('keeps ifc_model_loaded\'s closed load_path vocabulary, which the `path` word rule used to delete (#6961)', () => {
    // Field verdicts split by load path; before #6961 the property never
    // reached PostHog at all, because `load_path` matches the `path` word.
    for (const loadPath of ['wasm', 'cache', 'server', 'point-cloud', 'landxml', '3dm']) {
      const out = scrubEvent({ event: 'ifc_model_loaded', properties: { load_path: loadPath } });
      assert.equal(out?.properties?.load_path, loadPath);
    }
    // Anything outside the vocabulary is still a path-shaped key and goes.
    const leaked = scrubEvent({ event: 'ifc_model_loaded', properties: { load_path: '/Users/me/Tower.ifc', mesh_count: 3 } });
    assert.ok(leaked?.properties, 'the event itself is kept');
    const kept: Record<string, unknown> = leaked.properties;
    assert.ok(!('load_path' in kept));
    assert.equal(kept.mesh_count, 3);
  });

  it('strips a confidential file name and path from event properties', () => {
    const out = scrubEvent({
      event: 'custom',
      // `file_name` is a sensitive key → deleted; `detail` is not sensitive but
      // its value is path-ish → redacted; `count` is plain → untouched.
      properties: { file_name: 'Confidential-Tower.ifc', detail: '/Users/me/Confidential-Tower.ifc', count: 3 },
    });
    assert.equal(out?.properties?.file_name, undefined);
    assert.equal(out?.properties?.detail, '[redacted]');
    assert.equal(out?.properties?.count, 3);
  });

  it('keeps `file:*` command ids but still redacts file: and blob: URLs', () => {
    const out = scrubEvent({
      event: 'command_executed',
      properties: {
        command_id: 'file:open',
        recent: 'file:recent',
        local: 'file:///srv/share/plans',
        local_short: 'file:/srv/share/plans',
        drive: 'file:c:/projects/plans.rvt',
        blob: 'blob:https://www.ifclite.com/0b6e9a8c-5d1f-4c3e-9a1b-2f4d6e8a0c1e',
      },
    });
    assert.equal(out?.properties?.command_id, 'file:open');
    assert.equal(out?.properties?.recent, 'file:recent');
    assert.equal(out?.properties?.local, '[redacted]');
    assert.equal(out?.properties?.local_short, '[redacted]');
    assert.equal(out?.properties?.drive, '[redacted]');
    assert.equal(out?.properties?.blob, '[redacted]');
  });

  it('strips query + hash from URL auto-properties instead of deleting them', () => {
    // Regression: `$current_url` matches SENSITIVE_KEY's `url` word, so without
    // URL_KEYS being checked first it would be deleted outright, losing the
    // route. We keep the route, drop the query/hash (which can encode a model
    // id or token).
    const out = scrubEvent({
      event: '$pageview',
      properties: {
        $current_url: 'https://app.example.com/viewer?model=secret#section',
        $referrer: 'https://other.com/page?utm_source=x',
      },
    } as CaptureEvent);
    assert.equal(out?.properties?.$current_url, 'https://app.example.com/viewer');
    assert.equal(out?.properties?.$referrer, 'https://other.com/page');
  });

  it('passes a null event through untouched', () => {
    assert.equal(scrubEvent(null), null);
  });

  it("drops Outlook SafeLinks' injected-crawler rejection", () => {
    const out = scrubEvent(exceptionEvent(
      'Non-Error promise rejection captured with value: Object Not Found Matching Id:2, MethodName:update, ParamCount:4',
    ));
    assert.equal(out, null);
  });

  it('drops the opaque cross-origin "Script error." only when it has no frames', () => {
    // Information-free by construction: no file, no line, no stack.
    assert.equal(scrubEvent(exceptionEvent('Script error.')), null);
    assert.equal(scrubEvent(exceptionEvent('Script error')), null);
    // …but if one ever arrives WITH a stack, it is ours and must survive.
    const withStack: CaptureEvent = {
      event: '$exception',
      properties: {
        $exception_list: [
          { type: 'Error', value: 'Script error.', stacktrace: { frames: [{ source: '/assets/index.js' }] } },
        ],
      },
    };
    assert.notEqual(scrubEvent(withStack), null);
  });

  it('keeps exceptions that merely mention a dropped pattern in passing', () => {
    // Guard against the noise regexes being too greedy.
    assert.notEqual(scrubEvent(exceptionEvent('Failed to load Script error handler module')), null);
    assert.notEqual(scrubEvent(exceptionEvent('Object Not Found in scene graph')), null);
  });

  // ── MapLibre "no WebGL context" (issue #1914) ─────────────────────────────
  // Both strings are verbatim from error tracking: one user, one session, two
  // DIFFERENT driver messages, both recorded as UNCAUGHT. The LocationMap now
  // catches these at the source; this is the net under the one path that can
  // still escape — MapLibre re-running `_setupPainter()` from a DOM listener
  // while restoring a lost context.
  const WEBGL_MISSING_EXTENSION = JSON.stringify({
    requestedAttributes: {
      antialias: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false,
      desynchronized: false, alpha: true, depth: true, stencil: true,
      premultipliedAlpha: true,
    },
    statusMessage: 'OES_packed_depth_stencil support is required.',
    type: 'webglcontextcreationerror',
    message: 'Failed to initialize WebGL',
  });

  const WEBGL_GPU_CONTENTION = JSON.stringify({
    requestedAttributes: {
      antialias: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false,
      desynchronized: false, alpha: true, depth: true, stencil: true,
      premultipliedAlpha: true,
    },
    statusMessage:
      'Could not create a WebGL context, VENDOR = 0x1002, DEVICE = 0x1638, '
      + 'GL_VENDOR = Google Inc. (AMD), GL_RENDERER = ANGLE (AMD, AMD Radeon(TM) '
      + 'Graphics, D3D11), Sandboxed = yes, ErrorMessage = BindToCurrentSequence failed: .',
    type: 'webglcontextcreationerror',
    message: 'Failed to initialize WebGL',
  });

  /** As posthog-js records an autocaptured (uncaught) exception. */
  const uncaught = (value: string): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{
        type: 'Error',
        value,
        mechanism: { handled: false, synthetic: false, type: 'generic' },
      }],
    },
  });

  it('drops the UNCAUGHT MapLibre WebGL-unavailable exception (both driver messages)', () => {
    assert.equal(scrubEvent(uncaught(WEBGL_MISSING_EXTENSION)), null);
    assert.equal(scrubEvent(uncaught(WEBGL_GPU_CONTENTION)), null);
    // MapLibre's other shape: no detail object, so it throws the bare message.
    assert.equal(scrubEvent(uncaught('Failed to initialize WebGL')), null);
  });

  it('KEEPS an unrelated error that merely MENTIONS the WebGL phrase', () => {
    // #1914: the bare-message arm is anchored, not a substring test. Dropping
    // is irreversible, so a matcher loose enough to eat someone else's WebGL
    // failure would blind us exactly where it matters. Neither of these is
    // MapLibre's refusal and both must survive.
    assert.notEqual(
      scrubEvent(uncaught('Failed to initialize WebGL renderer for the section overlay')),
      null,
    );
    assert.notEqual(
      scrubEvent(uncaught('SectionOverlay: Failed to initialize WebGL')),
      null,
    );
  });

  it('KEEPS the LocationMap\'s own handled report of the same condition', () => {
    // The whole point of the fix is to convert this failure from an uncaught
    // error into a deliberate, once-per-session handled report. If the drop
    // rule above also swallowed that, we would be blind to the condition.
    const handled: CaptureEvent = {
      event: '$exception',
      properties: {
        $exception_list: [{
          type: 'Error',
          value: WEBGL_MISSING_EXTENSION,
          mechanism: { handled: true, type: 'generic' },
        }],
        context: 'location_map_webgl',
        map_unavailable_reason: 'map_construction_failed',
      },
    };
    const out = scrubEvent(handled);
    assert.notEqual(out, null);
    assert.equal(out?.properties?.context, 'location_map_webgl');
    assert.equal(out?.properties?.map_unavailable_reason, 'map_construction_failed');
  });

  it('keeps an unrelated WebGL failure INTACT when it merely mentions the words', () => {
    // Narrowness guard. Survival (`!== null`) is NOT enough to state it: once
    // #2354 made the same predicate assign `error_kind`, an over-broad match
    // could leave the event alive but relabelled — benign kind, the minimap's
    // fingerprint, `warning` instead of `error` — which buries an actionable
    // bug just as effectively as dropping it, and the old survival-only
    // assertion passed straight through that. So assert the identity too.
    const intact = (value: string, handled = false) => {
      const out = scrubEvent({
        event: '$exception',
        properties: {
          $exception_list: [{ type: 'Error', value, mechanism: { handled } }],
          $exception_level: 'error',
        },
      } as CaptureEvent);
      assert.notEqual(out, null, value);
      assert.equal(out?.properties?.error_kind, undefined, value);
      assert.equal(out?.properties?.$exception_fingerprint, undefined, value);
      assert.equal(out?.properties?.$exception_level, 'error', value);
    };
    intact('Failed to initialize WebGPU adapter');
    intact('WebGL warning: drawArrays: no program bound');
    // The exact hazard MAPLIBRE_WEBGL_UNAVAILABLE's comment names, and the one
    // an unanchored `includes` in the classifier would have swallowed.
    intact('Failed to initialize WebGL renderer for the section overlay');
    intact('SectionOverlay: Failed to initialize WebGL');
    // Round two of the same defect, on the OTHER two arms of the same boolean:
    // the v5 token quoted inside unrelated text, and the v6 sentence quoted
    // mid-message. Both used to take the minimap's kind, fingerprint and
    // `warning`. Passed HANDLED, because the pre-existing drop matcher in
    // analytics-scrub.ts still swallows the UNCAUGHT form of the token string
    // outright — a separate, pre-existing over-match documented in the PR, not
    // something this test should paper over.
    intact('Upload failed: driver shim logged {"type":"webglcontextcreationerror"} while retrying', true);
    intact('TileCache: WebGL2 is required to display this map, so the raster fallback was used');
  });

  // #2112: PostHog auto-filed a GitHub issue from the LocationMap's own
  // `context_lost` handled report. That report's message is
  // 'Failed to initialize WebGL (context lost)' — a string LocationMap.tsx
  // synthesizes itself, never MapLibre's own wording, and it does not match
  // EITHER arm of MAPLIBRE_WEBGL_UNAVAILABLE (the bare arm is anchored with
  // `$`, so the trailing "(context lost)" fails it; there is no JSON blob for
  // the other arm). That is fine: these two cases are already `mechanism:
  // {handled: true}` captures (an explicit `posthog.captureException`, not an
  // autocaptured throw), so `isUnactionableThirdPartyException`'s `isUnhandled`
  // gate would keep them even if the message DID match. These tests pin that
  // down for the two suffixed forms specifically — `probe_no_context` and
  // `context_lost` — the ones #1914's original test (above) never exercised.
  it('KEEPS the LocationMap\'s own handled report for context_lost and probe_no_context', () => {
    const handledReport = (value: string, reason: string): CaptureEvent => ({
      event: '$exception',
      properties: {
        $exception_list: [{
          type: 'Error',
          value,
          mechanism: { handled: true, type: 'generic' },
        }],
        context: 'location_map_webgl',
        map_unavailable_reason: reason,
      },
    });

    const contextLost = scrubEvent(
      handledReport('Failed to initialize WebGL (context lost)', 'context_lost'),
    );
    assert.notEqual(contextLost, null);
    assert.equal(contextLost?.properties?.map_unavailable_reason, 'context_lost');

    const preflight = scrubEvent(
      handledReport('Failed to initialize WebGL (pre-flight probe)', 'probe_no_context'),
    );
    assert.notEqual(preflight, null);
    assert.equal(preflight?.properties?.map_unavailable_reason, 'probe_no_context');
  });

  // ── ResizeObserver loop noise (issue #2120) ───────────────────────────────
  // The browser dispatches this as a bare ErrorEvent on `window` (via
  // `onerror`) whenever a ResizeObserver callback resizes something, so a
  // notification has to be deferred to the next frame — no Error object, no
  // stack, no file/line. It fires from textbook-correct observer code, which
  // is exactly why the spec authors made it a warning-shaped message instead
  // of an actual error. Two wordings exist in the wild: Chromium's current
  // "…completed with undelivered notifications." and the older/WebKit
  // "…loop limit exceeded".
  it('drops the ResizeObserver loop noise (both known wordings, no stack)', () => {
    assert.equal(
      scrubEvent(uncaught('ResizeObserver loop completed with undelivered notifications.')),
      null,
    );
    assert.equal(scrubEvent(uncaught('ResizeObserver loop limit exceeded')), null);
  });

  it('KEEPS a ResizeObserver message that ever arrives WITH a stack', () => {
    // If this ever carries frames, it is not the opaque browser-dispatched
    // form — something in our code threw it, and that is ours to look at.
    const withStack: CaptureEvent = {
      event: '$exception',
      properties: {
        $exception_list: [{
          type: 'Error',
          value: 'ResizeObserver loop completed with undelivered notifications.',
          mechanism: { handled: false },
          stacktrace: { frames: [{ source: '/assets/index.js' }] },
        }],
      },
    };
    assert.notEqual(scrubEvent(withStack), null);
  });

  it('KEEPS an unrelated message that merely MENTIONS ResizeObserver', () => {
    // Narrowness guard: the matcher is anchored to the exact browser strings,
    // not a loose substring test, so a genuine bug of ours that happens to
    // mention ResizeObserver in passing must survive.
    assert.notEqual(
      scrubEvent(uncaught("Cannot read properties of undefined (reading 'ResizeObserver')")),
      null,
    );
    assert.notEqual(scrubEvent(uncaught('ResizeObserver is not defined')), null);
  });
});

// ── The noise filter's whole-value invariant ─────────────────────────────────
// Every matcher in `analytics-scrub.ts`'s noise-filter section DELETES the
// event. That is silent and irreversible: unlike a misclassification, which
// leaves a stored event to re-derive the truth from, a drop leaves no record
// anywhere that the event existed.
//
// So the invariant is not "the flagged arm is anchored", it is: EVERY arm of
// EVERY matcher there matches the value as a whole — anchored at BOTH ends, or
// structural — and an unrelated, actionable error that merely QUOTES one of
// these strings still reaches PostHog with its own kind, level and grouping.
// #1914 anchored one arm of this matcher and named the hazard in a comment; the
// sibling arm in the same expression stayed a bare substring test, and survived
// three later rounds of fixing this very defect class next door in the classify
// path (#2354) — which is what a comment buys you. This list is the structural
// version: adding an arm to the noise filter means adding its wording here, and
// the quoted-in-context tests below then fail until the new arm constrains the
// whole value — at both ends, which the CARRIERS table is what actually proves.
//
// Scope, stated plainly: this protects every arm REGISTERED here, and cannot be
// weakened without turning red. It does not protect an arm nobody registers —
// a fresh loose clause with no entry in this list passes the whole suite.
// Registration is a convention, not a gate.
//
// And assert the property the test is NAMED for, not a proxy for it. Survival
// (`!== null`) does not pin classification; `error_kind` does not pin the
// message; "verbatim" is only pinned by comparing the message to the input.
// Three findings in this PR's reviews were all this same substitution — the
// assertion checked that something was present rather than what it was.
// `currentUrl` is the raw `$current_url` the sample is captured on, for the arm
// that keys on the page origin rather than on a URL in the message (#13763).
/** posthog-js's frame for WebKit's `postMessage@[native code]` stack line, as recorded in #14658. */
const NATIVE_POST_MESSAGE = { filename: '[native code]', function: 'postMessage', in_app: true };

type StackFrames = ReadonlyArray<Record<string, unknown>>;
/** `synthetic`: posthog-js built the entry from a string, not a real Error. */
type NoiseSample = {
  label: string;
  value: string;
  type?: string;
  currentUrl?: string;
  synthetic?: true;
  frames?: StackFrames;
  /** Set only on genuine production script-load failures that #15117–#15120 now group. */
  expectedKind?: 'chunk_load_failed';
};

const DROPPED_NOISE_SAMPLES: ReadonlyArray<NoiseSample> = [
  {
    label: 'cesium request error (#1175)',
    value: "'D_' captured as exception with keys: response, responseHeaders, statusCode",
  },
  {
    label: 'outlook safelinks crawler (#1855)',
    value:
      'Non-Error promise rejection captured with value: '
      + 'Object Not Found Matching Id:2, MethodName:update, ParamCount:4',
  },
  {
    label: 'maplibre bare wording (#1914)',
    value: 'Failed to initialize WebGL',
  },
  {
    label: 'maplibre v5 JSON payload (#1914)',
    value: JSON.stringify({
      requestedAttributes: { alpha: true, depth: true, stencil: true },
      statusMessage: 'OES_packed_depth_stencil support is required.',
      type: 'webglcontextcreationerror',
      message: 'Failed to initialize WebGL',
    }),
  },
  { label: 'opaque cross-origin (#1855)', value: 'Script error.' },
  {
    label: 'resizeobserver loop (#2120, PR #2124)',
    value: 'ResizeObserver loop completed with undelivered notifications.',
  },
  {
    label: 'posthog sdk request timeout with duration (#12971)',
    type: 'AbortError',
    value: 'PostHog request timed out after 3000ms',
  },
  {
    label: 'posthog sdk request timeout without duration (#12971)',
    type: 'AbortError',
    value: 'PostHog request timed out',
  },
  {
    label: 'native app bridge rejection in an in-app browser (#14658)',
    type: 'DOMException',
    value: 'InvalidAccessError: The object does not support the operation or argument.',
    frames: [NATIVE_POST_MESSAGE],
  },
  {
    label: 'gecko chunk load from a local copy (#13718)',
    type: 'TypeError',
    value: 'error loading dynamically imported module: http://localhost:8123/assets/dpl_65JxL5MdjnvmWmZ3w5zy3wa9X1Qg/F6qrZo1V.js',
  },
  {
    label: 'chromium chunk load from a loopback address (#13719)',
    type: 'TypeError',
    value: 'Failed to fetch dynamically imported module: http://127.0.0.1:8123/assets/BLweBx53.js',
  },
  {
    label: 'chunk load from an IPv6 loopback address (#13719)',
    type: 'TypeError',
    value: 'Failed to fetch dynamically imported module: http://[::1]:8123/assets/BLweBx53.js',
  },
  {
    // Only the #13763 asset arms balance parentheses; #13718's arm keeps any
    // URL the engine resolved, as it did on main (#13983 review).
    label: 'dynamic import failure whose loopback URL has an open parenthesis in its query (#13983 review)',
    value: 'Failed to fetch dynamically imported module: http://localhost:8123/assets/chunk.js?variant=(',
  },
  {
    label: 'vite css preload from a local copy (#13763)',
    value: 'Unable to preload CSS for http://localhost:8123/assets/app.css',
  },
  {
    // The explicit prefix carries the identity on a plain Error posthog-js
    // built from a string.
    label: 'vite css preload, Error-prefixed on a synthetic Error, from a loopback address (#13763)',
    synthetic: true,
    value: 'Error: Unable to preload CSS for http://127.0.0.1:8123/assets/app-BLweBx53.css',
  },
  {
    label: 'webpack ChunkLoadError with a typed loopback URL (#13763)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 742 failed.\n(error: http://localhost:3000/static/js/742.chunk.js)',
  },
  {
    label: 'webpack CSS ChunkLoadError with a bare loopback URL (#13763)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk vendors-main failed.\n(http://127.0.0.1:3000/static/css/vendors-main.css)',
  },
  {
    // An ordinary query parameter holding a URL is still part of the one URL.
    label: 'vite css preload of a loopback URL whose query holds a URL (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for http://localhost:3000/app.css?next=https://www.ifclite.com/',
  },
  {
    // A query may hold any parenthesis; only the path must balance (#13983 review).
    label: 'webpack ChunkLoadError whose loopback URL has an open parenthesis in its query (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(error: http://localhost:3000/7.js?v=()',
  },
  {
    label: 'mini-css-extract ChunkLoadError with its error type and a loopback URL (#13763)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk 12 failed.\n(error: http://localhost:3000/static/css/12.css)',
  },
  {
    label: 'ChunkLoadError-prefixed value on a synthetic Error (#13763)',
    type: 'Error',
    synthetic: true,
    value: 'ChunkLoadError: Loading chunk 742 failed.\n(timeout: http://[::1]:3000/static/js/742.chunk.js)',
  },
  {
    label: 'webkit module script failure on a loopback page (#13763)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'http://localhost:8123/?model=local',
  },
  {
    // Next.js-style route groups put parentheses in chunk ids and asset paths.
    label: 'ChunkLoadError for a parenthesised route chunk (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk app/(auth)/page failed.\n(error: http://localhost:3000/_next/static/chunks/app/(auth)/page-742.js)',
  },
  {
    // webpack chunk NAMES may contain spaces (#13983 review).
    label: 'ChunkLoadError for a named chunk with a space (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk my reports failed.\n(error: http://localhost:3000/my%20reports.js)',
  },
  {
    label: 'CSS ChunkLoadError for a named chunk with a space (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk my reports failed.\n(error: http://localhost:3000/my%20reports.css)',
  },
  {
    label: 'ChunkLoadError for a named chunk with a colon (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk admin:reports failed.\n(error: http://localhost:3000/admin_reports.js)',
  },
  {
    label: 'CSS ChunkLoadError for a named chunk with a colon (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk admin:reports failed.\n(error: http://localhost:3000/admin_reports.css)',
  },
  {
    // ` failed.` inside a name, not ending a sentence, is part of the name.
    label: 'ChunkLoadError for a chunk named with an inner failed. (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk payment failed.page failed.\n(error: http://localhost/payment%20failed.page.js)',
  },
  {
    label: 'vite css preload under a parenthesised path with a query (#13763 review)',
    value: 'Unable to preload CSS for http://localhost/assets/(auth)/app.css?v=1',
  },
  {
    label: 'webkit module script failure, TypeError-prefixed on a synthetic Error, on a loopback page (#13763 review)',
    type: 'Error',
    synthetic: true,
    value: 'TypeError: Importing a module script failed.',
    currentUrl: 'http://127.0.0.1:8123/',
  },
];

// The mirror of the list above: values that LOOK like registered noise and must
// NOT be dropped, each asserted to keep its own kind, level and fingerprint.
//
// DROPPED_NOISE_SAMPLES plus the carriers pin the EXTENT axis — how much of the
// value an arm may match. This list pins the IDENTITY axis — whether what
// matched is really the third-party failure. `isCesiumRequestError` was precise
// about shape and vague about identity: "carries these three key names among
// its keys" is a generic HTTP-ish shape, so a throwable of ours with those
// fields plus its own was deleted as Cesium noise (#2402 review).
const KEPT_LOOKALIKE_SAMPLES: ReadonlyArray<NoiseSample> = [
  {
    // Cesium's three own properties AND one of ours. Not Cesium's object, so
    // not ours to delete — the arm now requires the own-property set EXACTLY.
    label: 'cesium-shaped keys plus a fourth of our own (#2402 review)',
    value: "'UploadError' captured as exception with keys: response, responseHeaders, statusCode, uploadId",
  },
  {
    // Same three keys, readable ctor, but one key short of Cesium's object.
    label: 'a subset of cesium\'s keys (#2402 review)',
    value: "'HttpProbe' captured as exception with keys: response, statusCode",
  },
  {
    // Cesium's key COUNT and one of its names, but not its object. Pins that
    // the check is set equality and not "three keys, one of which is theirs" —
    // a mutation to `.some(...)` passed everything until this sample existed.
    label: 'three keys, only one of them cesium\'s (#2402 review)',
    value: "'UploadError' captured as exception with keys: response, requestId, uploadId",
  },
  {
    // The v5 token present but not as the `type` field's value.
    label: 'v5 token in the wrong JSON field (#2402)',
    value: JSON.stringify({
      type: 'upload_retry',
      message: 'Failed to initialize WebGL',
      note: '"type": "webglcontextcreationerror"',
    }),
  },
  {
    // Cesium's exact stringification on line one, our diagnostic underneath.
    // Multi-line is how a message of ours carries its own context, and the
    // whole-value constraint has to hold across the newline too.
    label: 'cesium stringification with our own second line (#2402 review)',
    value: "'D_' captured as exception with keys: response, responseHeaders, statusCode\n"
      + 'raised while our uploader was writing chunk 3 of 9',
  },
  {
    // Bare PostHog timeout wording without `AbortError` identity on type or prefix.
    label: 'bare posthog timeout message on plain Error (#12971)',
    type: 'Error',
    value: 'PostHog request timed out after 3000ms',
  },
  {
    label: 'bare posthog timeout message on TypeError (#12971)',
    type: 'TypeError',
    value: 'PostHog request timed out after 3000ms',
  },
  {
    label: 'posthog timeout wording with our own second line (#12971)',
    type: 'AbortError',
    value: 'PostHog request timed out after 3000ms\nraised while uploading chunk 3',
  },
  {
    label: 'non-posthog AbortError timeout (#12971)',
    type: 'AbortError',
    value: 'Request timed out after 3000ms',
  },
  {
    // The production failure this arm must never hide (#2566, #10684).
    label: 'chunk load from production (#13718)',
    type: 'TypeError',
    value: 'error loading dynamically imported module: https://www.ifclite.com/assets/dpl_65JxL5MdjnvmWmZ3w5zy3wa9X1Qg/F6qrZo1V.js',
    expectedKind: 'chunk_load_failed',
  },
  {
    label: 'chunk load from a host that only starts with localhost (#13718)',
    type: 'TypeError',
    value: 'Failed to fetch dynamically imported module: https://localhost.example.com/assets/F6qrZo1V.js',
    expectedKind: 'chunk_load_failed',
  },
  {
    label: 'chunk load with localhost only in the path (#13718)',
    type: 'TypeError',
    value: 'Failed to fetch dynamically imported module: https://www.ifclite.com/localhost/F6qrZo1V.js',
    expectedKind: 'chunk_load_failed',
  },
  {
    label: 'vite css preload from production (#13763)',
    value: 'Unable to preload CSS for https://www.ifclite.com/assets/app.css',
  },
  {
    label: 'vite css preload from a host that only starts with localhost (#13763)',
    value: 'Unable to preload CSS for https://localhost.example.com/assets/app.css',
  },
  {
    // A relative or otherwise unparseable URL is not evidence of a local copy.
    label: 'vite css preload with a path-only URL (#13763)',
    value: 'Unable to preload CSS for /assets/app.css',
  },
  {
    label: 'webpack ChunkLoadError from production (#13763)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 742 failed.\n(error: https://www.ifclite.com/static/js/742.chunk.js)',
  },
  {
    // ChunkLoadError's wording without its name is not webpack's error.
    label: 'chunk-load wording on a plain Error without the ChunkLoadError prefix (#13763)',
    type: 'Error',
    value: 'Loading chunk 742 failed.\n(error: http://localhost:3000/static/js/742.chunk.js)',
  },
  {
    label: 'ChunkLoadError with our own sentence after the URL (#13763)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 742 failed.\n(error: http://localhost:3000/static/js/742.chunk.js)\nwhile our uploader retried',
  },
  {
    label: 'webkit module script failure on the production page (#13763)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'https://www.ifclite.com/?model=secret',
    expectedKind: 'chunk_load_failed',
  },
  {
    label: 'webkit module script failure on a host that only starts with localhost (#13763)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'https://localhost.example.com/',
    expectedKind: 'chunk_load_failed',
  },
  {
    // No page origin, no evidence: the event stays.
    label: 'webkit module script failure without a page URL (#13763)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    expectedKind: 'chunk_load_failed',
  },
  {
    label: 'webkit module script failure with an unparseable page URL (#13763)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'not a url',
    expectedKind: 'chunk_load_failed',
  },
  {
    // WebKit's sentence on an error that is not WebKit's TypeError (#13763 review).
    label: 'module script wording on a non-TypeError on a loopback page (#13763 review)',
    type: 'ModelError',
    value: 'Importing a module script failed.',
    currentUrl: 'http://localhost:8123/',
  },
  {
    label: 'module script wording without its final period on a loopback page (#13763 review)',
    type: 'TypeError',
    value: 'Importing a module script failed',
    currentUrl: 'http://localhost:8123/',
  },
  {
    // `https:` is not a failure type webpack writes; it must not stand in for one.
    label: 'ChunkLoadError with an unknown failure type before a loopback URL (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(https: http://localhost:3000/7.js)',
  },
  {
    label: 'ChunkLoadError with our own parenthesised note after the URL (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(error: http://localhost/7.js)(retry-exhausted)',
  },
  {
    label: 'ChunkLoadError for a spaced chunk name from production (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk my reports failed.\n(error: https://www.ifclite.com/my%20reports.js)',
  },
  {
    // A chunk id never spans a line, so our own line cannot pose as one.
    label: 'ChunkLoadError wording with our own line between id and URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\nwhile retrying failed.\n(error: http://localhost/7.js)',
  },
  ...(['\r', '\u2028', '\u2029', '\u0085', '\0'] as const).flatMap((brk) => [
    {
      // Other line breaks and control characters end an id too. No ` failed.`
      // precedes the break, so only the character guard keeps these.
      label: `ChunkLoadError wording with our own line after a ${JSON.stringify(brk)} break (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading chunk 7${brk}while retrying failed.\n(error: http://localhost/7.js)`,
    },
    {
      label: `CSS ChunkLoadError wording with our own line after a ${JSON.stringify(brk)} break (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading CSS chunk 7${brk}while retrying failed.\n(error: http://localhost/7.css)`,
    },
  ]),
  {
    // A chunk id holds no URL, so a production one ahead of ours survives.
    label: 'ChunkLoadError whose id would absorb a production URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed: https://www.ifclite.com/7.js, retry failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'CSS ChunkLoadError whose id would absorb a production URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk 7 failed: https://www.ifclite.com/7.css, retry failed.\n(error: http://localhost/7.css)',
  },
  {
    // Alone it parses to https://localhost/, but the browser resolves it
    // against the page, so it is a production asset.
    label: 'CSS preload of a scheme-relative path on a production page (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for https:localhost/app.css',
    currentUrl: 'https://www.ifclite.com/viewer/',
  },
  {
    // A protocol-relative production URL is not part of a chunk id either.
    label: 'ChunkLoadError whose id would absorb a protocol-relative URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 from //cdn.example.com/7.js, retry failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'CSS ChunkLoadError whose id would absorb a protocol-relative URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk 7 from //cdn.example.com/7.css, retry failed.\n(error: http://localhost/7.css)',
  },
  {
    // Neither a colon nor a URL: only the sentence guard keeps this.
    label: 'ChunkLoadError whose id would run across an earlier failed sentence (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed. retry failed.\n(error: http://localhost/7.js)',
  },
  {
    // `new URL()` drops a trailing NUL, but the loader never wrote one.
    label: 'CSS preload of a loopback URL with a control character (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for http://localhost/a.css\u0000',
  },
  {
    // `new URL()` removes a tab anywhere, which would make this host loopback.
    label: 'WebKit module failure on a page URL with a control character (#13983 review)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'http://local\thost:5173/',
    expectedKind: 'chunk_load_failed',
  },
  {
    // A production failure earlier on the line is not part of a chunk id.
    label: 'ChunkLoadError whose id would absorb an earlier production failure (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed. (error: https://www.ifclite.com/7.js) and retry failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'CSS ChunkLoadError whose id would absorb an earlier production failure (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk 7 failed. (https://www.ifclite.com/7.css) and retry failed.\n(error: http://localhost/7.css)',
  },
  {
    // webpack always types a JS chunk failure; an untyped one is not its wording.
    label: 'JS ChunkLoadError without a failure type (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(http://localhost/7.js)',
  },
  {
    label: 'CSS ChunkLoadError with a timeout, which mini-css-extract never writes (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk 7 failed.\n(timeout: http://localhost/7.css)',
  },
  {
    label: 'vite css preload wording on an error that is not Vite\'s Error (#13763 review)',
    type: 'ModelError',
    value: 'Unable to preload CSS for http://localhost/app.css',
  },
  // An application error built from `String(cause)` carries the prefix, but
  // its own type says it is ours (#13983 review).
  {
    label: 'vite css preload, Error-prefixed, wrapped by an application error (#13983 review)',
    type: 'ModelError',
    value: 'Error: Unable to preload CSS for http://localhost/app.css',
  },
  {
    label: 'ChunkLoadError-prefixed value wrapped by an application error (#13983 review)',
    type: 'ModelError',
    value: 'ChunkLoadError: Loading chunk 7 failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'CSS ChunkLoadError-prefixed value wrapped by an application error (#13983 review)',
    type: 'ModelError',
    value: 'ChunkLoadError: Loading CSS chunk 7 failed.\n(error: http://localhost/7.css)',
  },
  {
    label: 'webkit module script failure, TypeError-prefixed, wrapped by an application error (#13983 review)',
    type: 'ModelError',
    value: 'TypeError: Importing a module script failed.',
    currentUrl: 'http://localhost:8123/',
  },
  {
    // posthog-js's own wording for a rejection whose reason is a string; the
    // loaders reject with Error objects, so this is someone else's string.
    label: 'vite css preload text as a non-Error promise rejection (#13983 review)',
    type: 'UnhandledRejection',
    value: 'Non-Error promise rejection captured with value: Error: Unable to preload CSS for http://localhost/app.css',
  },
  {
    label: 'prefixed vite css preload text on posthog-js\'s rejection type (#13983 review)',
    type: 'UnhandledRejection',
    value: 'Error: Unable to preload CSS for http://localhost/app.css',
  },
  ...(['\t', '\r', '\n', '\u2028'] as const).map((tail) => ({
    // Trimming once let an invisible tail ride after the URL.
    label: `vite css preload with a ${JSON.stringify(tail)} after the loopback URL (#13983 review)`,
    type: 'Error',
    value: `Unable to preload CSS for http://localhost/app.css${tail}`,
  })),
  {
    label: 'ChunkLoadError whose id would absorb a page-relative https: URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed: https:localhost/7.js, retry failed.\n(error: http://localhost/7.js)',
    currentUrl: 'https://www.ifclite.com/viewer/',
  },
  {
    label: 'CSS ChunkLoadError whose id would absorb a page-relative https: URL (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading CSS chunk (https:localhost/7.css) failed.\n(error: http://localhost/7.css)',
    currentUrl: 'https://www.ifclite.com/viewer/',
  },
  ...(['"https:localhost/7.js"', 'src=https:localhost/7.js', 'HTTPS:localhost/7.js'] as const).flatMap((url) => [
    {
      // Any http(s): word, in any case or after any delimiter, is a URL.
      label: `ChunkLoadError whose id would absorb ${url} (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading chunk 7 from ${url}, retry failed.\n(error: http://localhost/7.js)`,
      currentUrl: 'https://www.ifclite.com/viewer/',
    },
    {
      label: `CSS ChunkLoadError whose id would absorb ${url} (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading CSS chunk 7 from ${url.replace('.js', '.css')}, retry failed.\n(error: http://localhost/7.css)`,
      currentUrl: 'https://www.ifclite.com/viewer/',
    },
  ]),
  {
    // A fresh `TypeError(String(cause))` doubles the name; the prefix needs a
    // generic carrier even when the type is that name.
    label: 'webkit module script failure, TypeError-prefixed on a TypeError (#13983 review)',
    type: 'TypeError',
    value: 'TypeError: Importing a module script failed.',
    currentUrl: 'http://localhost/viewer',
  },
  {
    label: 'ChunkLoadError-prefixed value on a ChunkLoadError (#13983 review)',
    type: 'ChunkLoadError',
    value: 'ChunkLoadError: Loading chunk 7 failed.\n(error: http://localhost/7.js)',
  },
  {
    // `new URL()` maps a zero-width space away, which would make this loopback.
    label: 'vite css preload of a host with a zero-width space (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for http://local\u200bhost/app.css',
  },
  {
    label: 'webkit module script failure on a page host with a zero-width space (#13983 review)',
    type: 'TypeError',
    value: 'Importing a module script failed.',
    currentUrl: 'http://local\u200bhost:8123/',
    expectedKind: 'chunk_load_failed',
  },
  // `new URL()` folds an invisible mark or a full-width or percent-encoded
  // letter into a plain `localhost`, so only an ASCII host may count.
  ...([
    ['a combining grapheme joiner', 'http://local\u034fhost'],
    ['full-width letters', 'http://\uff4c\uff4f\uff43\uff41\uff4c\uff48\uff4f\uff53\uff54'],
    ['a percent-encoded letter', 'http://local%68ost'],
    ['a long s, which case-folds to s', 'http://localho\u017ft'],
  ] as const).flatMap(([what, origin]) => [
    {
      label: `vite css preload of a host with ${what} (#13983 review)`,
      type: 'Error',
      value: `Unable to preload CSS for ${origin}/app.css`,
    },
    {
      label: `dynamic import failure from a host with ${what} (#13983 review)`,
      type: 'TypeError',
      value: `Failed to fetch dynamically imported module: ${origin}/assets/BLweBx53.js`,
    },
    {
      label: `webkit module script failure on a page host with ${what} (#13983 review)`,
      type: 'TypeError',
      value: 'Importing a module script failed.',
      currentUrl: `${origin}:8123/`,
      expectedKind: 'chunk_load_failed',
    },
  ]),
  // A real `new Error(String(cause))` wrapper: not synthetic, so it is ours.
  {
    label: 'vite css preload, Error-prefixed, wrapped by a real Error (#13983 review)',
    type: 'Error',
    value: 'Error: Unable to preload CSS for http://localhost/app.css',
  },
  {
    label: 'ChunkLoadError-prefixed value wrapped by a real Error (#13983 review)',
    type: 'Error',
    value: 'ChunkLoadError: Loading chunk 7 failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'webkit module script failure, TypeError-prefixed, wrapped by a real Error (#13983 review)',
    type: 'Error',
    value: 'TypeError: Importing a module script failed.',
    currentUrl: 'http://localhost:8123/',
  },
  ...(['/\\', '\\/', '\\\\'] as const).flatMap((lead) => [
    {
      // A browser resolves any two leading slashes, either way round, as a
      // protocol-relative URL.
      label: `ChunkLoadError whose id would absorb ${lead}cdn.example.com (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading chunk 7 from ${lead}cdn.example.com/7.js, retry failed.\n(error: http://localhost/7.js)`,
    },
    {
      label: `CSS ChunkLoadError whose id would absorb ${lead}cdn.example.com (#13983 review)`,
      type: 'ChunkLoadError',
      value: `Loading CSS chunk 7 from ${lead}cdn.example.com/7.css, retry failed.\n(error: http://localhost/7.css)`,
    },
  ]),
  // An array of URLs stringifies comma-joined, and `new URL()` folds the
  // second into the first one's pathname, which still ends in the asset, or
  // into its query or hash after one.
  ...(['https://www.ifclite.com', '//cdn.example.com'] as const).flatMap((second) =>
    (['', '?v=1', '#top'] as const).flatMap((tail) => {
      const joined = (first: string, file: string) => `${first}${tail},${second}/${file}`;
      const where = `joined to ${second}${tail ? ` after ${tail}` : ''}`;
      return [
        {
          label: `vite css preload of a loopback URL ${where} (#13983 review)`,
          type: 'Error',
          value: `Unable to preload CSS for ${joined('http://localhost:3000/app.css', 'app.css')}`,
        },
        {
          label: `ChunkLoadError of a loopback URL ${where} (#13983 review)`,
          type: 'ChunkLoadError',
          value: `Loading chunk 7 failed.\n(error: ${joined('http://localhost:3000/7.js', '7.js')})`,
        },
        {
          label: `CSS ChunkLoadError of a loopback URL ${where} (#13983 review)`,
          type: 'ChunkLoadError',
          value: `Loading CSS chunk 7 failed.\n(error: ${joined('http://localhost:3000/7.css', '7.css')})`,
        },
        {
          label: `dynamic import failure of a loopback URL ${where} (#13983 review)`,
          type: 'TypeError',
          value: `Failed to fetch dynamically imported module: ${joined('http://localhost:3000/a.js', 'a.js')}`,
        },
      ];
    })),
  {
    // Any other join still lands the second URL in the path.
    label: 'vite css preload of a loopback URL semicolon-joined to a production one (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for http://localhost:3000/app.css;https://www.ifclite.com/app.css',
  },
  {
    // Dot segments erase the joined URL from the normalized pathname.
    label: 'vite css preload of a loopback URL joined to a production one that dot segments erase (#13983 review)',
    type: 'Error',
    value: 'Unable to preload CSS for http://localhost/app.css;https://cdn.example.com/../../../assets/app.css',
  },
  {
    label: 'ChunkLoadError of a loopback URL joined to a production one that dot segments erase (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(error: http://localhost/7.js;https://cdn.example.com/../../../7.js)',
  },
  ...([',', ';'] as const).flatMap((join) => [
    {
      // `String([first, second])` joins two failures with a comma; the first
      // has no loopback provenance, so its sentence ends the id.
      label: `ChunkLoadError whose id would absorb an earlier failure joined by ${JSON.stringify(join)} (#13983 review)`,
      type: 'Error',
      synthetic: true,
      value: `ChunkLoadError: Loading chunk 7 failed.${join}ChunkLoadError: Loading chunk 8 failed.\n(error: http://localhost:3000/8.js)`,
    },
    {
      label: `CSS ChunkLoadError whose id would absorb an earlier failure joined by ${JSON.stringify(join)} (#13983 review)`,
      type: 'Error',
      synthetic: true,
      value: `ChunkLoadError: Loading CSS chunk 7 failed.${join}ChunkLoadError: Loading CSS chunk 8 failed.\n(error: http://localhost:3000/8.css)`,
    },
  ] as const),
  {
    label: 'ChunkLoadError whose id holds a combining grapheme joiner (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7\u034f failed.\n(error: http://localhost/7.js)',
  },
  {
    label: 'ChunkLoadError whose id holds a zero-width space (#13983 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7\u200b failed.\n(error: http://localhost/7.js)',
  },
  {
    // #13718's arm shares the authority rule: `new URL()` maps the zero-width
    // space away, which would make this production-looking host loopback.
    label: 'dynamic import failure from a host with a zero-width space (#13983 review)',
    type: 'TypeError',
    value: 'Failed to fetch dynamically imported module: http://local\u200bhost:8123/assets/BLweBx53.js',
  },
  {
    label: 'vite css preload with our own parenthesised note after the URL (#13763 review)',
    value: 'Unable to preload CSS for http://localhost/app.css(retry-exhausted)',
  },
  {
    label: 'vite css preload with our own bracketed note after the URL (#13763 review)',
    value: 'Unable to preload CSS for http://localhost/assets/app.css[retry-exhausted]',
  },
  {
    // Vite raises this only for a `.css` dependency.
    label: 'vite css preload wording naming a script (#13763 review)',
    value: 'Unable to preload CSS for http://localhost/assets/app.js',
  },
  {
    // The note itself ends in `.js`, so only the parenthesis balance rejects it.
    label: 'ChunkLoadError with a parenthesised note that ends like a script (#13763 review)',
    type: 'ChunkLoadError',
    value: 'Loading chunk 7 failed.\n(error: http://localhost/7.js)(retry.js)',
  },
  {
    label: 'webkit module script failure, TypeError-prefixed, on the production page (#13763 review)',
    type: 'Error',
    value: 'TypeError: Importing a module script failed.',
    currentUrl: 'https://www.ifclite.com/',
  },
];

// THREE carriers, because one is blind. Each catches a different half-anchored
// matcher, and a matcher anchored at one end passes the other two:
//
//   surrounded     text on both sides — catches an unanchored substring test
//   leading only   text before, sample at the end — catches a `$`-only matcher
//   trailing only  sample first, text after — catches a `^`-only matcher
//
// The first review of #2402 shipped a `^`-only Cesium arm and the harness said
// nothing, because the single carrier it had was `surrounded`: leading text
// already fails `^`, so the arm never fired and the event survived for the
// wrong reason. A carrier set that only probes one end can only find looseness
// at that end.
//
// Module-scoped because #2410 needs the same table one layer down, against the
// benign CLASSIFIER wordings rather than the noise filter's drop arms. One
// definition, so a carrier added for either use protects both.
const CARRIERS: ReadonlyArray<{ label: string; wrap: (value: string) => string }> = [
  { label: 'surrounded', wrap: (v) => `Upload failed: driver shim logged ${v} while retrying` },
  { label: 'leading only', wrap: (v) => `Upload failed: driver shim logged ${v}` },
  { label: 'trailing only', wrap: (v) => `${v} and our upload pipeline then wrote 0 bytes` },
  // Comma-led, because a structural matcher that SPLITS the value has a
  // second way to be loose: glue the sentence onto the last member and it
  // fails the member test, but hand it its own delimiter and it can sail
  // through as one more member. Mutating away the member validation left the
  // three sentences above all passing; this one kills it.
  { label: 'trailing only, comma-led', wrap: (v) => `${v}, and our upload pipeline then wrote 0 bytes` },
];

describe('scrubEvent — the noise filter never drops on a substring', () => {
  /** An autocaptured (uncaught) exception, error-level, with no frames unless given. */
  const autocaptured = (value: string, type = 'Error', currentUrl?: string, synthetic = false, frames?: StackFrames): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{
        type, value, mechanism: { handled: false, synthetic, type: 'generic' },
        ...(frames === undefined ? {} : { stacktrace: { frames } }),
      }],
      $exception_level: 'error',
      ...(currentUrl === undefined ? {} : { $current_url: currentUrl }),
    },
  });
  /** An explicit `captureException` report (ChunkErrorBoundary's shape). */
  const handled = (value: string, type = 'TypeError', currentUrl?: string): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{ type, value, mechanism: { handled: true } }],
      ...(currentUrl === undefined ? {} : { $current_url: currentUrl }),
    },
  });
  /** An AggregateError or `cause` chain: several entries in one event, on a loopback page. */
  const chain = (...entries: Array<{ type: string; value: string }>): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: entries.map((entry) => ({ ...entry, mechanism: { handled: false } })),
      $current_url: 'http://localhost:8123/',
    },
  });
  const localCss = { type: 'Error', value: 'Unable to preload CSS for http://localhost/app.css' };

  it('drops every genuine noise sample (the control for the test below)', () => {
    // Runs first on purpose: without it, the quoted-in-context test could pass
    // vacuously against a matcher that had stopped matching anything at all.
    for (const { label, value, type, currentUrl, synthetic, frames } of DROPPED_NOISE_SAMPLES) {
      assert.equal(scrubEvent(autocaptured(value, type, currentUrl, synthetic, frames)), null, label);
    }
  });

  it('KEEPS a real failure that merely quotes a noise sample, with its identity intact', () => {
    // The reported repro (this PR): an uncaught `Upload failed: driver shim
    // logged {"type":"webglcontextcreationerror"} while retrying` was deleted
    // outright by the MapLibre arm's bare substring test. Sweeping the siblings
    // found the Cesium and Outlook arms doing the same, and sweeping the
    // carriers one axis over found the Cesium arm again from the other end.
    //
    // Presence (`!== null`) is deliberately NOT the whole assertion: an event
    // can survive and still be relabelled benign, fingerprinted into someone
    // else's issue and downgraded off the error list, which buries it just as
    // effectively. Assert the classification, not just the survival.
    for (const { label, value, type, currentUrl, synthetic, frames } of DROPPED_NOISE_SAMPLES) {
      for (const carrier of CARRIERS) {
        const where = `${label} / ${carrier.label}`;
        const out = scrubEvent(autocaptured(carrier.wrap(value), type, currentUrl, synthetic, frames));
        assert.notEqual(out, null, where);
        assert.equal(out?.properties?.error_kind, undefined, where);
        assert.equal(out?.properties?.$exception_fingerprint, undefined, where);
        assert.equal(out?.properties?.$exception_level, 'error', where);
      }
    }
  });

  it('drops a handled loopback chunk report and keeps the handled production one (#13718)', () => {
    assert.equal(scrubEvent(handled('Failed to fetch dynamically imported module: http://localhost:8123/assets/X.js')), null);
    assert.notEqual(scrubEvent(handled('Failed to fetch dynamically imported module: https://www.ifclite.com/assets/X.js')), null);
  });

  it('drops handled loopback CSS-preload, ChunkLoadError and WebKit reports and keeps production ones (#13763)', () => {
    assert.equal(scrubEvent(handled('Unable to preload CSS for http://localhost:8123/assets/a.css', 'Error')), null);
    assert.notEqual(scrubEvent(handled('Unable to preload CSS for https://www.ifclite.com/assets/a.css', 'Error')), null);
    assert.equal(scrubEvent(handled('Loading chunk 7 failed.\n(missing: http://localhost:3000/7.js)', 'ChunkLoadError')), null);
    assert.notEqual(scrubEvent(handled('Loading chunk 7 failed.\n(missing: https://www.ifclite.com/7.js)', 'ChunkLoadError')), null);
    assert.equal(scrubEvent(handled('Importing a module script failed.', 'TypeError', 'http://127.0.0.1:8123/')), null);
    assert.notEqual(scrubEvent(handled('Importing a module script failed.', 'TypeError', 'https://www.ifclite.com/')), null);
  });

  it('keeps an event whose exception list mixes loopback chunk noise with anything else (#13763 review)', () => {
    // Dropping on ANY loopback entry deleted the production failure or our own
    // outer error riding alongside it.
    assert.notEqual(scrubEvent(chain(localCss, { type: 'Error', value: 'Unable to preload CSS for https://www.ifclite.com/app.css' })), null);
    assert.notEqual(scrubEvent(chain({ type: 'Error', value: 'Saving the model failed' }, localCss)), null);
    assert.notEqual(scrubEvent(chain({ type: 'TypeError', value: 'Importing a module script failed.' }, { type: 'Error', value: 'Saving the model failed' })), null);
    assert.equal(scrubEvent(chain(localCss, { type: 'TypeError', value: 'Importing a module script failed.' })), null);
  });

  it('carries a prefixed identity on an entry with no type or a string-built Error, and not on an application wrapper (#13983 review)', () => {
    // The sample tables always set a type, so the absent one is pinned here.
    const entry = (extra: Record<string, unknown>): CaptureEvent => ({
      event: '$exception',
      properties: {
        $exception_list: [{ value: 'Error: Unable to preload CSS for http://localhost/app.css', mechanism: { handled: false }, ...extra }],
      },
    });
    assert.equal(scrubEvent(entry({})), null);
    assert.notEqual(scrubEvent(entry({ type: 'ModelError' })), null);
    // A plain Error counts as built from a string only when posthog-js says so;
    // flagged real, or not flagged at all (a handled capture), it is ours.
    assert.equal(scrubEvent(entry({ type: 'Error', mechanism: { handled: false, synthetic: true } })), null);
    assert.notEqual(scrubEvent(entry({ type: 'Error', mechanism: { handled: false, synthetic: false } })), null);
    assert.notEqual(scrubEvent(entry({ type: 'Error' })), null);
    assert.notEqual(scrubEvent(entry({ type: 'Error', mechanism: { handled: true } })), null);
  });

  it('drops an exception list only when every entry is noise, whichever arm matches it (#13983 review)', () => {
    const scriptError = { type: 'Error', value: 'Script error.' };
    const resizeLoop = { type: 'Error', value: 'ResizeObserver loop completed with undelivered notifications.' };
    const production = { type: 'ChunkLoadError', value: 'Loading chunk 7 failed.\n(error: https://www.ifclite.com/7.js)' };
    const ours = { type: 'Error', value: 'Saving the model failed' };
    // A noise arm used to drop the whole event on ANY entry it matched, taking
    // the production failure or our own error beside it along.
    assert.notEqual(scrubEvent(chain(localCss, scriptError, ours)), null);
    assert.notEqual(scrubEvent(chain(localCss, production, scriptError)), null);
    assert.notEqual(scrubEvent(chain(scriptError, ours)), null);
    assert.notEqual(scrubEvent(chain(ours, resizeLoop)), null);
    // All noise, from any mix of arms, still drops.
    assert.equal(scrubEvent(chain(localCss, scriptError)), null);
    assert.equal(scrubEvent(chain(scriptError, resizeLoop)), null);
  });

  it('classifies the WebKit failure by page origin and still redacts a kept $current_url (#13763)', () => {
    // A query carrying a model id must not affect the origin verdict, and a
    // kept production event still has its $current_url stripped afterwards.
    const kept = scrubEvent({
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'TypeError', value: 'Importing a module script failed.', mechanism: { handled: false } }],
        $current_url: 'https://www.ifclite.com/viewer?model=secret#x',
      },
    });
    assert.equal(kept?.properties?.$current_url, 'https://www.ifclite.com/viewer');
    assert.equal(scrubEvent({
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'TypeError', value: 'Importing a module script failed.', mechanism: { handled: false } }],
        $current_url: 'http://localhost:5173/viewer?model=secret#x',
      },
    }), null);
  });

  it('KEEPS the reported repro verbatim (#2402)', () => {
    // "Verbatim" is the claim in the name, so the message itself is asserted,
    // not just the event's survival and labels: a scrubber that rewrote
    // `$exception_list[0].value` — the redaction pass two functions below walks
    // exactly this field — would satisfy every other assertion here while
    // destroying the thing the test is named for.
    const repro = 'Upload failed: driver shim logged {"type":"webglcontextcreationerror"} while retrying';
    const out = scrubEvent(autocaptured(repro));
    assert.notEqual(out, null);
    const list = out?.properties?.$exception_list as Array<{ value?: unknown }> | undefined;
    assert.equal(list?.[0]?.value, repro);
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
    assert.equal(out?.properties?.$exception_level, 'error');
  });

  it('KEEPS every noise LOOKALIKE with its identity intact (identity axis)', () => {
    // Same assertions as the carrier loop, different axis: these are not the
    // registered noise wrapped in text, they are values whose SHAPE resembles
    // it closely enough that a matcher vague about identity would delete them.
    for (const { label, value, type, currentUrl, synthetic, expectedKind } of KEPT_LOOKALIKE_SAMPLES) {
      const out = scrubEvent(autocaptured(value, type, currentUrl, synthetic));
      assert.notEqual(out, null, label);
      assert.equal(out?.properties?.error_kind, expectedKind, label);
      assert.equal(out?.properties?.$exception_fingerprint, expectedKind ? `ifc-lite:${expectedKind}` : undefined, label);
      assert.equal(out?.properties?.$exception_level, 'error', label);
    }
  });

  it('never drops the v6 wording, even UNCAUGHT (#2354 keeps that family queryable)', () => {
    // The non-widening decision, pinned END TO END rather than on the helper.
    // `isMapWebglInitFailureMessage` deliberately excludes v6's wording, and the
    // map-webgl unit tests pin that — but nothing there stops a future editor
    // restating the wording in the drop arm itself, which would silently undo
    // #2354's keep-and-downgrade. This asserts through `scrubEvent`: the event
    // survives AND arrives classified, downgraded and fingerprinted, which is
    // the outcome #2354 chose over deleting it.
    const out = scrubEvent(autocaptured(
      'WebGL2 is required to display this map. We are sorry, but it seems that your browser does not support WebGL2.',
    ));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, 'webgl_unavailable');
    assert.equal(out?.properties?.$exception_level, 'warning');
    assert.equal(out?.properties?.$exception_fingerprint, 'ifc-lite:webgl_unavailable');
  });

  it('downgrades a moved file to warning, but not the Safari crash that shares its wording', () => {
    // A file that moved between the pick and the read is user-side, transient
    // and unfixable from here - the same bar `cancelled` and
    // `webgl_unavailable` clear - so it is kept, classified and fingerprinted,
    // just not competing with real breakage at error level.
    const moved = scrubEvent(exceptionEvent(
      'A requested file or directory could not be found at the time an operation was processed.',
      { $exception_level: 'error' },
    ));
    assert.notEqual(moved, null);
    assert.equal(moved?.properties?.error_kind, 'file_unreadable');
    assert.equal(moved?.properties?.$exception_level, 'warning');
    assert.equal(moved?.properties?.$exception_fingerprint, 'ifc-lite:file_unreadable');

    // And the reason the downgrade is safe: WebKit gives a reconciler crash the
    // SAME text as a vanished file, and an uncontextualised occurrence is not
    // claimed as a load failure. If it were, this downgrade would be hiding a
    // hard React crash behind a warning.
    const safariCrash = scrubEvent(exceptionEvent(
      'The object can not be found here.',
      { $exception_level: 'error' },
    ));
    assert.notEqual(safariCrash, null);
    assert.equal(safariCrash?.properties?.error_kind, undefined);
    assert.equal(safariCrash?.properties?.$exception_level, 'error');
    assert.equal(safariCrash?.properties?.$exception_fingerprint, undefined);

    // The same wording INSIDE a load is the real thing, and is downgraded.
    const safariLoad = scrubEvent(exceptionEvent(
      'The object can not be found here.',
      { $exception_level: 'error', context: 'ifc_model_load' },
    ));
    assert.equal(safariLoad?.properties?.error_kind, 'file_unreadable');
    assert.equal(safariLoad?.properties?.$exception_level, 'warning');
  });

  it('KEEPS a Cesium-shaped stringification whose key list is really a sentence', () => {
    // The `^`-only arm's exact escape (CodeRabbit, round two of this PR): the
    // three key names are all present and the value starts correctly, so every
    // lookahead was satisfied and our trailing sentence went with it.
    const out = scrubEvent(autocaptured(
      'RequestErrorEvent captured as exception with keys: statusCode, response, '
      + 'responseHeaders and our uploader then wrote 0 bytes',
    ));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_level, 'error');
  });

  it('KEEPS a Cesium-shaped value whose key list runs past the bounded scan', () => {
    // The bound on the captured key list is not cosmetic. posthog caps its key
    // list at 40 characters, so a tail this long is by construction not its
    // stringification — and if the end anchor were dropped, the matcher would
    // read the first few hundred characters, find a tidy key list, and delete
    // whatever our sentence said after it. Mutating the `$` away is invisible
    // to every other test here, because the capture is greedy to end-of-line.
    const padding = Array.from({ length: 60 }, (_, i) => `padKey${String(i).padStart(4, '0')}`).join(', ');
    const out = scrubEvent(autocaptured(
      `'D_' captured as exception with keys: statusCode, response, responseHeaders, ${padding} `
      + 'and our uploader then wrote 0 bytes',
    ));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_level, 'error');
  });

  it('still drops Cesium\'s stringification whatever the key order or spacing', () => {
    // Validating the list instead of matching it literally is what buys this:
    // posthog sorts and `", "`-joins the keys today, and that is not our
    // contract to depend on.
    assert.equal(
      scrubEvent(autocaptured('Object captured as exception with keys: statusCode,response,responseHeaders')),
      null,
    );
    assert.equal(
      scrubEvent(autocaptured("'D_' captured as exception with keys: responseHeaders, statusCode, response")),
      null,
    );
  });

  it('still drops a genuine v5 payload whose statusMessage quotes a carrier sentence', () => {
    // The structural arm keys on the `type` FIELD, so hostile-looking prose in
    // the driver's own `statusMessage` — vendor text we do not control — cannot
    // rescue an event that IS MapLibre's failure.
    const payload = JSON.stringify({
      statusMessage: 'Upload failed: while retrying, "type": "webglcontextcreationerror"',
      type: 'webglcontextcreationerror',
      message: 'Failed to initialize WebGL',
    });
    assert.equal(scrubEvent(autocaptured(payload)), null);
  });

  it('KEEPS a JSON payload that carries the token in the wrong field', () => {
    // Structural, not "contains a type key": a serialized log line whose `type`
    // is something else entirely, or whose message is not MapLibre's wording,
    // is not MapLibre's failure and is not ours to delete.
    const wrongType = JSON.stringify({
      type: 'upload_retry',
      message: 'Failed to initialize WebGL',
      note: '"type": "webglcontextcreationerror"',
    });
    const wrongMessage = JSON.stringify({
      type: 'webglcontextcreationerror',
      message: 'Failed to initialize WebGL renderer for the section overlay',
    });
    assert.notEqual(scrubEvent(autocaptured(wrongType)), null);
    assert.notEqual(scrubEvent(autocaptured(wrongMessage)), null);
  });
});

describe('scrubEvent & beforeSend — PostHog SDK request timeout noise (#12971)', () => {
  const bundleFrames = [
    { filename: 'https://www.ifclite.com/assets/index-abc123.js', function: 'timeoutAbortReason' },
  ];

  const posthogTimeoutEvent = (
    entry: Record<string, unknown>,
    extraProps: Record<string, unknown> = {},
  ): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [entry],
      $exception_level: 'error',
      ...extraProps,
    },
  });

  it('drops unhandled AbortError timeouts (with and without duration, frameless and with bundle frames)', () => {
    for (const value of ['PostHog request timed out after 3000ms', 'PostHog request timed out']) {
      for (const stacktrace of [undefined, { frames: bundleFrames }]) {
        const event = () => posthogTimeoutEvent({
          type: 'AbortError',
          value,
          mechanism: { handled: false, synthetic: false, type: 'generic' },
          ...(stacktrace ? { stacktrace } : {}),
        });
        assert.equal(scrubEvent(event()), null, `scrubEvent: ${value}`);
        assert.equal(beforeSend(event()), null, `beforeSend: ${value}`);
      }
    }
  });

  it('drops unhandled stringified AbortError timeout forms across SDK coercer types, but not wrapped carriers or wrong types', () => {
    for (const value of [
      'AbortError: PostHog request timed out after 3000ms',
      'AbortError: PostHog request timed out',
    ]) {
      for (const type of ['AbortError', 'Error', 'DOMException', undefined] as const) {
        const entry: Record<string, unknown> = {
          value,
          mechanism: { handled: false, synthetic: true, type: 'generic' },
          ...(type !== undefined ? { type } : {}),
        };
        assert.equal(scrubEvent(posthogTimeoutEvent(entry)), null, `scrubEvent (${String(type)}): ${value}`);
        assert.equal(beforeSend(posthogTimeoutEvent(entry)), null, `beforeSend (${String(type)}): ${value}`);
      }
      // Wrong error type keeps the event even with the prefix.
      assert.notEqual(
        scrubEvent(posthogTimeoutEvent({
          type: 'TypeError',
          value,
          mechanism: { handled: false },
        })),
        null,
      );
      // Carrier-wrapped stringified forms must never be dropped.
      for (const carrier of CARRIERS) {
        const wrapped = carrier.wrap(value);
        const out = scrubEvent(posthogTimeoutEvent({
          type: 'Error',
          value: wrapped,
          mechanism: { handled: false },
        }));
        assert.notEqual(out, null, `${carrier.label}: ${wrapped}`);
        if (!wrapped.startsWith('AbortError:')) {
          assert.equal(out?.properties?.error_kind, undefined, carrier.label);
          assert.equal(out?.properties?.$exception_fingerprint, undefined, carrier.label);
          assert.equal(out?.properties?.$exception_level, 'error', carrier.label);
        }
      }
    }
  });

  it('KEEPS handled AbortError timeouts (and entries without unhandled mechanism)', () => {
    const handled = scrubEvent(posthogTimeoutEvent({
      type: 'AbortError',
      value: 'PostHog request timed out after 3000ms',
      mechanism: { handled: true, type: 'generic' },
      stacktrace: { frames: bundleFrames },
    }));
    assert.notEqual(handled, null);
    assert.equal(handled?.properties?.error_kind, undefined);
    assert.equal(handled?.properties?.$exception_fingerprint, undefined);
    assert.equal(handled?.properties?.$exception_level, 'error');

    const handledBeforeSend = beforeSend(posthogTimeoutEvent({
      type: 'AbortError',
      value: 'PostHog request timed out',
      mechanism: { handled: true, type: 'generic' },
    }));
    assert.notEqual(handledBeforeSend, null);

    const noMechanism = scrubEvent(posthogTimeoutEvent({
      type: 'AbortError',
      value: 'PostHog request timed out after 3000ms',
    }));
    assert.notEqual(noMechanism, null);
  });

  it('KEEPS non-AbortError types carrying the bare timeout wording', () => {
    for (const type of ['Error', 'TypeError']) {
      const out = beforeSend(posthogTimeoutEvent({
        type,
        value: 'PostHog request timed out after 3000ms',
        mechanism: { handled: false, type: 'generic' },
      }));
      assert.notEqual(out, null, type);
      assert.equal(out?.properties?.error_kind, undefined, type);
      assert.equal(out?.properties?.$exception_fingerprint, undefined, type);
      assert.equal(out?.properties?.$exception_level, 'error', type);
    }
  });

  it('KEEPS an app error that merely quotes the PostHog timeout wording, with its own fingerprint and severity', () => {
    const quoted = 'Telemetry flush failed: PostHog request timed out after 3000ms while exporting report';
    for (const type of ['Error', 'AbortError']) {
      const out = beforeSend(posthogTimeoutEvent(
        {
          type,
          value: quoted,
          mechanism: { handled: false, type: 'generic' },
          stacktrace: { frames: bundleFrames },
        },
        { $exception_fingerprint: 'app:telemetry-flush' },
      ));
      assert.notEqual(out, null, type);
      const list = out?.properties?.$exception_list as Array<{ value?: unknown }> | undefined;
      assert.equal(list?.[0]?.value, quoted);
      assert.equal(out?.properties?.error_kind, undefined, type);
      assert.equal(out?.properties?.$exception_fingerprint, 'app:telemetry-flush', type);
      assert.equal(out?.properties?.$exception_level, 'error', type);
    }
  });
});

describe('beforeSend — native app bridge rejection in an in-app browser (#14658)', () => {
  const recorded = {
    type: 'DOMException',
    value: 'InvalidAccessError: The object does not support the operation or argument.',
    mechanism: { handled: false, synthetic: false, type: 'generic' },
    stacktrace: { frames: [NATIVE_POST_MESSAGE] },
  };
  const send = (...entries: Record<string, unknown>[]) => beforeSend({
    event: '$exception',
    properties: { $exception_list: entries, $exception_level: 'error' },
  });

  it('drops the event as it was recorded', () => {
    assert.equal(send(recorded), null);
  });

  it('KEEPS the same WebKit wording when it could be ours', () => {
    const ours = { filename: 'https://www.ifclite.com/assets/index-abc123.js', function: 'postMessage', in_app: true };
    const kept: Record<string, Record<string, unknown>> = {
      'a frame of ours beside the native one': { stacktrace: { frames: [ours, NATIVE_POST_MESSAGE] } },
      'a function of ours named postMessage': { stacktrace: { frames: [ours] } },
      'another native function': { stacktrace: { frames: [{ ...NATIVE_POST_MESSAGE, function: 'close' }] } },
      'no stack': { stacktrace: undefined },
      'a handled report': { mechanism: { handled: true, type: 'generic' } },
      'another error type': { type: 'Error' },
      'a postMessage failure of ours': { value: 'DataCloneError: The object can not be cloned.' },
    };
    for (const [label, change] of Object.entries(kept)) {
      assert.notEqual(send({ ...recorded, ...change }), null, label);
    }
    assert.notEqual(send(recorded, { type: 'Error', value: 'Saving the model failed', mechanism: { handled: false } }), null, 'an error of ours in the same chain');
  });
});

describe('scrubEvent — issue grouping', () => {
  it('collapses every stream-watchdog variant onto one fingerprint', () => {
    // The volatile mesh count used to mint a separate PostHog issue (and a
    // separate GitHub issue) per value — eleven issues for one bug.
    const a = scrubEvent(exceptionEvent('Geometry stream stalled after 40000ms. Last rendered meshes: 120070.'));
    const b = scrubEvent(exceptionEvent('Geometry stream stalled after 38374ms. Last rendered meshes: 0.'));
    assert.equal(a?.properties?.$exception_fingerprint, 'ifc-lite:geometry_stream_stalled');
    assert.equal(
      a?.properties?.$exception_fingerprint,
      b?.properties?.$exception_fingerprint,
    );
  });

  it('gives each recognised family its OWN fingerprint (no over-grouping)', () => {
    const stalled = scrubEvent(exceptionEvent('Geometry stream stalled after 40000ms. Last rendered meshes: 5.'));
    const worker = scrubEvent(exceptionEvent('Geometry worker failed: worker terminated unexpectedly'));
    const oom = scrubEvent(exceptionEvent('Array buffer allocation failed'));
    assert.equal(stalled?.properties?.$exception_fingerprint, 'ifc-lite:geometry_stream_stalled');
    assert.equal(worker?.properties?.$exception_fingerprint, 'ifc-lite:geometry_worker_crash');
    assert.equal(oom?.properties?.$exception_fingerprint, 'ifc-lite:out_of_memory');
  });

  it('collapses the file-moved NotFoundError onto the file_unreadable fingerprint (#3731)', () => {
    // Four PostHog issues carried this condition (#2546, #2860, #3324, #3731),
    // each a fresh GitHub issue, because an unclassified message keeps
    // PostHog's default type+message+stack grouping and the stack names the
    // hashed bundle it came from. Both engine wordings, and the
    // NotReadableError sibling, must land on ONE fingerprint.
    const chromium = scrubEvent(exceptionEvent(
      'A requested file or directory could not be found at the time an operation was processed.',
    ));
    const webkit = scrubEvent(exceptionEvent('The object can not be found here.', {
      context: 'ifc_model_load',
    }));
    const unreadable = scrubEvent(exceptionEvent(
      'NotReadableError: The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.',
    ));
    assert.equal(chromium?.properties?.$exception_fingerprint, 'ifc-lite:file_unreadable');
    assert.equal(webkit?.properties?.$exception_fingerprint, 'ifc-lite:file_unreadable');
    assert.equal(unreadable?.properties?.$exception_fingerprint, 'ifc-lite:file_unreadable');
    assert.equal(chromium?.properties?.error_kind, 'file_unreadable');
  });

  it('keeps a Safari reconciler crash out of the file_unreadable group (no load context)', () => {
    // WebKit words the removeChild/insertBefore failure with its generic
    // NotFoundError text, the same string a vanished file gets, so the message
    // alone cannot separate them. A reconciler crash is UNCAUGHT and reaches
    // PostHog with no `context`; that absence is what keeps it out of the
    // file-picker issue and off the "your file moved" message.
    const out = scrubEvent(exceptionEvent('The object can not be found here.'));
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
  });

  it('keeps the DOM-mutation NotFoundError out of the file_unreadable group', () => {
    // Same DOMException name, different failure entirely (#1229/#1230/#1232,
    // the family harden-dom-mutations.ts suppresses). Grouping it with a moved
    // file would bury a React-reconciler crash under a file-picker message.
    const out = scrubEvent(exceptionEvent(
      "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
    ));
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
    assert.equal(out?.properties?.error_kind, undefined);
  });

  it('leaves unrecognised exceptions on PostHog default grouping', () => {
    const out = scrubEvent(exceptionEvent("Cannot read properties of undefined (reading 'toLowerCase')"));
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
  });

  it('never overrides a fingerprint chosen at the capture site', () => {
    const out = scrubEvent(exceptionEvent('Array buffer allocation failed', {
      $exception_fingerprint: 'deliberate-group',
    }));
    assert.equal(out?.properties?.$exception_fingerprint, 'deliberate-group');
  });

  it('does not fingerprint non-exception events', () => {
    const out = scrubEvent({ event: 'ifc_model_loaded', properties: {} } as CaptureEvent);
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
  });
});

describe('scrubEvent — nested + message redaction', () => {
  it('redacts a confidential model name nested inside an object', () => {
    // Regression: scrubProperties only walked top-level keys, so anything one
    // level down sailed straight through the privacy guard.
    const out = scrubEvent({
      event: 'custom',
      properties: { meta: { file_name: 'Confidential-Tower.ifc', detail: '/Users/me/Tower.ifc', count: 2 } },
    } as CaptureEvent);
    const meta = out?.properties?.meta as Record<string, unknown>;
    assert.equal(meta.file_name, undefined);
    assert.equal(meta.detail, '[redacted]');
    assert.equal(meta.count, 2);
  });

  it('redacts inside arrays of objects', () => {
    const out = scrubEvent({
      event: 'custom',
      properties: { models: [{ title: 'Client HQ' }, { detail: 'C:\\jobs\\HQ.ifc' }] },
    } as CaptureEvent);
    const models = out?.properties?.models as Record<string, unknown>[];
    assert.equal(models[0].title, undefined);
    assert.equal(models[1].detail, '[redacted]');
  });

  it('cuts a file name out of an exception message but keeps the message', () => {
    // The stream watchdog used to embed `file.name`; fixed at the source, but
    // the net has to cover it — three such names reached error tracking.
    const out = scrubEvent(exceptionEvent(
      'Geometry stream stalled after 40580ms while loading SV3822-UIH-CN-001-M3D-EST-003-PA.ifc. Last rendered meshes: 0.',
    ));
    const value = (out?.properties?.$exception_list as { value: string }[])[0].value;
    assert.ok(!value.includes('SV3822'), `file name survived: ${value}`);
    assert.ok(value.includes('[file]'));
    assert.ok(value.includes('Geometry stream stalled after 40580ms'));
    // Classification still works — it matches the stable prefix.
    assert.equal(out?.properties?.error_kind, 'geometry_stream_stalled');
  });

  it('redacts non-ASCII model names in $exception_values too', () => {
    const out = scrubEvent({
      event: '$exception',
      properties: {
        $exception_values: ['Geometry stream stalled while loading 16201598 Østraadt Havn - Fabian 2.ifc.'],
      },
    } as CaptureEvent);
    const values = out?.properties?.$exception_values as string[];
    assert.ok(!values[0].includes('Østraadt'), `file name survived: ${values[0]}`);
    assert.ok(values[0].includes('[file]'));
  });

  it('redacts every model name that actually reached error tracking', () => {
    // The four real leaked names, verbatim from the PostHog corpus. Spaces,
    // non-ASCII, underscores and embedded dots all have to survive redaction.
    const leaked: [string, string][] = [
      ['SV3822-UIH-CN-001-M3D-EST-003-PA.ifc', 'SV3822'],
      ['16201598 Østraadt Havn - Hovedfil BT1 Fabian 2.ifc', 'Østraadt'],
      ['bwk_rv bn15.ifc', 'bwk_rv'],
      ['Luxembourg_EMEA RTC_SST_EXE_4000.1_TOUS_Maquette HYD.ifc', 'Luxembourg'],
    ];
    for (const [name, secret] of leaked) {
      const out = scrubEvent(exceptionEvent(
        `Geometry stream stalled after 40000ms while loading ${name}. Last rendered meshes: 7.`,
      ));
      const value = (out?.properties?.$exception_list as { value: string }[])[0].value;
      assert.ok(!value.includes(secret), `leaked "${secret}" in: ${value}`);
      assert.equal(
        value,
        'Geometry stream stalled after 40000ms while loading [file]. Last rendered meshes: 7.',
      );
    }
  });

  it('redacts an ALL-LOWER-CASE model name, prefix and all', () => {
    // A "looks name-ish" heuristic left the client prefix behind here —
    // `while loading acme tower.ifc` scrubbed to `while loading acme [file]`,
    // still shipping the client name. The stop-word rule takes the whole name.
    for (const [message, secret] of [
      ['Geometry stream stalled after 40000ms while loading confidential tower.ifc.', 'confidential'],
      ['Failed to load acme corporate headquarters phase two.ifc', 'acme'],
    ] as [string, string][]) {
      const out = scrubEvent(exceptionEvent(message));
      const value = (out?.properties?.$exception_list as { value: string }[])[0].value;
      assert.ok(!value.includes(secret), `leaked "${secret}" in: ${value}`);
    }
  });

  it('does not start the run inside a stop-word', () => {
    // Without a leading \b the run could begin mid-word ("loading" -> "oading"),
    // sailing past the stop-list and leaking the prefix anyway.
    const out = scrubEvent(exceptionEvent('x while loading confidential tower.ifc.'));
    const value = (out?.properties?.$exception_list as { value: string }[])[0].value;
    assert.equal(value, 'x while loading [file].');
  });

  it('redacts a JSON model name too (IFC5/ifcx models are JSON)', () => {
    const out = scrubEvent(exceptionEvent('Failed to parse Client-Tower-A.json'));
    const value = (out?.properties?.$exception_list as { value: string }[])[0].value;
    assert.ok(!value.includes('Client-Tower-A'), value);
  });

  it('does not over-redact messages that merely mention an extension', () => {
    // The run must stop at ordinary lower-case message words, or a stray
    // extension would swallow the whole (useful) message.
    const cases = [
      'Could not parse the .ifc header',
      "Cannot read properties of undefined (reading 'toLowerCase')",
      'Failed to fetch dynamically imported module: https://www.ifclite.com/assets/index-B42.js',
    ];
    for (const c of cases) {
      const out = scrubEvent(exceptionEvent(c));
      assert.equal((out?.properties?.$exception_list as { value: string }[])[0].value, c);
    }
  });

  it('redacts in linear time on a hostile message (no catastrophic backtracking)', () => {
    const started = Date.now();
    scrubEvent(exceptionEvent(`${'x-1 '.repeat(5000)}nope`));
    assert.ok(Date.now() - started < 1000, 'redaction regex backtracked');
  });

  it('does NOT delete stack-frame keys that look sensitive', () => {
    // `resolved_name` / `mangled_name` match SENSITIVE_KEY's `name` word.
    // Walking into $exception_list with the key rules would erase every stack
    // trace we have — the whole point of error tracking.
    const out = scrubEvent({
      event: '$exception',
      properties: {
        $exception_list: [{
          type: 'Error',
          value: 'boom',
          stacktrace: { frames: [{ resolved_name: 'appendToBatches', source: '/assets/store.js', line: 4914 }] },
        }],
      },
    } as CaptureEvent);
    const frame = (out?.properties?.$exception_list as {
      stacktrace: { frames: Record<string, unknown>[] };
    }[])[0].stacktrace.frames[0];
    assert.equal(frame.resolved_name, 'appendToBatches');
    assert.equal(frame.source, '/assets/store.js');
    assert.equal(frame.line, 4914);
  });

  it('survives a self-referencing property object', () => {
    const cyclic: Record<string, unknown> = { count: 1 };
    cyclic.self = cyclic;
    const out = scrubEvent({ event: 'custom', properties: { nested: cyclic } } as CaptureEvent);
    assert.equal((out?.properties?.nested as Record<string, unknown>).count, 1);
  });

  it('leaves a null-valued property alone', () => {
    const out = scrubEvent({ event: 'custom', properties: { thing: null } } as CaptureEvent);
    assert.equal(out?.properties?.thing, null);
  });
});

// Issues #1196 and #2527: a Rust panic in the wasm engine reaches error
// tracking as a content-free `unreachable` — the panic hook printed the real
// message + location to the console, but the console is not captured, so the
// auto-filed GitHub issue carries nothing to triage. The engine's panic hook
// now stashes the panic's SOURCE LOCATION (never the payload message, which
// can embed model data) on `globalThis.__ifclite_wasm_panic`; scrubEvent
// attaches it to the trap exception as `wasm_panic_location`. These pin that
// contract.
describe('scrubEvent — wasm trap panic-location attribution (#2527)', () => {
  type PanicGlobal = { __ifclite_wasm_panic?: unknown };
  const g = globalThis as PanicGlobal;
  const stashPanic = (
    location: unknown = 'geometry/src/mesh_weld.rs:412:9',
    at: unknown = Date.now(),
  ): void => {
    g.__ifclite_wasm_panic = { location, at };
  };
  afterEach(() => {
    delete g.__ifclite_wasm_panic;
  });

  it('attaches the stashed location to a bare `unreachable` trap and consumes the stash', () => {
    stashPanic();
    const out = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(out?.properties?.wasm_panic_location, 'geometry/src/mesh_weld.rs:412:9');
    assert.equal(g.__ifclite_wasm_panic, undefined, 'stash must be consumed');
    // A later identical trap without a fresh stash carries nothing.
    const later = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(later?.properties?.wasm_panic_location, undefined);
  });

  it('recognises the trap by its stable `.type` when the message is unfamiliar', () => {
    stashPanic();
    // The value deliberately matches NONE of the known trap phrasings, so this
    // test discriminates the `.type === 'RuntimeError'` arm from the message
    // fallback (a fixture that matched both would let either arm rot).
    const out = scrubEvent({
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'RuntimeError', value: 'Aborted(native code crashed)' }],
      },
    } as CaptureEvent);
    assert.equal(out?.properties?.wasm_panic_location, 'geometry/src/mesh_weld.rs:412:9');
  });

  it('recognises a known trap phrasing when the type is a plain Error', () => {
    // The other arm, isolated: string-only path where the wrap lost the type.
    stashPanic();
    const out = scrubEvent(exceptionEvent('memory access out of bounds'));
    assert.equal(out?.properties?.wasm_panic_location, 'geometry/src/mesh_weld.rs:412:9');
  });

  it('leaves the stash alone for a non-trap exception (no mislabelling)', () => {
    stashPanic();
    const out = scrubEvent(exceptionEvent("Cannot read properties of undefined (reading 'x')"));
    assert.equal(out?.properties?.wasm_panic_location, undefined);
    // Still there for the trap that IS about to be captured.
    assert.notEqual(g.__ifclite_wasm_panic, undefined);
  });

  it('ignores a stale stash (a suppressed trap from long ago must not mislabel)', () => {
    stashPanic('geometry/src/old.rs:1:1', Date.now() - 10 * 60_000);
    const out = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(out?.properties?.wasm_panic_location, undefined);
    assert.equal(g.__ifclite_wasm_panic, undefined, 'stale stash is still consumed');
  });

  it('never clobbers a location set explicitly at the capture site', () => {
    stashPanic('geometry/src/other.rs:2:2');
    const out = scrubEvent(exceptionEvent('unreachable', { wasm_panic_location: 'chosen/at/site.rs:1:1' }));
    assert.equal(out?.properties?.wasm_panic_location, 'chosen/at/site.rs:1:1');
  });

  it('still passes the attached value through the privacy net', () => {
    // The Rust side sanitises build-machine prefixes, but the scrub is the
    // net: a location that still looks like a local absolute path is redacted.
    stashPanic('/Users/dev/secret-project/lib.rs:3:3');
    const out = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(out?.properties?.wasm_panic_location, '[redacted]');
  });

  it('does not attach to non-exception events even with a fresh stash', () => {
    stashPanic();
    const out = scrubEvent({ event: 'ifc_model_loaded', properties: {} } as CaptureEvent);
    assert.equal(out?.properties?.wasm_panic_location, undefined);
    assert.notEqual(g.__ifclite_wasm_panic, undefined);
  });

  it('survives a malformed stash without attaching or crashing, and consumes it on the trap', () => {
    g.__ifclite_wasm_panic = 'not-an-object';
    const a = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(a?.properties?.wasm_panic_location, undefined);
    // The malformed stash must be consumed by the trap that saw it, not left
    // to linger on the global and mislabel a later one.
    assert.equal(g.__ifclite_wasm_panic, undefined, 'malformed stash must be consumed');
    g.__ifclite_wasm_panic = { location: 42, at: Date.now() };
    const b = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(b?.properties?.wasm_panic_location, undefined);
  });

  // A bare "unreachable" also appears in ordinary network-failure phrasing
  // ("network is unreachable", "host unreachable") — none of them are wasm
  // traps. Matching them would consume the panic stash and stamp a genuine
  // Rust panic location onto an unrelated network error, leaving the real
  // trap that arrives a moment later with nothing.
  it('does not treat a network-unreachable failure as a wasm trap', () => {
    stashPanic();
    const out = scrubEvent(exceptionEvent('Failed to fetch: network is unreachable'));
    assert.equal(out?.properties?.wasm_panic_location, undefined);
    // The stash survives for the real trap that follows.
    assert.notEqual(g.__ifclite_wasm_panic, undefined);
    const trap = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(trap?.properties?.wasm_panic_location, 'geometry/src/mesh_weld.rs:412:9');
  });

  it('keeps the #1196 doctrine: attribution adds a property, never a kind or fingerprint', () => {
    stashPanic();
    const out = scrubEvent(exceptionEvent('unreachable'));
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
  });
});

// Issue #1903. A transient user-side network drop reached error tracking at
// `$exception_level: 'error'` with `error_kind: 'unknown'` and no fingerprint —
// indistinguishable from the app being broken. These pin the new contract:
// recognise it, group it, downgrade it, and drop only the provably-offline case.
describe('scrubEvent — benign network failures (#1903)', () => {
  // The exact event shape captured in production: bare WebKit phrasing, no
  // `stacktrace` key at all (a fetch rejection has no frames of ours).
  const safariLoadFailed = (extraProps: Record<string, unknown> = {}): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{ type: 'TypeError', value: 'Load failed', mechanism: { handled: true } }],
      $exception_level: 'error',
      context: 'ifc_model_load',
      ...extraProps,
    },
  });

  it('recognises and fingerprints a bare transport failure', () => {
    const out = scrubEvent(safariLoadFailed());
    assert.equal(out?.properties?.error_kind, 'network_unavailable');
    assert.equal(out?.properties?.$exception_fingerprint, 'ifc-lite:network_unavailable');
  });

  it('downgrades it from error to warning', () => {
    const out = scrubEvent(safariLoadFailed());
    assert.equal(out?.properties?.$exception_level, 'warning');
  });

  it('downgrades a cancellation too', () => {
    const out = scrubEvent(exceptionEvent('The operation was aborted', {
      $exception_level: 'error',
    }));
    assert.equal(out?.properties?.error_kind, 'cancelled');
    assert.equal(out?.properties?.$exception_level, 'warning');
  });

  it('drops the event entirely when the browser reported the user offline', () => {
    assert.equal(scrubEvent(safariLoadFailed({ online: false })), null);
    // Online is kept: a dead CDN edge reads identically to a client, and that
    // one IS ours to fix.
    assert.notEqual(scrubEvent(safariLoadFailed({ online: true })), null);
  });

  it('keeps a real engine-binary failure LOUD (a broken deploy must not be muted)', () => {
    const out = scrubEvent(exceptionEvent(
      'Failed to load the WASM engine binary (ifc-lite_bg.wasm) in ifc-lite-bridge: Load failed',
      { $exception_level: 'error', online: false },
    ));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, 'wasm_engine_load');
    assert.equal(out?.properties?.$exception_level, 'error');
    // `wasm` is not a model extension, so the privacy scrub leaves the binary
    // name — which is the whole point of the attribution — intact.
    assert.match(
      (out?.properties?.$exception_list as { value: string }[])[0].value,
      /ifc-lite_bg\.wasm/,
    );
  });

  it('never clobbers a level deliberately chosen at the capture site', () => {
    const out = scrubEvent(safariLoadFailed({ $exception_level: 'fatal' }));
    assert.equal(out?.properties?.$exception_level, 'fatal');
  });

  // ── #2410 ────────────────────────────────────────────────────────────────
  // The drop above was keyed on a bare-substring classifier one layer down, so
  // an actionable failure of OURS that merely quoted a transport phrase was
  // classified `network_unavailable`, downgraded off the error list, and —
  // whenever `navigator.onLine` happened to be false — deleted outright.
  //
  // This is DROPPED_NOISE_SAMPLES' structural trick applied one layer down:
  // registering the wordings each benign classifier arm matches means the
  // carrier test below fails the moment an arm stops constraining the whole
  // value. `cancelled` is registered alongside them because it is in the same
  // `BENIGN_ERROR_KINDS` set and its arm had the identical defect — no offline
  // gate needed to trip it, since the downgrade half applies unconditionally.
  const BENIGN_CLASSIFIER_WORDINGS: ReadonlyArray<{ label: string; kind: string; value: string }> = [
    { label: 'webkit transport (#1903)', kind: 'network_unavailable', value: 'Load failed' },
    { label: 'chromium transport (#1903)', kind: 'network_unavailable', value: 'Failed to fetch' },
    {
      label: 'gecko transport (#1903)',
      kind: 'network_unavailable',
      value: 'NetworkError when attempting to fetch resource.',
    },
    {
      label: 'cfnetwork connection lost (#1903)',
      kind: 'network_unavailable',
      value: 'The network connection was lost.',
    },
    { label: 'bare cancellation (#2410)', kind: 'cancelled', value: 'cancelled' },
    { label: 'gecko abort wording (#2410)', kind: 'cancelled', value: 'The operation was aborted' },
  ];

  /** Autocaptured, error-level, frameless — and `online` under our control. */
  const offlineCapture = (value: string, online: boolean): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{ type: 'TypeError', value, mechanism: { handled: false, synthetic: false, type: 'generic' } }],
      $exception_level: 'error',
      online,
    },
  });

  it('classifies every registered benign wording (the control for the carriers)', () => {
    // Runs first on purpose: without it the carrier test could pass vacuously
    // against a matcher that had been tightened into matching nothing at all.
    for (const { label, kind, value } of BENIGN_CLASSIFIER_WORDINGS) {
      const out = scrubEvent(offlineCapture(value, true));
      assert.notEqual(out, null, label);
      assert.equal(out?.properties?.error_kind, kind, label);
      assert.equal(out?.properties?.$exception_level, 'warning', label);
      assert.equal(out?.properties?.$exception_fingerprint, `ifc-lite:${kind}`, label);
    }
  });

  it('KEEPS a failure that merely quotes a benign wording — offline or not (#2410)', () => {
    // Both halves of the harm, asserted separately, because they have different
    // gates: the DROP needs `online === false`, the DOWNGRADE needs nothing at
    // all. A fix to only the drop would leave the second column silently
    // relabelling actionable failures as benign.
    for (const { label, value } of BENIGN_CLASSIFIER_WORDINGS) {
      for (const carrier of CARRIERS) {
        for (const online of [false, true]) {
          const where = `${label} / ${carrier.label} / online=${online}`;
          const out = scrubEvent(offlineCapture(carrier.wrap(value), online));
          assert.notEqual(out, null, where);
          assert.equal(out?.properties?.error_kind, undefined, where);
          assert.equal(out?.properties?.$exception_fingerprint, undefined, where);
          assert.equal(out?.properties?.$exception_level, 'error', where);
        }
      }
    }
  });

  it('KEEPS an offline transport failure that carries OUR OWN frames (#2410)', () => {
    // Not hypothetical: `network_unavailable`'s doc comment rests on these
    // strings arriving with an EMPTY stack, and before this PR nothing enforced
    // it — the reported reproduction confirmed the drop fired just as readily on
    // an exception with our frames on it. A stack of ours is positive evidence
    // that the throw happened in our code, whatever `navigator.onLine` said.
    const withFrames = offlineCapture('Load failed', false);
    (withFrames.properties!.$exception_list as Array<Record<string, unknown>>)[0].stacktrace = {
      frames: [{ source: '/assets/main-DnUx64at.js', function: 'loadModel' }],
    };
    const out = scrubEvent(withFrames);
    assert.notEqual(out, null);
    // Still recognised and still downgraded — kept, not promoted.
    assert.equal(out?.properties?.error_kind, 'network_unavailable');
    assert.equal(out?.properties?.$exception_level, 'warning');
  });

  it('KEEPS an offline transport failure with no $exception_list at all (#2410)', () => {
    // An irreversible drop must require positive evidence of its premise, never
    // the mere absence of counter-evidence. `$exception_values` is posthog's
    // older shape and carries no frames either way, so it cannot prove frameless.
    const out = scrubEvent({
      event: '$exception',
      properties: {
        $exception_values: ['Load failed'],
        $exception_level: 'error',
        online: false,
      },
    } as CaptureEvent);
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, 'network_unavailable');
    assert.equal(out?.properties?.$exception_level, 'warning');
  });

  it('keeps every discriminating capture-site property (key-naming contract)', () => {
    const out = scrubEvent(safariLoadFailed({
      error_type: 'TypeError',
      load_stage: 'engine-init',
      is_retry: false,
      online: true,
    }));
    assert.equal(out?.properties?.context, 'ifc_model_load');
    assert.equal(out?.properties?.error_type, 'TypeError');
    assert.equal(out?.properties?.load_stage, 'engine-init');
    assert.equal(out?.properties?.is_retry, false);
    assert.equal(out?.properties?.online, true);
    // …whereas `error_name` would be deleted outright. This is why the property
    // is `error_type`. Do not rename it.
    const named = scrubEvent(safariLoadFailed({ error_name: 'TypeError' }));
    assert.equal(named?.properties?.error_name, undefined);
  });
});

// Issue #2354. The minimap's WebGL degradation is HANDLED and the user gets a
// working fallback (coordinates, place search, the external map links and KMZ
// export all keep working) — but posthog-js stamps every capture
// `$exception_level: 'error'`, and PostHog's default grouping hashes the stack,
// whose file name carries the deploy hash. So one benign condition arrived as
// four separate error-level issues in six days: 019fdc16 + 019fc748 (both
// "…(pre-flight probe)") and 019fccaa + 019fc35e (both "…(context lost)").
// These pin the fix: one fingerprint for the family, `warning` not `error`, and
// the report still leaves the browser with its diagnostics attached.
describe('scrubEvent — handled WebGL degradation (#2354)', () => {
  /** Exactly what `LocationMap`'s `degradeMap` hands `captureException`. */
  const minimapReport = (
    value: string,
    reason: string,
    extraProps: Record<string, unknown> = {},
  ): CaptureEvent => ({
    event: '$exception',
    properties: {
      $exception_list: [{
        type: 'Error',
        value,
        mechanism: { handled: true, type: 'generic' },
        stacktrace: { frames: [{ source: '/assets/main-DnUx64at.js' }] },
      }],
      $exception_level: 'error',
      context: 'location_map_webgl',
      map_unavailable_reason: reason,
      ...extraProps,
    },
  });

  const PROBE = 'Failed to initialize WebGL (pre-flight probe)';
  const CONTEXT_LOST = 'Failed to initialize WebGL (context lost)';

  it('collapses the whole family onto ONE fingerprint', () => {
    const probe = scrubEvent(minimapReport(PROBE, 'probe_no_context'));
    const lost = scrubEvent(minimapReport(CONTEXT_LOST, 'context_lost'));
    // MapLibre v6's wording, as its `GPUInitializationError` carries it.
    const v6 = scrubEvent(minimapReport(
      'WebGL2 is required to display this map. We are sorry, but it seems that your browser does not support WebGL2.',
      'map_construction_failed',
    ));
    assert.equal(probe?.properties?.$exception_fingerprint, 'ifc-lite:webgl_unavailable');
    assert.equal(lost?.properties?.$exception_fingerprint, 'ifc-lite:webgl_unavailable');
    assert.equal(v6?.properties?.$exception_fingerprint, 'ifc-lite:webgl_unavailable');
  });

  it('downgrades it from error to warning', () => {
    const out = scrubEvent(minimapReport(PROBE, 'probe_no_context'));
    assert.equal(out?.properties?.error_kind, 'webgl_unavailable');
    assert.equal(out?.properties?.$exception_level, 'warning');
  });

  it('still SENDS the report, with its diagnostics intact (never go dark)', () => {
    // Downgrading severity is the fix; suppressing the signal would not be. A
    // spike here is real information about a driver or a browser release.
    const out = scrubEvent(minimapReport(CONTEXT_LOST, 'context_lost', {
      webgl_status: 'OES_packed_depth_stencil support is required.',
      webgl_event_type: 'webglcontextcreationerror',
    }));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.context, 'location_map_webgl');
    assert.equal(out?.properties?.map_unavailable_reason, 'context_lost');
    assert.equal(
      out?.properties?.webgl_status,
      'OES_packed_depth_stencil support is required.',
    );
    assert.equal(out?.properties?.webgl_event_type, 'webglcontextcreationerror');
    assert.equal(
      (out?.properties?.$exception_list as { value: string }[])[0].value,
      CONTEXT_LOST,
    );
  });

  it('takes three.js\'s WebGL failure into the family too, now that it is caught (#2458)', () => {
    // Issue 019fc458, thrown by THREE.WebGLRenderer out of the /mcp hero's
    // mount effect. It USED to be real breakage — an uncaught throw in a React
    // effect that took the route down — which is why this test previously
    // asserted the opposite. #2401 put both /mcp scenes behind `useThreeScene`:
    // the throw is caught, one panel degrades to a static notice, and the
    // condition is reported once as a handled exception. Same device fact as
    // the minimap's, so: same fingerprint, same warning severity, still sent.
    const out = scrubEvent(exceptionEvent(
      'THREE.WebGLRenderer: Error creating WebGL context.',
      { $exception_level: 'error', context: 'mcp_three_webgl', three_surface: 'hero' },
    ));
    assert.notEqual(out, null, 'the degradation must still be reported');
    assert.equal(out?.properties?.error_kind, 'webgl_unavailable');
    assert.equal(out?.properties?.$exception_fingerprint, 'ifc-lite:webgl_unavailable');
    assert.equal(out?.properties?.$exception_level, 'warning');
    assert.equal(out?.properties?.three_surface, 'hero', 'which surface died must survive the scrub');
  });

  it('keeps a message that merely QUOTES three\'s wording LOUD (#2458)', () => {
    // The other half of the reversal. Membership is by three's exact authored
    // message; one of our own bugs that wraps it for context is not a device
    // fact and must keep its own identity, its own issue and `error` severity —
    // inheriting a benign fingerprint is how a real bug stops being triaged.
    const out = scrubEvent(exceptionEvent(
      'HeroScene: THREE.WebGLRenderer: Error creating WebGL context. after 3 retries',
      { $exception_level: 'error' },
    ));
    assert.notEqual(out, null);
    assert.equal(out?.properties?.error_kind, undefined);
    assert.equal(out?.properties?.$exception_fingerprint, undefined);
    assert.equal(out?.properties?.$exception_level, 'error');
  });

  it('still drops the UNCAUGHT MapLibre form, and only that one', () => {
    // The one path no try/catch of ours is on the stack for (MapLibre restoring
    // a lost context from a DOM listener) is dropped outright, as before. The
    // handled report with the same family must survive — the two rules have to
    // keep coexisting.
    assert.equal(
      scrubEvent({
        event: '$exception',
        properties: {
          $exception_list: [{
            type: 'Error',
            value: 'Failed to initialize WebGL',
            mechanism: { handled: false },
          }],
        },
      } as CaptureEvent),
      null,
    );
    assert.notEqual(scrubEvent(minimapReport(PROBE, 'probe_no_context')), null);
  });

  it('never clobbers a level deliberately chosen at the capture site', () => {
    const out = scrubEvent(minimapReport(PROBE, 'probe_no_context', {
      $exception_level: 'info',
    }));
    assert.equal(out?.properties?.$exception_level, 'info');
  });
});

// ── before_send wiring ──────────────────────────────────────────────────────
// The skew gate is unit-tested in isolation (chunk-version-skew.test.ts). What
// only a test of `beforeSend` itself can catch is the gate being DISCONNECTED
// from the pipeline: delete the call in analytics.ts and every
// isolated test still passes while the noise silently returns.
describe('beforeSend - chunk-skew gate wiring', () => {
  it('drops an exception captured while a chunk-skew reload is in flight', () => {
    __setChunkReloadPendingForTests(Date.now());
    try {
      // The collateral from #1926/#1938/#1941: an arbitrary TypeError from a
      // consumer still awaiting the chunk that just 404'd.
      const dropped = beforeSend(
        exceptionEvent("Cannot read properties of undefined (reading 'Map')"),
      );
      assert.equal(dropped, null);
    } finally {
      __setChunkReloadPendingForTests(null);
    }
  });

  it('keeps the same exception when no reload is in flight', () => {
    __setChunkReloadPendingForTests(null);
    const kept = beforeSend(
      exceptionEvent("Cannot read properties of undefined (reading 'Map')"),
    );
    assert.notEqual(kept, null);
  });

  it('still runs the scrub on events the gates let through', () => {
    // Ordering guard: a `return null` accidentally placed before scrubEvent, or
    // a gate that short-circuits the pipeline, would lose the tagging that the
    // rest of error tracking is grouped by.
    __setChunkReloadPendingForTests(null);
    const out = beforeSend(exceptionEvent('Geometry worker error: unreachable'));
    assert.equal(out?.properties?.error_kind, 'geometry_worker_crash');
  });

  it('never drops a non-exception event, even mid-reload', () => {
    __setChunkReloadPendingForTests(Date.now());
    try {
      const kept = beforeSend({ event: 'ifc_model_loaded', properties: {} });
      assert.notEqual(kept, null);
    } finally {
      __setChunkReloadPendingForTests(null);
    }
  });
});

// #2229/#2230: PostHog's own DOMExceptionCoercer (@posthog/core,
// error-tracking/coercers/dom-exception-coercer.js) does:
//
//   const hasStack = isString(err.stack);
//   return { ..., stack: hasStack ? err.stack : undefined, ... };
//
// So a captured DOMException with no `.stack` reaches PostHog with ZERO
// frames — read directly from node_modules to pin this down rather than
// assumed. And a JS-constructed `new DOMException(msg, name)` genuinely has
// no `.stack` in real engines: confirmed by probing both WebKit 26.5 (the
// exact Safari version in #2229/#2230's report) and Chromium via Playwright
// — `'stack' in err` is `false` in both, despite `err instanceof Error` being
// `true`. `ensureCapturableStack` (./analytics.ts) is the fix: it recognises
// this shape at the `captureException` boundary and synthesizes a real,
// string `.stack` before the value ever reaches posthog-js's coercer.
describe('ensureCapturableStack — #2229/#2230 stackless-DOMException fix', () => {
  // Stand-in for a real browser DOMException constructed by our own code
  // (e.g. gpu-upload-guard.ts's caught GPU failures): instanceof Error, real
  // name/message, but no `.stack` — reproducing what Playwright observed in
  // both WebKit 26.5 and Chromium for `new DOMException(...)`.
  class StacklessDOMException extends Error {
    constructor(message: string, name: string) {
      super(message);
      this.name = name;
      // Deliberately reproducing the browser shape, where `new
      // DOMException()` never gets an own `.stack` at all.
      delete (this as { stack?: string }).stack;
    }
  }

  it('RED: a stackless DOMException has no usable .stack (the bug as observed)', () => {
    const err = new StacklessDOMException('createBuffer failed', 'InvalidStateError');
    assert.equal('stack' in err, false);
    // This is exactly what PostHog's DOMExceptionCoercer checks — reproduced
    // here directly against the same predicate it uses (`isString(err.stack)`)
    // rather than trusting a paraphrase of it.
    assert.equal(typeof (err as { stack?: unknown }).stack, 'undefined');
  });

  it('GREEN: ensureCapturableStack gives it a real, string .stack', () => {
    const err = new StacklessDOMException('createBuffer failed', 'InvalidStateError');
    const fixed = ensureCapturableStack(err);
    assert.ok(fixed instanceof Error);
    assert.equal(typeof (fixed as Error).stack, 'string');
    assert.ok(((fixed as Error).stack as string).length > 0);
  });

  it('preserves name and message so error_type / grouping stay correct', () => {
    const err = new StacklessDOMException('createBuffer failed', 'InvalidStateError');
    const fixed = ensureCapturableStack(err) as Error;
    assert.equal(fixed.name, 'InvalidStateError');
    assert.equal(fixed.message, 'createBuffer failed');
  });

  it('leaves an Error that already has a real stack untouched (identity)', () => {
    const err = new TypeError('already fine');
    const result = ensureCapturableStack(err);
    assert.equal(result, err); // same object, not a copy
  });

  it('passes through non-Error values unchanged (string, number, null)', () => {
    assert.equal(ensureCapturableStack('bare string'), 'bare string');
    assert.equal(ensureCapturableStack(42), 42);
    assert.equal(ensureCapturableStack(null), null);
    assert.equal(ensureCapturableStack(undefined), undefined);
  });

  it('treats an empty-string .stack the same as a missing one', () => {
    const err = new StacklessDOMException('x', 'AbortError');
    (err as { stack?: string }).stack = '';
    const fixed = ensureCapturableStack(err) as Error;
    assert.ok(fixed.stack && fixed.stack.length > 0);
  });
});
