/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// ── Failure-shape recognition ───────────────────────────────────────────────

/**
 * MapLibre v6's own name for the failure.
 *
 * `GPUInitializationError` is an exported class, so `instanceof` would be the
 * stronger test, but reaching for it would mean importing maplibre-gl here and
 * this module stays free of that import on purpose (see the file header). The
 * name is a stable, authored string on the class, not a minified identifier:
 * the bundler cannot rename a string literal assigned to `.name`.
 */
const MAP_GPU_INIT_ERROR_NAME = 'GPUInitializationError';

/**
 * v6's wording. Kept as a second key in case a subclass renames itself, and
 * used verbatim by `reconstructMapInitFailure` to rebuild the error v6 drops.
 */
const MAP_WEBGL2_REQUIRED_MESSAGE = 'WebGL2 is required to display this map';

/**
 * The same wording as a matcher, anchored to the START rather than tested as a
 * substring, for the reason spelled out on `MAP_WEBGL_INIT_REPORT` below.
 *
 * It cannot be anchored at both ends: `reconstructMapInitFailure` appends a
 * sentence of our own to this exact phrase, while MapLibre's own message is the
 * phrase alone. A prefix anchor admits both and still rejects the phrase quoted
 * inside someone else's sentence — "TileCache: WebGL2 is required to display
 * this map, so …" — which a bare `includes` accepted (#2354).
 *
 * Built from the constant above so the wording has ONE home and cannot drift.
 * Safe to interpolate: the phrase is letters and spaces, no regex metacharacter.
 */
const MAP_WEBGL2_REQUIRED_REPORT = new RegExp(`^\\s*${MAP_WEBGL2_REQUIRED_MESSAGE}\\b`);

/**
 * v5's bare wording, plus the two suffixed forms `LocationMap` synthesizes.
 *
 * v5 threw `new Error(JSON.stringify({requestedAttributes, statusMessage, type,
 * message: 'Failed to initialize WebGL'}))`. v6 does not produce that shape at
 * all, so the bare arm is dead against the pinned version. It stays because the
 * cost is one test and the alternative, if maplibre-gl is ever rolled back, is
 * this module silently failing open on the exact failure it exists to catch.
 *
 * ANCHORED, not a substring test, and that is load-bearing (#2354). The drop
 * matcher in `lib/analytics-scrub.ts` anchors the same phrase for the same
 * reason (#1914): an unrelated error that merely MENTIONS it — "Failed to
 * initialize WebGL renderer for the …" — must keep its own identity. Once this
 * predicate also feeds `classifyLoadError`, a substring match would hand such
 * an error the minimap's fingerprint and its benign severity, burying a real
 * bug in an issue nobody triages. The optional group covers exactly the two
 * strings `LocationMap` builds; anything else is not ours to claim.
 */
const MAP_WEBGL_INIT_REPORT =
  /^\s*Failed to initialize WebGL(?: \((?:pre-flight probe|context lost)\))?\s*$/;

/** The DOM event the driver dispatches when it refuses a context. */
const CONTEXT_CREATION_ERROR_EVENT = 'webglcontextcreationerror';

/**
 * Emitted when a message that LOOKED like the v5 JSON payload — it starts with
 * `{` — turns out not to parse. Shared by the two places that make that guess.
 *
 * A fixed string with no interpolation, and the caught error is deliberately
 * NOT logged alongside it. Both would defeat the point: these paths see
 * arbitrary error text, and a modern V8 `SyntaxError` quotes a snippet of the
 * offending source into its own message ("Unexpected token 'x', \"{bad…\" is
 * not valid JSON"), so passing `err` would put that text in the console just as
 * surely as interpolating the payload would. This satisfies the no-silent-catch
 * rule without turning a diagnostic into a data leak; which of the two callers
 * fired is recoverable from the stack the console attaches.
 */
const NON_JSON_PAYLOAD_WARNING =
  '[ifc-lite] map WebGL matcher: message began with "{" but did not parse as JSON';

/**
 * Is this message a COMPLETE maplibre-gl v5 context-creation payload?
 *
 * Structural, not a substring test on the token. v5's throw was
 * `new Error(JSON.stringify({requestedAttributes, statusMessage, type, message}))`,
 * so the token is the value of a `type` FIELD — and that is what we require,
 * together with the anchored bare message that v5 always paired it with. A
 * `message.includes('"type":"webglcontextcreationerror"')` would also fire on
 * any text that merely quotes the token: a wrapped driver string, a serialized
 * log line, a nested error payload. Under `classifyLoadError` that misfire is
 * not cosmetic — it hands an unrelated error the minimap's fingerprint and its
 * benign severity (#2354, and the same defect this module already fixed one
 * clause above; when you anchor one arm of an OR, check every arm).
 *
 * Parsing rather than pattern-matching is this module's existing idiom for the
 * shape — `describeMapInitFailure` below already `JSON.parse`s it behind the
 * same `{` guard — so this adds no new technique, and the guard keeps the parse
 * off every non-JSON message.
 */
function isMapV5FailurePayload(message: string): boolean {
  if (!message.startsWith('{')) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    // Not JSON after all; the other arms still get their say. Reported rather
    // than swallowed (no silent `catch {}`), and see the constant for why the
    // caught error is deliberately NOT passed along.
    console.warn(NON_JSON_PAYLOAD_WARNING);
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  const { type, message: inner } = parsed as Record<string, unknown>;
  return type === CONTEXT_CREATION_ERROR_EVENT
    && typeof inner === 'string'
    && MAP_WEBGL_INIT_REPORT.test(inner);
}

/**
 * Is this message one of the two shapes MapLibre's painter setup throws when
 * the browser refuses it a context — the bare wording, or the JSON payload?
 *
 * Exported because `lib/analytics-scrub.ts` needs exactly this set, and only
 * this set, to decide whether to DROP an autocaptured exception (#1914). It
 * cannot use {@link isWebglContextCreationError}: that one also claims v6's
 * `WebGL2 is required…` wording, which #2354 deliberately keeps (classified,
 * fingerprinted, downgraded to `warning`) rather than deletes. Restating the
 * wordings over there instead would give MapLibre's strings a second home and
 * let the two drift, which is the whole reason this module exports them.
 *
 * Both arms are anchored/structural, per the invariant on
 * {@link isWebglContextCreationError}. The bare arm also admits the two
 * suffixed strings `LocationMap` synthesizes; those only ever reach analytics
 * as HANDLED captures, which the drop path excludes before it ever asks.
 */
export function isMapWebglInitFailureMessage(message: string): boolean {
  return MAP_WEBGL_INIT_REPORT.test(message) || isMapV5FailurePayload(message);
}

/**
 * Watch a container for the driver's explanation of a refused context.
 *
 * MapLibre v6 does not hand us its `GPUInitializationError`: `_setupPainter`
 * fires it as an `error` event from inside the `Map` constructor, before any
 * `map.on('error')` of ours could be attached, so the object itself is only
 * ever console.errored by `Evented.fire` and then dropped. The diagnostic it
 * carries (`statusMessage`, the difference between "this GPU lacks an
 * extension" and "the GPU process lost a race") would go with it, leaving every
 * map failure in one unactionable bucket in error tracking.
 *
 * The source of that string is a DOM event on the canvas, and the canvas is
 * built into OUR container during the same constructor, so we can be listening
 * before it exists. The capture phase is load-bearing and not a style choice:
 * `webglcontextcreationerror` does not bubble, so an ancestor only ever sees it
 * on the way DOWN to the target.
 *
 * Call `stop()` on every path. The listener is on a container React owns.
 */
export function watchContextCreationStatus(container: {
  addEventListener(type: string, listener: (ev: Event) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (ev: Event) => void, capture: boolean): void;
}): { statusMessage(): string | null; stop(): void } {
  let status: string | null = null;
  const onCreationError = (ev: Event) => {
    const { statusMessage } = ev as Event & { statusMessage?: unknown };
    if (typeof statusMessage === 'string' && statusMessage) status = statusMessage;
  };
  container.addEventListener(CONTEXT_CREATION_ERROR_EVENT, onCreationError, true);
  return {
    statusMessage: () => status,
    stop: () => container.removeEventListener(CONTEXT_CREATION_ERROR_EVENT, onCreationError, true),
  };
}

/**
 * Rebuild the error MapLibre v6 created and then threw away.
 *
 * Reconstruction rather than capture, because the original object is
 * unreachable: it is fired into an `error` event with no listeners and
 * garbage-collected. This carries the same three fields the rest of this module
 * reads (`name`, the v6 wording, `statusMessage`), so a construction that
 * failed without throwing reports exactly like one that threw.
 */
export function reconstructMapInitFailure(statusMessage: string | null): Error {
  const err = new Error(
    `${MAP_WEBGL2_REQUIRED_MESSAGE}. The map could not start: MapLibre built no painter.`,
  ) as Error & { statusMessage: string | null };
  err.name = MAP_GPU_INIT_ERROR_NAME;
  err.statusMessage = statusMessage;
  return err;
}

/**
 * Is this the MapLibre "no WebGL context" failure?
 *
 * Deliberately narrow. It matches MapLibre's own authored wording and its
 * `webglcontextcreationerror` detail token — never a minified class name, which
 * changes every build (the same discipline the Cesium matcher in
 * `analytics-scrub.ts` spells out). Over-matching here would silently swallow
 * an actionable map bug.
 *
 * EVERY message arm is anchored or structural; none is a bare `includes`. That
 * is a property of the whole boolean, not of one clause, and it has to be
 * checked as one: this predicate also assigns `error_kind`, so a single loose
 * arm is enough to relabel an unrelated error benign and bury it in the
 * minimap's issue (#2354). Adding an arm here means anchoring it too.
 */
export function isWebglContextCreationError(err: unknown): boolean {
  if (err instanceof Error && err.name === MAP_GPU_INIT_ERROR_NAME) return true;
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!message) return false;
  return MAP_WEBGL2_REQUIRED_REPORT.test(message)
    || isMapWebglInitFailureMessage(message);
}

export interface MapInitFailureDetail {
  /**
   * The driver's explanation, e.g. `OES_packed_depth_stencil support is
   * required.` Carries no model, file or user data — it describes the GPU.
   */
  status?: string;
  /** The DOM event type MapLibre captured, normally `webglcontextcreationerror`. */
  eventType?: string;
}

/**
 * Pull the diagnostic fields off MapLibre's error.
 *
 * This is the difference between an unactionable "could not start the map"
 * bucket and knowing whether a device is missing an extension or merely lost a
 * race with the GPU process. `requestedAttributes` is deliberately NOT
 * extracted — it is a constant (see `MAP_CONTEXT_ATTRIBUTES`) and would only
 * add payload.
 *
 * Two shapes, because v6 moved the diagnostics from the message to the error:
 *
 *   v6  `GPUInitializationError` carries a real `statusMessage` property (null
 *       when no `webglcontextcreationerror` event supplied one) and a fixed
 *       human message. No event type is exposed, so `eventType` is implied by
 *       a status being present at all.
 *   v5  a single `Error` whose message was the JSON blob parsed below.
 */
export function describeMapInitFailure(err: unknown): MapInitFailureDetail {
  if (err instanceof Error && err.name === MAP_GPU_INIT_ERROR_NAME) {
    const { statusMessage } = err as Error & { statusMessage?: unknown };
    const detail: MapInitFailureDetail = {};
    if (typeof statusMessage === 'string' && statusMessage) {
      detail.status = statusMessage;
      detail.eventType = 'webglcontextcreationerror';
    }
    return detail;
  }

  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!message.startsWith('{')) return {};
  try {
    const parsed: unknown = JSON.parse(message);
    if (!parsed || typeof parsed !== 'object') return {};
    const { statusMessage, type } = parsed as Record<string, unknown>;
    const detail: MapInitFailureDetail = {};
    if (typeof statusMessage === 'string' && statusMessage) detail.status = statusMessage;
    if (typeof type === 'string' && type) detail.eventType = type;
    return detail;
  } catch {
    // Started with `{` but did not parse, so there is no detail to mine. Same
    // no-silent-catch treatment as `isMapV5FailurePayload` above: this arm was
    // equally silent, and fixing one while leaving its twin would be arbitrary.
    console.warn(NON_JSON_PAYLOAD_WARNING);
    return {};
  }
}
