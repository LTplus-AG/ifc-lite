/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGL capability gate for the LocationMap minimap.
 *
 * MapLibre's `Map` constructor is not fail-soft: `_setupContainer()` mutates the
 * container we hand it (adds `maplibregl-map`, creates the canvas + control
 * containers, attaches `webglcontextlost`/`restored` listeners) and only THEN
 * does `_setupPainter()` ask for a WebGL context. When the browser refuses one,
 * `_setupPainter` throws synchronously:
 *
 *   throw new Error(JSON.stringify({ requestedAttributes, statusMessage, type,
 *                                    message: 'Failed to initialize WebGL' }))
 *
 * — or, when no `webglcontextcreationerror` event carried a detail object, the
 * bare `new Error('Failed to initialize WebGL')`. Both shapes reached error
 * tracking as UNCAUGHT exceptions, because the construction site sits inside a
 * `.then()` callback whose derived promise nobody handled.
 *
 * The refusal is a property of the DEVICE, not of the model or of any one
 * component instance; the probe-once / latch-for-the-session mechanics that
 * follow from that live in `lib/webgl-capability.ts` and are shared with the
 * three.js surfaces (#2401). This module owns only what is MapLibre-specific:
 * the attributes MapLibre requests, its failure reasons, and the two error
 * shapes it produces. The `Map` constructor's own extension demand (depth +
 * stencil, which WebGL1 on an ANGLE/D3D11 path cannot back without
 * `OES_packed_depth_stencil`) is why the attribute set below has to be exact.
 *
 * Module state is deliberate — remounting (the Georeferencing section is a
 * Radix Collapsible, so collapsing and re-expanding unmounts and remounts the
 * panel) must not re-open the floodgates. Same principle, and the same test
 * seam, as `gpu-upload-guard.ts`.
 *
 * Kept free of `posthog-js` and of `maplibre-gl` on purpose, so the contract is
 * unit-testable under the Node test runner without a browser or a 1 MB map
 * bundle (same discipline as `analytics-scrub.ts`). Reporting is the caller's
 * job; this module only rations it, via `takeMapWebglReportSlot` for device
 * failures and `takeMapLoadFailureReportSlot` for the non-device one.
 */

import {
  createWebglCapabilityGate,
  type ProbeCanvas,
  type WebglVerdict,
} from '../webgl-capability.js';

/**
 * The context attributes MapLibre actually requests.
 *
 * `_setupPainter` merges the constructor's `canvasContextAttributes` defaults
 * with the four values it force-overrides (`alpha`, `depth`, `stencil`,
 * `premultipliedAlpha`). Probing with anything less faithful would be worse
 * than not probing at all: `depth` + `stencil` are precisely what the reported
 * `OES_packed_depth_stencil` failure trips over, so a lazier probe would return
 * "supported" on the very device this exists for.
 *
 * Keep in step with maplibre-gl's `defaultOptions.canvasContextAttributes` on
 * upgrade — a drift here only costs probe fidelity, never correctness, because
 * the caller still wraps the real construction in `try/catch`.
 */
const MAP_CONTEXT_ATTRIBUTES: Readonly<Record<string, unknown>> = Object.freeze({
  antialias: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  failIfMajorPerformanceCaveat: false,
  desynchronized: false,
  alpha: true,
  depth: true,
  stencil: true,
  premultipliedAlpha: true,
});

/** Why the map is unavailable. Low-cardinality: safe as an analytics property. */
export type MapWebglFailureReason =
  /** The pre-flight probe could not get a context at all. */
  | 'probe_no_context'
  /** The probe passed but `new maplibregl.Map(...)` still refused the context. */
  | 'map_construction_failed'
  /** The context was lost after the map had been running. */
  | 'context_lost';

export type MapWebglVerdict = WebglVerdict<MapWebglFailureReason>;

/**
 * The session-scoped gate. `webgl2` only, because MapLibre v6 dropped WebGL1 —
 * a WebGL1 context is not something it can be constructed with.
 */
const gate = createWebglCapabilityGate<MapWebglFailureReason>({
  attributes: MAP_CONTEXT_ATTRIBUTES,
  probeFailureReason: 'probe_no_context',
  label: 'map',
});

/** Whether the non-device report slot is spent; see `takeMapLoadFailureReportSlot`. */
let mapLoadFailureReported = false;
/** Constructor failures this session that were no device verdict; see `MAP_CONSTRUCTION_ATTEMPTS`. */
let mapConstructionFailures = 0;

/** Reset the session latches. Test seam — not used in production. */
export function resetMapWebglSupportForTests(): void {
  gate.resetForTests();
  mapLoadFailureReported = false;
  mapConstructionFailures = 0;
}

/** The latched verdict, or `null` if nothing has been determined yet. */
export function getMapWebglVerdict(): MapWebglVerdict | null {
  return gate.getVerdict();
}

/**
 * Latch a negative verdict discovered the hard way — by the real construction
 * throwing, or by the context being lost later. Idempotent: the FIRST reason
 * wins, so the originating failure is the one that gets reported.
 */
export function markMapWebglUnsupported(reason: MapWebglFailureReason): void {
  gate.markUnsupported(reason);
}

/**
 * Claim the once-per-session slot for reporting this failure to error tracking.
 *
 * Returns `true` exactly once. These failures repeat on every remount, and the
 * production evidence is two events from a single user in a single session —
 * enough to show the pattern, and enough to flood the exception quota on a
 * device where the user keeps toggling the panel.
 */
export function takeMapWebglReportSlot(): boolean {
  return gate.takeReportSlot();
}

/**
 * The once-per-session report slot for the non-device `map_load_failed`, kept
 * apart from the WebGL one: a failed chunk download or a constructor bug must
 * not use up the report a later genuine device failure needs (#13645).
 */
export function takeMapLoadFailureReportSlot(): boolean {
  if (mapLoadFailureReported) return false;
  mapLoadFailureReported = true;
  return true;
}

/**
 * How many constructor failures that are no device verdict a session allows,
 * counted cumulatively whatever succeeded in between (#13699). Past it no
 * mount constructs the map again. Those failures stay retryable, but a
 * failure before MapLibre has a painter leaves its worker-pool `restart`
 * listener registered, which nothing public releases, and that listener keeps
 * the half-built map reachable. Capping the attempts caps what can be kept.
 * A built map whose own setup then fails counts too (#13713): it is released,
 * but each retry would take a fresh WebGL context for a bug that recurs.
 * Not a device verdict: the WebGL gate stays open.
 */
const MAP_CONSTRUCTION_ATTEMPTS = 3;

/** Count a constructor or post-build setup failure that did not latch the WebGL gate. */
export function recordMapConstructionFailure(): void {
  mapConstructionFailures += 1;
}

/** Whether another construction is allowed after the failures counted so far. */
export function mapConstructionAttemptsLeft(): boolean {
  return mapConstructionFailures < MAP_CONSTRUCTION_ATTEMPTS;
}

/**
 * Decide whether MapLibre can be constructed, without constructing it. See
 * `WebglCapabilityGate.probe` for why this is an optimisation and never the
 * sole gate — the caller must still wrap the real construction in `try/catch`,
 * because a probe can pass and the context still be refused a moment later
 * (the `BindToCurrentSequence failed` case).
 *
 * @param createCanvas Injected canvas factory. Tests only.
 */
export function probeMapWebglSupport(
  createCanvas?: () => ProbeCanvas | null,
): MapWebglVerdict {
  return gate.probe(createCanvas);
}

export {
  describeMapInitFailure,
  isMapWebglInitFailureMessage,
  isWebglContextCreationError,
  type MapInitFailureDetail,
} from './map-webgl-errors';
