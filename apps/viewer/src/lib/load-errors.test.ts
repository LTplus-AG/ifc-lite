/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import JSZip from 'jszip';
import { unwrapIfcZipWithResources } from '@ifc-lite/parser';
import assert from 'node:assert/strict';
import { bundleAgeHours, classifyLoadError, errorCaptureProps } from './load-errors.js';
import { RetainedHostError } from './retained/retained-protocol.js';
import { RetainedStallError } from './retained/retainedGeometrySource.js';
import { formatLoadError } from './load-error-message.js';
import { resolve } from '../i18n/registry.js';
import { scrubEvent } from './analytics-scrub.js';
import { isStaleDeploymentError } from './stale-deployment.js';

describe('classifyLoadError', () => {
  it('classifies the wasm-bindgen non-OK HTTP status as wasm_engine_load', () => {
    // The exact message captured in PostHog issue 019ed949 (Edge/Windows).
    const err = new TypeError(
      "Failed to execute 'compile' on 'WebAssembly': HTTP status code is not ok",
    );
    assert.equal(classifyLoadError(err), 'wasm_engine_load');
  });

  it('classifies streaming-compile/instantiate WebAssembly failures', () => {
    for (const verb of ['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']) {
      const err = new TypeError(`Failed to execute '${verb}' on 'WebAssembly': bad`);
      assert.equal(classifyLoadError(err), 'wasm_engine_load', verb);
    }
  });

  it('classifies a blocked/failed engine-binary fetch', () => {
    assert.equal(classifyLoadError(new Error('Failed to fetch ifc-lite_bg.wasm')), 'wasm_engine_load');
    assert.equal(classifyLoadError(new Error('NetworkError when attempting to fetch wasm')), 'wasm_engine_load');
  });

  it('classifies the wrong-MIME engine binary as wasm_engine_load (issue #1363)', () => {
    // A deploy rotated the hashed wasm under an open tab, so the 404 page
    // (served as text/plain) stands in for it and the streaming loader rejects.
    // Firefox phrasing (the exact message captured in PostHog):
    assert.equal(
      classifyLoadError(
        new TypeError(
          "WebAssembly: Response has unsupported MIME type 'text/plain; charset=utf-8' expected 'application/wasm'",
        ),
      ),
      'wasm_engine_load',
    );
    // Chromium phrasing:
    assert.equal(
      classifyLoadError(
        new TypeError("Incorrect response MIME type. Expected 'application/wasm'."),
      ),
      'wasm_engine_load',
    );
    // Wrapped by the geometry worker pool, it must still classify the same.
    assert.equal(
      classifyLoadError(
        new Error(
          "Geometry worker error: WebAssembly: Response has unsupported MIME type 'text/plain; charset=utf-8' expected 'application/wasm'",
        ),
      ),
      'wasm_engine_load',
    );
  });

  it('classifies out-of-memory failures', () => {
    assert.equal(classifyLoadError(new Error('memory access out of bounds')), 'out_of_memory');
    assert.equal(classifyLoadError(new Error('Cannot enlarge memory arrays')), 'out_of_memory');
  });

  it('classifies the main-thread RangeError OOM (issue #1215)', () => {
    // The exact message captured in PostHog issue 019edcc2 (Chrome/Windows).
    assert.equal(classifyLoadError(new RangeError('Array buffer allocation failed')), 'out_of_memory');
  });

  it('classifies a hard geometry-worker crash (issue #1203)', () => {
    // worker.onerror with an empty ErrorEvent used to read "undefined"; it now
    // synthesises a message, and either form must bucket as a worker crash.
    assert.equal(classifyLoadError(new Error('Geometry worker failed: undefined')), 'geometry_worker_crash');
    assert.equal(
      classifyLoadError(new Error('Geometry worker failed: worker terminated unexpectedly')),
      'geometry_worker_crash',
    );
  });

  it('classifies a wasm trap only when the worker marker is present (issue #1196)', () => {
    // The worker pool wraps its failures, so a real geometry trap arrives with
    // the "Geometry worker error:" prefix and is attributable.
    assert.equal(classifyLoadError(new Error('Geometry worker error: unreachable')), 'geometry_worker_crash');
    // A BARE wasm trap is NOT attributed to geometry — other viewer wasm
    // (space-plate, parquet) can trap too, so it stays unknown and surfaces on
    // its own instead of being mis-bucketed/suppressed as the geometry family.
    assert.equal(classifyLoadError(new Error('unreachable')), 'unknown');
    assert.equal(classifyLoadError(new Error('RuntimeError: unreachable executed')), 'unknown');
  });

  it('attributes a streaming pre-pass worker trap to the geometry worker family (#8246)', () => {
    // PostHog 01a18270: a 1.6 GB model trapped in the pre-pass and was filed
    // as `unknown` because the pre-pass rethrew the bare trap text.
    assert.equal(classifyLoadError(new Error('Pre-pass worker error: unreachable')), 'geometry_worker_crash');
    assert.equal(
      classifyLoadError(new Error('Pre-pass worker failed: worker terminated unexpectedly')),
      'geometry_worker_crash',
    );
    // A stale-deploy script 404 still wins (#4886).
    assert.equal(
      classifyLoadError(
        new Error('Pre-pass worker failed: worker script failed to load (possibly a stale deployment)'),
      ),
      'wasm_engine_load',
    );
  });

  it('prefers out_of_memory over worker_crash when the worker died with a clear OOM', () => {
    assert.equal(
      classifyLoadError(new Error('Geometry worker error: Cannot enlarge memory arrays')),
      'out_of_memory',
    );
  });

  it('classifies the geometry stream watchdog timeout (issues #1194/#1204)', () => {
    assert.equal(
      classifyLoadError(new Error('Geometry stream stalled after 40000ms. Last rendered meshes: 0.')),
      'geometry_stream_stalled',
    );
  });

  it('does not depend on a file name in the stall message (privacy)', () => {
    // The watchdog Error must never carry the model name; classification keys
    // only on the stable prefix.
    assert.equal(
      classifyLoadError(new Error('Geometry stream stalled after 90000ms. Last rendered meshes: 3473.')),
      'geometry_stream_stalled',
    );
  });

  it('classifies a WebGPU buffer-allocation failure as gpu_alloc_failed, not out_of_memory (#4885)', () => {
    // Chromium's wording is misleading — 193 KB is not "too large" for any
    // device; what actually failed is mapping host memory, which is as often
    // device-loss fallout as real memory pressure. Its own bucket lets
    // `device_lost_at_time` tell the two apart instead of folding both into
    // out_of_memory, which used to mislabel the common (loss) case.
    assert.equal(
      classifyLoadError(new RangeError(
        "Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed, size (193836) is too large for the implementation when mappedAtCreation == true",
      )),
      'gpu_alloc_failed',
    );
  });

  it('still classifies tiny post-loss createBuffer sizes as gpu_alloc_failed (#4885)', () => {
    // The production sizes from the issue's Edge-user report: 672, 5544 and
    // 15176 bytes — nowhere near any device limit, and exactly the fallout a
    // lost device produces on every subsequent allocation.
    for (const size of [672, 5544, 15176]) {
      assert.equal(
        classifyLoadError(new RangeError(
          `Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed, size (${size}) is too large for the implementation when mappedAtCreation == true`,
        )),
        'gpu_alloc_failed',
      );
    }
  });

  it('keeps a genuinely large allocation out of gpu_alloc_failed only when it is not the mappedAtCreation wording', () => {
    // out_of_memory still owns every other memory-exhaustion signal.
    assert.equal(classifyLoadError(new RangeError('Array buffer allocation failed')), 'out_of_memory');
  });

  it('classifies an unreadable picked file, not as a memory or model failure', () => {
    assert.equal(
      classifyLoadError(new Error(
        'NotReadableError: The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.',
      )),
      'file_unreadable',
    );
    // A DOMException stringifies name-first; also match engines that only
    // phrase it in prose.
    assert.equal(
      classifyLoadError(new Error('The requested file could not be read due to permission problems')),
      'file_unreadable',
    );
  });

  it('classifies Gecko\'s NotReadableError wording, which never names itself', () => {
    // Field reports (Firefox) carry only this sentence once the name is lost on
    // the analytics path; it used to classify `unknown` and show the raw text.
    assert.equal(classifyLoadError(new Error('The I/O read operation failed.')), 'file_unreadable');
    assert.equal(classifyLoadError('NotReadableError: The I/O read operation failed.'), 'file_unreadable');
    // Anchored: a longer message that merely contains it keeps its own identity.
    assert.equal(
      classifyLoadError(new Error('Upload aborted: The I/O read operation failed while streaming chunk 4')),
      'unknown',
    );
  });

  it('tells a cloud-placeholder user how to make the file readable, not just to retry', () => {
    // NotReadableError on Windows/macOS is most often an online-only OneDrive /
    // Dropbox / iCloud placeholder: re-picking the same placeholder fails the
    // same way, so the message has to name the fix.
    for (const err of [
      new Error('NotReadableError: The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.'),
      new Error('NotFoundError: A requested file or directory could not be found at the time an operation was processed.'),
      new Error('The I/O read operation failed.'),
    ]) {
      const msg = formatLoadError(err, 'tower.ifc');
      assert.match(msg, /available offline/i);
      assert.match(msg, /local folder/i);
      assert.match(msg, /open it again/i);
    }
  });

  it('classifies the file-moved NotFoundError as file_unreadable, not as unknown (#3731)', () => {
    // The SIBLING of NotReadableError, and the one the field reports actually
    // carry. Chromium throws NotReadableError when the file is still there but
    // unreadable (permissions), and NotFoundError when the bytes are gone --
    // the file was moved, renamed, deleted, or rewritten in place by the
    // authoring tool between `getFile()` and the read. Four PostHog issues
    // (#2546, #2860, #3324, #3731) carried this wording and every one of them
    // classified as `unknown`, so the user was shown the raw DOM sentence and
    // each occurrence spawned its own GitHub issue.
    assert.equal(
      classifyLoadError(new Error(
        'A requested file or directory could not be found at the time an operation was processed.',
      )),
      'file_unreadable',
    );
    // Stringified name-first, the shape `String(err)` produces.
    assert.equal(
      classifyLoadError(new Error(
        'NotFoundError: A requested file or directory could not be found at the time an operation was processed.',
      )),
      'file_unreadable',
    );
    // WebKit's wording for the same DOMException (#2860) needs the load
    // context to be safe - see the Safari test below.
    assert.equal(
      classifyLoadError(new Error('The object can not be found here.'), 'ifc_model_load'),
      'file_unreadable',
    );
  });

  it('only trusts the WebKit NotFoundError wording inside a load context', () => {
    // "The object can not be found here." is WebKit's GENERIC description for
    // the NotFoundError name, and WebKit - unlike Blink - gives removeChild and
    // insertBefore no message of their own, so a Safari reconciler crash
    // (#1229/#1230/#1232) carries this EXACT string. Message-only, the two are
    // indistinguishable, and claiming it unconditionally shows a user whose
    // React tree just died a note about re-picking their file.
    const webkit = new Error('The object can not be found here.');

    assert.equal(
      classifyLoadError(webkit),
      'unknown',
      'no context: the honest answer, because on this engine the string does not say which failure it was',
    );
    assert.equal(
      classifyLoadError(webkit, 'export_glb'),
      'unknown',
      'a context that is not a load is as disqualifying as none',
    );
    assert.equal(classifyLoadError(webkit, 'ifc_model_load'), 'file_unreadable');
    assert.equal(classifyLoadError(webkit, 'geometry_processing'), 'file_unreadable');

    // The Chromium wording needs no context: Blink words its DOM failures
    // "Failed to execute '...' on '...'", so they never reach this text.
    assert.equal(
      classifyLoadError(new Error(
        'A requested file or directory could not be found at the time an operation was processed.',
      )),
      'file_unreadable',
    );
  });

  it('leaves the DOM-mutation NotFoundError alone - it is not a file failure', () => {
    // `harden-dom-mutations.ts` exists because a translation extension makes
    // React's reconciler call removeChild/insertBefore against a parent that no
    // longer holds the node. Those are NotFoundErrors too, and telling that
    // user their file was moved would be a lie. The two families are separated
    // by wording, which is why the matcher above is anchored on the whole
    // message instead of searching for "could not be found".
    assert.equal(
      classifyLoadError(new Error(
        "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
      )),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error(
        "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
      )),
      'unknown',
    );
  });

  it('classifies a DOMException by its stable .name, whatever the message says', () => {
    // `.message` is engine-specific prose that need not repeat the name — only
    // `.name` is stable, and `messageOf` alone would never see it.
    const domException = Object.assign(new Error('The operation failed'), {
      name: 'NotReadableError',
    });
    assert.equal(classifyLoadError(domException), 'file_unreadable');
  });

  it('does not mistake unrelated read failures for an unreadable file', () => {
    assert.equal(classifyLoadError(new Error('could not be read')), 'unknown');
    assert.equal(
      classifyLoadError(new Error('Geometry worker error: Array buffer allocation failed')),
      'out_of_memory',
    );
  });

  it('classifies cancellation', () => {
    assert.equal(classifyLoadError(new Error('The operation was aborted')), 'cancelled');
    assert.equal(classifyLoadError('cancelled'), 'cancelled');
  });

  // #2410. `cancelled` is in `BENIGN_ERROR_KINDS`, so matching it downgrades the
  // event to `warning` and fingerprints it into the cancellation issue — an
  // actionable failure taken off the error-level list. The old
  // `/\bcancel(?:led|ed)?\b/` fired on the word anywhere in the message (and,
  // with both suffixes optional, on a bare "cancel"), so any failure that
  // merely mentioned one was relabelled benign.
  it('never buckets a failure that merely MENTIONS a cancellation as cancelled', () => {
    for (const message of [
      'Upload failed: driver shim logged cancelled while retrying',
      // Bare "cancel" is not a cancellation: the old matcher's `(?:led|ed)?`
      // made both suffixes optional, so the verb alone was enough.
      'Cannot cancel: the export already finished writing 0 bytes',
      'Failed to save: the server said the subscription was cancelled',
      // The subject must be the message's OWN opening words, not something
      // reached across a `:`. Widening the leading-word class to allow the
      // colon through is invisible to every carrier above — they all put more
      // than two words in front of the token — and this is what kills it.
      'Retry failed: cancelled requests must not be replayed',
      // The bare token has no subject to name, so it gets no trailing latitude:
      // a sentence bolted onto it is not a cancellation report.
      'cancelled and our upload pipeline then wrote 0 bytes',
      'The operation was aborted and our upload pipeline then wrote 0 bytes',
      // `AbortError` is matched as the STRINGIFIED NAME, which only means
      // anything at the start of the value. Mentioned mid-sentence it is prose
      // about an abort, not an abort.
      'Upload failed: the shim swallowed an AbortError and wrote 0 bytes',
    ]) {
      assert.equal(classifyLoadError(new Error(message)), 'unknown', message);
    }
  });

  // …while the forms our own code actually throws keep their kind. These are
  // verbatim from `syncSourceModel.ts` and `packages/mcp/src/tools/clash.ts`,
  // which is what stops the anchor being tightened into matching nothing real.
  it('still classifies the cancellation wordings we author', () => {
    for (const message of [
      'Sync cancelled: tower.ifc was removed while its update was downloading.',
      'Sync cancelled: tower.ifc was removed while its update was loading.',
      'Clash run cancelled before meshing.',
      // A cross-realm throwable reaches the analytics path as `String(err)`.
      'AbortError: The user aborted a request.',
    ]) {
      assert.equal(classifyLoadError(message), 'cancelled', message);
    }
  });

  it('falls back to unknown for unrelated errors', () => {
    assert.equal(classifyLoadError(new Error('Unexpected token in IFC header')), 'unknown');
  });

  it('handles non-Error inputs', () => {
    assert.equal(classifyLoadError(undefined), 'unknown');
    assert.equal(classifyLoadError({ nope: true }), 'unknown');
  });

  // Issue #1903: a fetch that fails at the transport layer rejects with the
  // browser's bare house phrasing and an EMPTY stack, so `unknown` was the one
  // bucket it could never leave — no fingerprint, no severity, no triage.
  it('classifies a bare transport failure as network_unavailable', () => {
    assert.equal(classifyLoadError(new TypeError('Load failed')), 'network_unavailable'); // WebKit
    assert.equal(classifyLoadError(new TypeError('Failed to fetch')), 'network_unavailable'); // Chromium
    assert.equal(
      classifyLoadError(new TypeError('NetworkError when attempting to fetch resource.')),
      'network_unavailable',
    ); // Gecko
    assert.equal(
      classifyLoadError(new Error('The network connection was lost.')),
      'network_unavailable',
    );
    assert.equal(
      classifyLoadError(new Error('The Internet connection appears to be offline.')),
      'network_unavailable',
    );
  });

  // #2410: the transport wordings come FROM `fetch()`, so they ARE the whole
  // message. Anything that wraps one is by construction ours. This matters more
  // than for the other kinds because `network_unavailable` is the most dangerous
  // label in the file — analytics-scrub.ts downgrades it to `warning` AND
  // deletes the event outright when the browser also reported the user offline.
  it('never buckets a WRAPPED transport phrase as network_unavailable', () => {
    for (const message of [
      'Upload failed: driver shim logged Failed to fetch while retrying',
      'Import aborted: the worker reported Load failed for chunk 3 of 9',
      'Retry loop saw NetworkError when attempting to fetch resource and gave up',
      'Sync stopped: the mirror said The network connection was lost midway',
      'Failed to fetch and our upload pipeline then wrote 0 bytes',
      'Load failed, and our upload pipeline then wrote 0 bytes',
      // The stringified-name prefix is BOUNDED for a reason: unbound, it is an
      // arbitrary leading sentence that happens to end in "…Error:", and every
      // carrier above still passes while this walks through.
      'Upload failed: the driver shim threw a TransportError: Load failed',
    ]) {
      assert.equal(classifyLoadError(new Error(message)), 'unknown', message);
    }
  });

  // A cross-realm throwable reaches the analytics path as `String(err)`, so the
  // stringified-name prefix is structural and must not cost the classification.
  it('classifies a stringified transport failure with its error-name prefix', () => {
    assert.equal(classifyLoadError('TypeError: Load failed'), 'network_unavailable');
    assert.equal(classifyLoadError('TypeError: Failed to fetch'), 'network_unavailable');
    // The BARE `Error:` form, which is the commonest of all and which a
    // `{1,32}` bound silently excluded (Codex review on #2431). Built through
    // `String(new Error(...))` rather than written out, so the test cannot
    // drift from what the runtime actually produces.
    assert.equal(classifyLoadError(String(new Error('Load failed'))), 'network_unavailable');
    assert.equal(classifyLoadError(String(new Error('cancelled'))), 'cancelled');
    assert.equal(
      classifyLoadError(String(new Error('Sync cancelled: tower.ifc was removed.'))),
      'cancelled',
    );
    assert.equal(classifyLoadError(String(new Error('The operation was aborted'))), 'cancelled');
  });

  // A failure that named itself must keep its own, more actionable kind — the
  // network bucket is checked last precisely so it cannot swallow them.
  // A rotated JS chunk after a redeploy is OUR breakage, not the user's
  // connection. Its Chromium wording contains "Failed to fetch", so an
  // unanchored `network_unavailable` claims it — which both fingerprints it
  // together with genuine offline blips AND hands it to the benign-severity
  // downgrade in analytics-scrub.ts, silencing a real deploy failure that
  // survived bootstrap.tsx's one-shot chunk-reload budget. #2410 removed the explicit
  // exclusion that used to say so, because the whole-message anchor subsumes it
  // (the message names the module, so it is not the whole wording) — leaving
  // this test as the live gate on that anchor rather than an unreachable branch.
  it('never buckets a failed module import as network_unavailable', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://example.test/assets/Viewport-Bq3x.js',
      'error loading dynamically imported module: https://example.test/assets/Viewport-Bq3x.js',
      'Importing a module script failed.', // WebKit
    ]) {
      assert.notEqual(classifyLoadError(new TypeError(message)), 'network_unavailable');
      assert.notEqual(classifyLoadError(new TypeError(message)), 'cancelled');
    }
    // …but the ENGINE BINARY's own dynamic-import failure still self-identifies,
    // because isWasmEngineLoadError claims `.wasm` messages before this bucket.
    assert.equal(
      classifyLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: https://example.test/assets/ifc-lite_bg-Bq3x.wasm',
        ),
      ),
      'wasm_engine_load',
    );
  });

  it('does not let network_unavailable outrank a self-identifying failure', () => {
    assert.equal(
      classifyLoadError(
        new Error('Failed to load the WASM engine binary (ifc-lite_bg.wasm) in ifc-lite-bridge: Load failed'),
      ),
      'wasm_engine_load',
    );
    // The worker pool's wrapper is itself an attribution, so it wins too — and
    // once the worker's own init attributes the binary (#1903), the wrapped
    // form carries the more specific engine-load kind.
    assert.equal(
      classifyLoadError(new Error('Geometry worker error: Failed to fetch')),
      'geometry_worker_crash',
    );
    assert.equal(
      classifyLoadError(
        new Error(
          'Geometry worker error: Failed to load the WASM engine binary (ifc-lite_bg.wasm) in geometry.worker: Failed to fetch',
        ),
      ),
      'wasm_engine_load',
    );
  });

  // #1903: only `.name` is stable on an aborted fetch: WebKit words the message
  // "Fetch is aborted", Chromium "The user aborted a request." — neither of
  // which the message matcher can be keyed on.
  it('classifies an AbortError by its stable name as cancelled', () => {
    assert.equal(
      classifyLoadError(new DOMException('Fetch is aborted', 'AbortError')),
      'cancelled',
    );
  });

  // ── webgl_unavailable (#2354) ─────────────────────────────────────────────
  // The minimap's WebGL reports arrived as four separate PostHog issues (and
  // GitHub issues) for one benign, handled condition, because the default
  // grouping hashes the stack and the stack names the hashed bundle — so each
  // deploy split the same message again. Classifying the family is what gives
  // `analytics-scrub.ts` a stable fingerprint and the right severity.
  it('classifies every shape of the minimap WebGL failure as webgl_unavailable', () => {
    // The two messages LocationMap synthesizes; both are verbatim from the
    // PostHog issues 019fdc16 / 019fc748 (probe) and 019fccaa / 019fc35e
    // (context lost) — two issues each, for one string each.
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL (pre-flight probe)')),
      'webgl_unavailable',
    );
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL (context lost)')),
      'webgl_unavailable',
    );
    // MapLibre v6's own wording, as its `GPUInitializationError` carries it.
    const v6 = new Error('WebGL2 is required to display this map. We are sorry, but it seems that your browser does not support WebGL2.');
    v6.name = 'GPUInitializationError';
    assert.equal(classifyLoadError(v6), 'webgl_unavailable');
    // v5's JSON blob, the shape PostHog issue 019fae1d recorded uncaught.
    assert.equal(
      classifyLoadError(new Error(JSON.stringify({
        requestedAttributes: { depth: true, stencil: true },
        statusMessage: 'OES_packed_depth_stencil support is required.',
        type: 'webglcontextcreationerror',
        message: 'Failed to initialize WebGL',
      }))),
      'webgl_unavailable',
    );
  });

  it('classifies three.js\'s WebGL refusal into the same family (#2458)', () => {
    // The reversal of the #2354 decision, and it turns on a fact that changed
    // rather than a change of mind. Then: PostHog issue 019fc458 was
    // `THREE.WebGLRenderer: Error creating WebGL context.` escaping the MCP
    // hero's mount effect and taking the /mcp route down through
    // ChunkErrorBoundary (recorded under `lazy_subtree_boundary`), and folding a
    // page-killing crash into the benign minimap family would have hidden it.
    // Now: #2401 put both /mcp scenes behind `useThreeScene`, and they are the
    // only WebGLRenderer construction sites in this app, so these strings can
    // only arrive as a handled degradation of one panel — the same device
    // condition the minimap reports, and it belongs in the same bucket instead
    // of minting one issue per wording.
    assert.equal(
      classifyLoadError(new Error('THREE.WebGLRenderer: Error creating WebGL context.')),
      'webgl_unavailable',
    );
    assert.equal(
      classifyLoadError(new Error('THREE.WebGLRenderer: Error creating WebGL context with your selected attributes.')),
      'webgl_unavailable',
    );
    // The synthesised pre-flight message — the arm that fires first, and
    // therefore the one most sessions actually report.
    assert.equal(
      classifyLoadError(new Error('THREE.WebGLRenderer: Error creating WebGL context. (pre-flight probe)')),
      'webgl_unavailable',
    );
  });

  it('does NOT claim a message that merely QUOTES three\'s wording (#2458)', () => {
    // Same anchoring discipline as the MapLibre arms below: one of our own
    // failures that wraps three's message for context is a bug of ours, and
    // must keep its own identity rather than inherit a device-capability
    // fingerprint nobody triages. Both ends, because anchoring one fixes one.
    assert.equal(
      classifyLoadError(new Error('THREE.WebGLRenderer: Error creating WebGL context. while building the hero')),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error('HeroScene failed: THREE.WebGLRenderer: Error creating WebGL context.')),
      'unknown',
    );
    // Not three's failure at all: a lost context is a different condition with
    // a different remedy, and three words it differently on purpose.
    assert.equal(
      classifyLoadError(new Error('THREE.WebGLRenderer: Context Lost.')),
      'unknown',
    );
  });

  it('does NOT claim an error that merely MENTIONS the phrase (#1914/#2354)', () => {
    // The hazard the drop matcher in analytics-scrub.ts anchors against, now
    // that the same predicate also assigns `error_kind`. A substring test here
    // would hand an unrelated bug of ours the minimap's fingerprint AND its
    // benign severity — filed into an issue nobody triages. Both the trailing
    // and the leading form, because anchoring only one end fixes only one.
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL renderer for the section overlay')),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error('SectionOverlay: Failed to initialize WebGL')),
      'unknown',
    );
  });

  it('does NOT claim text that merely EMBEDS the v5 token or the v6 wording (#2354)', () => {
    // Second round of the same defect: anchoring one arm of the OR left the
    // other two as bare `includes`. A `"type":"webglcontextcreationerror"`
    // token can appear inside a wrapped driver string, a serialized log line or
    // a nested payload, and MapLibre's v6 sentence can be quoted mid-message.
    // Membership must require the token to BE the payload's `type` field, and
    // the v6 wording to START the message.
    assert.equal(
      classifyLoadError(new Error(
        'Upload failed: driver shim logged {"type":"webglcontextcreationerror"} while retrying',
      )),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error(JSON.stringify({
        error: 'render target lost',
        context: '{"type":"webglcontextcreationerror"}',
      }))),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error(
        'TileCache: WebGL2 is required to display this map, so the raster fallback was used',
      )),
      'unknown',
    );
  });

  it('accepts only the exact spacing LocationMap emits (#2354)', () => {
    // The suffix is joined by ONE literal space at the call site, so the
    // matcher takes one literal space. `\s*` there would have admitted spacing
    // no code produces, which is latitude the matcher has no reason to grant.
    // This test also documents the coupling: change the string LocationMap
    // builds and this fails rather than silently falling back to per-deploy
    // issue churn.
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL  (context lost)')),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL(context lost)')),
      'unknown',
    );
    assert.equal(
      classifyLoadError(new Error('Failed to initialize WebGL (context lost)')),
      'webgl_unavailable',
    );
  });

  it('still requires a COMPLETE v5 payload, not just the type field (#2354)', () => {
    // The `type` field alone is not the failure: v5 always paired it with the
    // bare message. A payload carrying the token but a different message is
    // some other event of MapLibre's, not the context-creation throw.
    assert.equal(
      classifyLoadError(new Error(JSON.stringify({
        type: 'webglcontextcreationerror',
        message: 'Tile source could not be added',
      }))),
      'unknown',
    );
    // …and the genuine pairing still classifies.
    assert.equal(
      classifyLoadError(new Error(JSON.stringify({
        statusMessage: 'OES_packed_depth_stencil support is required.',
        type: 'webglcontextcreationerror',
        message: 'Failed to initialize WebGL',
      }))),
      'webgl_unavailable',
    );
  });

  it('leaves an unrelated GPU failure out of the webgl_unavailable bucket', () => {
    // Narrowness guard: the viewport renderer is WebGPU, and its failures are
    // not a minimap capability gap.
    assert.equal(classifyLoadError(new Error('Failed to initialize WebGPU adapter')), 'unknown');
    assert.equal(
      classifyLoadError(new Error('WebGL warning: drawArrays: no program bound')),
      'unknown',
    );
  });

  it('keeps the driver\'s own prose from being mis-bucketed (#2354)', () => {
    // The driver's `statusMessage` is vendor text we do not control, and it is
    // free to contain the words the memory/network matchers key on. The WebGL
    // check runs first precisely so this lands in its own family instead of
    // out_of_memory.
    assert.equal(
      classifyLoadError(new Error(JSON.stringify({
        statusMessage: 'Could not create a WebGL context, allocation failed: .',
        type: 'webglcontextcreationerror',
        message: 'Failed to initialize WebGL',
      }))),
      'webgl_unavailable',
    );
  });
});

describe('errorCaptureProps', () => {
  // #1903: the properties that make a STACKLESS exception triageable — the
  // reported event had no `stacktrace` key at all. Flat by contract:
  // posthog-js takes them as the event's own properties.
  it('reports the throwable identity even when the message says nothing', () => {
    const props = errorCaptureProps(new TypeError('Load failed'));
    assert.equal(props.error_kind, 'network_unavailable');
    assert.equal(props.error_type, 'TypeError');
  });

  it('prefers a DOMException\'s stable name over its constructor', () => {
    const props = errorCaptureProps(new DOMException('Fetch is aborted', 'AbortError'));
    assert.equal(props.error_type, 'AbortError');
    assert.equal(props.error_kind, 'cancelled');
  });

  it('survives a thrown non-Error', () => {
    const props = errorCaptureProps('something went sideways');
    assert.equal(props.error_kind, 'unknown');
    assert.equal(props.error_type, 'String');
  });

  // Key naming is load-bearing — `scrubProperties` deletes any key with a
  // `_`-delimited `name` / `url` / `path` word, so it must never be
  // `error_name`, and no URL may be attached. See analytics-scrub.ts.
  it('emits no key the privacy scrub would delete', () => {
    const props = errorCaptureProps(new TypeError('Load failed'));
    for (const key of Object.keys(props)) {
      assert.doesNotMatch(
        key,
        /(?:^|_)(?:name|filename|model|title|label|path|url|uri|href|message)(?:$|_)/i,
        `errorCaptureProps key "${key}" would be deleted by the analytics privacy scrub`,
      );
    }
  });
});

describe('formatLoadError', () => {
  it('says an engine file is missing, that the open work stays, and advises no reload (#14702)', () => {
    const msg = formatLoadError(
      new TypeError("Failed to execute 'compile' on 'WebAssembly': HTTP status code is not ok"),
      'tower.ifc',
    );
    assert.equal(msg, resolve('viewerShell.missingFile.message'));
    assert.doesNotMatch(msg, /reload/i);
    // The cryptic raw message must NOT leak to the user for known failures.
    assert.doesNotMatch(msg, /HTTP status code is not ok/);
  });

  it('gives actionable memory guidance for a worker crash without leaking the raw message', () => {
    const msg = formatLoadError(new Error('Geometry worker failed: undefined'), 'tower.ifc');
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /memory/i);
    assert.doesNotMatch(msg, /undefined/);
  });

  it('gives actionable guidance for a stream stall and re-attaches the file name for the user', () => {
    const msg = formatLoadError(
      new Error('Geometry stream stalled after 40000ms. Last rendered meshes: 0.'),
      'tower.ifc',
    );
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /stalled/i);
  });

  it('tells the user to re-pick an unreadable file instead of blaming the model', () => {
    const msg = formatLoadError(
      new Error('NotReadableError: The requested file could not be read'),
      'tower.ifc',
    );
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /open it again/i);
    // Must NOT tell them to close tabs / shrink the model — nothing is too big.
    assert.doesNotMatch(msg, /memory|too large|smaller/i);
  });

  it('tells the user to re-pick a file that moved out from under the browser (#3731)', () => {
    const msg = formatLoadError(
      new Error('A requested file or directory could not be found at the time an operation was processed.'),
      'tower.ifc',
    );
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /open it again/i);
    // The raw DOM sentence is what four field reports put in front of a user.
    assert.doesNotMatch(msg, /at the time an operation was processed/i);
  });

  it('preserves the raw message for unknown failures', () => {
    const msg = formatLoadError(new Error('Unexpected token in IFC header'), 'tower.ifc');
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /Unexpected token in IFC header/);
  });

  it('works without a file name', () => {
    const msg = formatLoadError(new Error('boom'));
    assert.match(msg, /the model/);
  });

  // #1903: the user saw `Failed to load "x.ifc": Load failed`, which explains
  // nothing and suggests nothing.
  it('gives connection guidance for a bare transport failure instead of dumping it', () => {
    const msg = formatLoadError(new TypeError('Load failed'), 'tower.ifc');
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /connection/i);
    assert.doesNotMatch(msg, /Load failed/);
  });

  it('says the same for an engine-binary failure that names its file', () => {
    const msg = formatLoadError(
      new Error('Failed to load the WASM engine binary (ifc-lite_bg.wasm) in ifc-lite-bridge: Load failed'),
      'tower.ifc',
    );
    assert.equal(msg, resolve('viewerShell.missingFile.message'));
  });
});

// ── #1898: wasm runtime traps must be a bucket of their own ────────────────
//
// The reported occurrence was recorded as `error_kind: unknown` with an
// internal sentence ("…recreate the worker process before calling init()
// again") shown to the user, because a bare wasm trap matched none of the
// buckets above.
describe('wasm runtime traps (#1898)', () => {
  it('classifies a bare WebAssembly trap as wasm_runtime_crashed', () => {
    assert.equal(
      classifyLoadError(new WebAssembly.RuntimeError('unreachable')),
      'wasm_runtime_crashed',
    );
  });

  it('classifies a cross-realm trap by its stable .name', () => {
    // Re-raised out of a worker: `instanceof` fails, `.name` survives.
    const crossRealm = new Error('unreachable');
    crossRealm.name = 'RuntimeError';
    assert.equal(classifyLoadError(crossRealm), 'wasm_runtime_crashed');
  });

  it('keeps a stringified trap unknown, so #1196 stays settled', () => {
    // The analytics path only ever sees text. Matching trap phrasing there
    // would sweep other viewer wasm (space-plate, parquet) into this family's
    // single issue fingerprint — the exact mis-bucketing #1196 forbids.
    assert.equal(classifyLoadError('RuntimeError: unreachable executed'), 'unknown');
    assert.equal(classifyLoadError(new Error('unreachable')), 'unknown');
  });

  it('classifies the engine unrecoverable marker', () => {
    assert.equal(
      classifyLoadError(
        new Error('WASM_RUNTIME_UNRECOVERABLE: … (underlying wasm trap: unreachable)'),
      ),
      'wasm_runtime_crashed',
    );
  });

  it('does not steal a worker-attributed trap from the worker bucket', () => {
    assert.equal(
      classifyLoadError(new Error('Geometry worker error: unreachable')),
      'geometry_worker_crash',
    );
  });

  it('does not steal an explicit OOM from the memory bucket', () => {
    assert.equal(
      classifyLoadError(new WebAssembly.RuntimeError('memory access out of bounds')),
      'out_of_memory',
    );
  });

  it('offers a reload for an unrecoverable engine crash, without the internal text', () => {
    const msg = formatLoadError(
      new Error(
        'WASM_RUNTIME_UNRECOVERABLE: the IFC-Lite WebAssembly geometry engine trapped during ' +
          'init, so this document has no working engine instance. Reload the page to get a ' +
          'fresh one. (underlying wasm trap: unreachable)',
      ),
      'tower.ifc',
    );
    assert.match(msg, /reload the page/i);
    // The user must never see the engine's internal prose — no diagnostic code,
    // no raw trap text, no "call init() again"/"recreate the worker process".
    assert.doesNotMatch(msg, /WASM_RUNTIME_UNRECOVERABLE|underlying wasm trap|unreachable/i);
    assert.doesNotMatch(msg, /wasm-bindgen|init\(\)|worker process/i);
  });

  it('explains a recoverable operation trap without demanding a reload first', () => {
    const msg = formatLoadError(new WebAssembly.RuntimeError('unreachable'), 'tower.ifc');
    assert.match(msg, /"tower\.ifc"/);
    assert.match(msg, /geometry engine crashed/i);
    assert.match(msg, /memory/i);
    assert.doesNotMatch(msg, /unreachable/);
  });
});

describe('bundleAgeHours (#4886)', () => {
  const built = '2026-09-14T06:36:09.000Z';

  it('reports whole hours since the build', () => {
    assert.equal(bundleAgeHours(built, Date.parse('2026-09-15T06:52:10.208Z')), 24);
    assert.equal(bundleAgeHours(built, Date.parse(built)), 0);
  });

  it('reports nothing when the build date is unknown, invalid, or in the future', () => {
    assert.equal(bundleAgeHours(undefined, Date.now()), undefined);
    assert.equal(bundleAgeHours('dev', Date.now()), undefined);
    assert.equal(bundleAgeHours(built, Date.parse('2026-09-13T00:00:00Z')), undefined);
  });
});


describe('invalid .ifcZIP contents (#8258)', () => {
  type ArchiveEvent = { event: string; properties: Record<string, unknown> };
  const refusals = [
    'This .ifcZIP archive contains no .ifc/.ifcxml entry — nothing to parse.',
    'This .ifcZIP archive contains 2 model files (tower.ifc, annex.ifc) — expected exactly one.',
    'This .ifcZIP archive contains 12 model files (a.ifc, ...) — expected exactly one.',
    'This .ifcZIP archive\'s model entry "tower.ifc" declares an uncompressed size of 8.0 GiB, over the 4.0 GiB limit — refusing to decompress.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" exceeds the 4096 MiB limit.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" declares an uncompressed size its compressed data cannot produce.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" exceeds its declared uncompressed size.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" is 10 bytes, not its declared 20 bytes.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" is shorter than its declared uncompressed size.',
    'This .ifcZIP archive\'s extracted entry "tower.ifc" is 2 GiB or larger, beyond what the ZIP reader can extract.',
    'This .ifcZIP archive has an invalid ZIP structure: the central directory starts beyond the 2 GiB the reader can address.',
    'This .ifcZIP archive has an invalid ZIP structure: ZIP64 values of 4 GiB or more are unsupported.',
    'This .ifcZIP archive has an invalid ZIP structure: the central directory contains more than 4096 entries.',
    'This .ifcZIP archive has an invalid ZIP structure: the central directory exceeds the 16 MiB limit.',
    'This .ifcZIP archive has an invalid ZIP structure: the central directory extra fields exceed the 1 MiB limit.',
    'This .ifcZIP archive has an invalid ZIP structure: a local file header lies beyond the 2 GiB the reader can address.',
    'This .ifcZIP archive has an invalid ZIP structure: the ZIP64 end-of-directory record lies beyond the 2 GiB the reader can address.',
    'This .ifcZIP archive has an invalid ZIP structure: the local file names exceed the 16 MiB limit.',
    'This .ifcZIP archive has an invalid ZIP structure: ZIP64 extensible data is unsupported.',
    'This .ifcZIP archive has an invalid ZIP structure: multi-volume ZIP files are unsupported.',
  ];

  it('classifies refusals produced by the real parser', async () => {
    const archive = async (files: Record<string, string>) => {
      const zip = new JSZip();
      for (const [name, text] of Object.entries(files)) zip.file(name, text);
      return zip.generateAsync({ type: 'arraybuffer' });
    };
    const refusalOf = async (buffer: ArrayBuffer, limit?: number) => {
      try {
        await unwrapIfcZipWithResources(buffer, limit);
      } catch (error) {
        return error;
      }
      throw new Error('expected the parser to refuse the archive');
    };
    // A stored entry cannot inflate past its compressed size, so a larger
    // declared size is refused before extraction.
    const forgeModelSize = (buffer: ArrayBuffer, size: number) => {
      const view = new DataView(buffer);
      for (let offset = 0; offset <= buffer.byteLength - 46; offset++) {
        if (view.getUint32(offset, true) === 0x02014b50) {
          view.setUint32(offset + 24, size, true);
          return buffer;
        }
      }
      throw new Error('test archive has no central record');
    };
    const crowded: Record<string, string> = { 'model.ifc': 'ISO-10303-21;' };
    for (let i = 0; i < 4096; i++) crowded[`r${i}.txt`] = '';
    const cases = [
      await refusalOf(await archive({ 'readme.txt': 'no model' })),
      await refusalOf(await archive({ 'a.ifc': 'ISO-10303-21;', 'b.ifc': 'ISO-10303-21;' })),
      await refusalOf(await archive({ 'model.ifc': 'ISO-10303-21;' }), 4),
      await refusalOf(await archive(crowded)),
      await refusalOf(forgeModelSize(await archive({ 'model.ifc': 'ISO-10303-21;' }), 1024 * 1024)),
    ];
    for (const error of cases) {
      assert.equal(classifyLoadError(error), 'invalid_archive', String(error));
    }
  });

  it('classifies every parser content/size refusal and gives actionable guidance', () => {
    for (const message of refusals) {
      assert.equal(classifyLoadError(new Error(message)), 'invalid_archive', message);
      const guidance = formatLoadError(new Error(message), 'bundle.ifczip');
      assert.match(guidance, /"bundle\.ifczip"/);
      assert.match(guidance, /exactly one \.ifc\/\.ifcxml model/);
      assert.match(guidance, /extraction size limit/);
      assert.match(guidance, /Extract and open a single model directly/);
      assert.match(guidance, /export a smaller model/);
    }
  });

  it('tells the user to fetch a damaged archive again, whatever its entry is called (#14998)', async () => {
    for (const name of ['room.ifc', 'out of memory.ifc', 'Failed to fetch dynamically imported module.ifc']) {
      const zip = new JSZip();
      zip.file(name, 'ISO-10303-21; 4.125');
      const bytes = await zip.generateAsync({ type: 'uint8array' });
      bytes[new TextDecoder('latin1').decode(bytes).indexOf('4.125')] ^= 1;
      const error = await unwrapIfcZipWithResources(bytes.slice().buffer).then(
        () => { throw new Error('expected the parser to refuse the archive'); },
        (refusal: unknown) => refusal,
      );
      assert.equal(classifyLoadError(error), 'invalid_archive', String(error));
      assert.equal(isStaleDeploymentError(error), false, String(error));
      const guidance = formatLoadError(error, 'bundle.ifczip');
      assert.match(guidance, /"bundle\.ifczip".*is damaged/);
      assert.match(guidance, /Copy or download the file again/);
      assert.doesNotMatch(guidance, /closing other tabs|exactly one/);
    }
    const refusal = 'This .ifcZIP archive\'s extracted entry "a.ifc" is damaged: its content does not match its checksum. Copy or download the file again.';
    assert.equal(classifyLoadError(`Upload failed: ${refusal}`), 'unknown');
    assert.equal(classifyLoadError(`${refusal} Internal state corrupted.`), 'unknown');
  });

  it('retains classification after analytics filename scrubbing, including the production form', () => {
    const stored = 'This [model] archive contains 2 model files ([file], ...) — expected exactly one.';
    assert.equal(classifyLoadError(stored), 'invalid_archive');
    for (const message of refusals) {
      const event = scrubEvent<ArchiveEvent>({ event: '$exception', properties: {
        $exception_list: [{ type: 'Error', value: message }],
        $exception_level: 'error',
      } });
      assert.ok(event);
      assert.equal(event.properties.error_kind, 'invalid_archive');
      assert.equal(event.properties.$exception_fingerprint, 'ifc-lite:invalid_archive');
      assert.equal(event.properties.$exception_level, 'warning');
      const list = event.properties.$exception_list as Array<{ value: string }>;
      const scrubbed = list[0].value;
      assert.doesNotMatch(scrubbed, /tower|annex/);
      // Size-refusal redaction can erase the prefix; tagging above must
      // happen before scrubbing. Cardinality messages keep their structure.
      if (message.includes(' contains ')) {
        assert.equal(classifyLoadError(scrubbed), 'invalid_archive', scrubbed);
      }
    }
  });

  it('does not let user-controlled entry names steal the archive bucket', () => {
    for (const name of ['out of memory.ifc', 'ifc-lite_bg.wasm.ifc', 'failed to read file.ifc']) {
      assert.equal(classifyLoadError(
        `This .ifcZIP archive contains 2 model files (${name}, other.ifc) — expected exactly one.`,
      ), 'invalid_archive');
      assert.equal(classifyLoadError(
        `This .ifcZIP archive's extracted entry "${name}" exceeds the 4096 MiB limit.`,
      ), 'invalid_archive');
    }
    assert.equal(classifyLoadError('out of memory while decompressing archive'), 'out_of_memory');
    assert.equal(classifyLoadError(
      'This .ifcZIP archive has an invalid ZIP structure: the end-of-directory record is missing.',
    ), 'unknown');
    assert.equal(classifyLoadError(
      'This .ifcZIP archive entry has unreadable size metadata.',
    ), 'unknown');
    assert.equal(classifyLoadError(
      'This .ifcZIP archive entry could not be extracted: array buffer allocation failed.',
    ), 'out_of_memory');
  });

  it('keeps unrelated archive bugs and quoted or extended refusals loud', () => {
    for (const message of [
      'Failed to update archive index',
      'This archive contains no .ifc/.ifcxml entry — nothing to parse.',
      ...refusals.map((message) => `Upload failed: ${message}`),
      ...refusals.map((message) => `${message} Internal state corrupted.`),
    ]) {
      assert.equal(classifyLoadError(message), 'unknown', message);
      const event = scrubEvent<ArchiveEvent>({ event: '$exception', properties: {
        $exception_list: [{ type: 'Error', value: message }],
        $exception_level: 'error',
      } });
      assert.equal(event?.properties.$exception_level, 'error');
      assert.equal(event?.properties.error_kind, undefined);
      assert.equal(event?.properties.$exception_fingerprint, undefined);
    }
  });

  it('preserves an explicitly chosen severity and fingerprint', () => {
    const event = scrubEvent<ArchiveEvent>({ event: '$exception', properties: {
      $exception_list: [{ type: 'Error', value: refusals[0] }],
      $exception_level: 'fatal',
      $exception_fingerprint: 'chosen-at-capture',
    } });
    assert.equal(event?.properties.$exception_level, 'fatal');
    assert.equal(event?.properties.$exception_fingerprint, 'chosen-at-capture');
  });
});

// Invalid-input telemetry regression: synthetic bytes only, never field payloads.
describe('invalid input content refusals', () => {
  const messages = [
    'E57: header truncated (need 48 bytes)',
    'E57: bad magic "\u0000\ufffd\nTEST" (expected "ASTM-E57")',
    'E57: bad magic "out of memory" (expected "ASTM-E57")',
    'E57: pageSize too small', 'E57: invalid pageSize 0',
    'E57: file contains no Data3D scans',
    'E57: XML root is not <e57Root> (saw <other>)',
    'E57: logical range read expects 3312 bytes at logical offset 8938265640, got 0 — file truncated?',
    'E57: invalid logical range (offset NaN, length 4)',
    'E57: XML metadata length 1073741824 exceeds 16777216 byte safety limit',
    'E57: XML metadata range exceeds declared logical file size',
    'LAS: header truncated', 'LAS: bad magic — expected "LASF"',
    'LAS: invalid point count', 'LAS: invalid X scale (NaN)', 'LAS: invalid Z offset (Infinity)',
    'LAS: header point-record length (1) smaller than format 0 baseline (20)',
    'PLY: invalid vertex count NaN',
    'PLY: vertex property "x" must not be declared more than once',
    'PCD: missing DATA line in header (scanned first 4 bytes)',
    'PCD: malformed DATA line', 'PCD: missing FIELDS',
    'PCD: SIZE/FIELDS length mismatch', 'PCD: TYPE/FIELDS length mismatch',
    'PCD: field stride overflow', 'PCD: invalid point count',
    'PCD: x/y/z fields are required', 'PCD: invalid field SIZE or COUNT (size=0, count=1)',
    'PLY: missing magic — file does not start with "ply"',
    'PLY: missing end_header line in first 4 bytes',
    'PLY: end_header line not terminated by newline',
    'PLY: missing `format` line in header', 'PLY: missing `vertex` element',
    'PLY: no vertex element', 'PLY: vertex element must define x, y, z properties',
    'PLY: invalid element count "-1" for element "vertex"',
    'PLY: property declared before any element: "property float x"',
    'PLY: invalid list property declaration: "property list"',
    'XYZ: file does not look like ASCII point data',
    'PTS: file does not look like ASCII point data',
    'CSV: file does not look like ASCII point data',
    'Invalid IFCX file: JSON parse error - SyntaxError: unexpected token',
    'Invalid IFCX file "synthetic": missing or invalid header.ifcxVersion',
    'Invalid IFCX file: a mesh has more than 1,000,000 points (limitMesh)',
    'Invalid IFCX file "synthetic": the file is not valid UTF-8 (fileEncoding)',
    'Invalid IFCX file "synthetic": an object has two members of the same name, at byte 12 (duplicateMember)',
    'Unknown file format. Expected IFC (STEP) or IFCX (JSON).',
  ];
  for (const message of messages) {
    it(`classifies and retains a warning: ${JSON.stringify(message)}`, () => {
      assert.equal(classifyLoadError(new Error(message)), 'invalid_input');
      const event = scrubEvent<{ event: string; properties: Record<string, unknown> }>({ event: '$exception', properties: {
        ...errorCaptureProps(new Error(message), 'ifc_model_load'),
        $exception_list: [{ type: 'Error', value: message }],
        $exception_level: 'error',
      } });
      assert.ok(event);
      assert.equal(event.properties.error_kind, 'invalid_input');
      assert.equal(event.properties.$exception_fingerprint, 'ifc-lite:invalid_input');
      assert.equal(event.properties.$exception_level, 'warning');
      // Also exercise auto-capture without an explicitly supplied kind.
      const automatic = scrubEvent<{ event: string; properties: Record<string, unknown> }>({
        event: '$exception', properties: {
          $exception_list: [{ type: 'Error', value: message }], $exception_level: 'error',
        },
      });
      assert.equal(automatic?.properties.error_kind, 'invalid_input');
      assert.equal(automatic?.properties.$exception_level, 'warning');
      assert.equal(automatic?.properties.$exception_fingerprint, 'ifc-lite:invalid_input');
      assert.match(formatLoadError(new Error(message)), /file is invalid/);
    });
  }
  it('says why a file with parametric data was refused', () => {
    assert.match(
      formatLoadError(new Error('Invalid IFCX file "a": a mesh has more than 1,000,000 points (limitMesh)')),
      /file is invalid.* IFCX: a mesh has more than 1,000,000 points \(limitMesh\)\.$/,
    );
    assert.doesNotMatch(formatLoadError(new Error('Invalid IFCX file: missing or invalid header.ifcxVersion')), /IFCX:/);
  });
  it('#15852 keeps quoted IFCX file and overlay names out of the displayed refusal', () => {
    const reason = 'an object has two members of the same name, at byte 16 (duplicateMember)';
    for (const label of ['file "a"b.ifcx"', 'overlay "a": b.ifcx"']) {
      const error = new Error('Invalid IFCX ' + label + ': ' + reason);
      assert.equal(classifyLoadError(error), 'invalid_input');
      assert.equal(formatLoadError(error).split(' IFCX: ')[1], reason + '.');
    }
  });
  it('uses stable STEP error codes without matching arbitrary parser prose', () => {
    for (const code of ['EMPTY_INPUT', 'INVALID_STEP', 'MISSING_DATA']) {
      assert.equal(classifyLoadError(Object.assign(new Error('synthetic'), { name: 'IfcInputError', code })), 'invalid_input');
    }
    assert.equal(classifyLoadError(Object.assign(new Error('synthetic'), { name: 'IfcInputError', code: 'TRUNCATED_STEP' })), 'unknown');
  });
  it('keeps a memory failure during IFCX parsing out of invalid input', () => {
    assert.equal(
      classifyLoadError(new Error('Invalid IFCX file: JSON parse error - RangeError: Array buffer allocation failed')),
      'out_of_memory',
    );
  });
  it('keeps runtime, transport and unsupported-feature failures loud', () => {
    for (const message of [
      'Invalid packed parser index offsets', 'Cannot read properties of undefined',
      'HTTP Range: body length 4 does not match the requested 64 bytes',
      'E57: logical range I/O short read expects 3312 bytes at logical offset 8938265640, got 0 (source size 9000000000)',
      'E57: truncated DataPacket header', 'LAS: unsupported point data format 11',
      'PLY: unsupported format "future"', 'XML: missing root element',
      'Failed: LAS: header truncated', 'LAS: header truncated Internal bug',
    ]) {
      assert.equal(classifyLoadError(new Error(message)), 'unknown', message);
      const event = scrubEvent<{ event: string; properties: Record<string, unknown> }>({
        event: '$exception', properties: {
          $exception_list: [{ type: 'Error', value: message }], $exception_level: 'error',
        },
      });
      assert.equal(event?.properties.$exception_level, 'error');
      assert.equal(event?.properties.$exception_fingerprint, undefined);
    }
  });
});

describe('#7955 retained host errors classify by their typed code', () => {
  it('out_of_memory is out_of_memory even though the engine only says "unreachable"', () => {
    const error = new RetainedHostError('out_of_memory', 'unreachable');
    assert.equal(classifyLoadError(error, 'geometry_processing'), 'out_of_memory');
    assert.equal(errorCaptureProps(error, 'geometry_processing').error_kind, 'out_of_memory');
  });
  it('a worker_crash is a worker crash, not memory, even when its trap says "memory access out of bounds"', () => {
    const error = new RetainedHostError('worker_crash', 'memory access out of bounds');
    assert.equal(classifyLoadError(error, 'geometry_processing'), 'geometry_worker_crash');
    assert.equal(errorCaptureProps(error, 'geometry_processing').error_kind, 'geometry_worker_crash');
  });
  it('a retained stall, the one retained failure that is not a host error, is a stall at startup and mid-run', () => {
    for (const stage of ['startup', 'product'] as const) {
      const error = new RetainedStallError(35_000, stage);
      assert.equal(classifyLoadError(error, 'geometry_processing'), 'geometry_stream_stalled', stage);
      assert.match(formatLoadError(error, 'tower.ifc', 'geometry_processing'), /stalled and was stopped/, stage);
    }
  });
});

describe('WebAssembly SIMD unsupported (#10784)', () => {
  // The exact message from the PostHog report (V8, a CompileError from compileStreaming).
  const V8 = 'WebAssembly.compileStreaming(): Compiling function #74 failed: Wasm SIMD unsupported @+117554';
  const compileError = (message: string) => Object.assign(new Error(message), { name: 'CompileError' });

  it('classifies the engine wordings, bare and worker-wrapped', () => {
    assert.equal(classifyLoadError(compileError(V8)), 'wasm_simd_unsupported');
    assert.equal(classifyLoadError(compileError('at offset 117554: SIMD support is not enabled')), 'wasm_simd_unsupported');
    // A worker-reported compile failure must not read as a crash that a lower tier could fix.
    assert.equal(classifyLoadError(new Error(`Geometry worker error: CompileError: ${V8}`)), 'wasm_simd_unsupported');
  });

  it('leaves a message that merely mentions SIMD in its own bucket', () => {
    assert.equal(classifyLoadError(new Error('SIMD scan finished')), 'unknown');
    // File names are user-controlled; one with "simd" in it must not claim the benign kind.
    assert.equal(classifyLoadError(new Error('Failed to load "simd-bench.ifc": format not supported')), 'unknown');
    assert.equal(classifyLoadError(new Error('Geometry worker error: simd-test.ifc unsupported entity')), 'geometry_worker_crash');
    assert.equal(classifyLoadError(new Error('Geometry worker error: "Wasm SIMD unsupported.ifc" crashed')), 'geometry_worker_crash');
    assert.equal(classifyLoadError(new Error('Geometry worker error: "SIMD support is not enabled.ifc" crashed')), 'geometry_worker_crash');
    assert.equal(classifyLoadError(new Error('Geometry worker error: "x failed: Wasm SIMD unsupported.ifc" crashed')), 'geometry_worker_crash');
  });

  it('tells the user what is missing instead of the raw compile text', () => {
    const message = formatLoadError(compileError(V8), 'model.ifc', 'geometry_processing');
    assert.match(message, /WebAssembly SIMD/);
    assert.doesNotMatch(message, /Compiling function/);
  });

  it('groups the analytics event and downgrades it to a warning', () => {
    const event = scrubEvent<{ event: string; properties: Record<string, unknown> }>({ event: '$exception', properties: {
      $exception_list: [{ type: 'CompileError', value: V8 }],
      $exception_level: 'error',
    } });
    assert.equal(event?.properties.error_kind, 'wasm_simd_unsupported');
    assert.equal(event?.properties.$exception_fingerprint, 'ifc-lite:wasm_simd_unsupported');
    assert.equal(event?.properties.$exception_level, 'warning');
  });

  it("recognises the viewer's own refusal from its text alone, as the analytics path sees it", () => {
    assert.equal(classifyLoadError('Wasm SIMD unsupported: this browser cannot compile the geometry engine'), 'wasm_simd_unsupported');
  });
});
