/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { classifyLoadError } from './load-errors.js';
import { frameCount } from './analytics-noise.js';

// ── Error-family tagging ─────────────────────────────────────────────────────
// The geometry pipeline surfaces a recurring family of resource-exhaustion
// failures on heavy models (WASM OOM, the worker pool's "Geometry worker …"
// crashes, the stream watchdog) plus transient engine-load failures. Many reach
// error tracking RAW — either as uncaught exceptions PostHog autocaptures or via
// explicit captureException — so each new minified message spawns its own
// one-off error group (and a public GitHub issue). Stamping a stable
// `error_kind` from the exception's message lets the *recognised* family be
// filtered, grouped, and suppressed centrally instead of triaged one by one.
// Unrecognised exceptions (`unknown`) are left untagged so an unrelated app
// failure is never mislabelled as a geometry/load error. See ./load-errors.ts.
const exceptionEntry = (
  props: Record<string, unknown> | undefined,
): { value: string; type?: unknown; synthetic: boolean } | undefined => {
  if (!props) return undefined;
  const list = props.$exception_list;
  if (Array.isArray(list)) {
    for (const e of list) {
      const entry = e as { type?: unknown; value?: unknown; mechanism?: { synthetic?: unknown } } | null;
      if (entry && typeof entry.value === 'string' && entry.value) {
        return { value: entry.value, type: entry.type, synthetic: entry.mechanism?.synthetic === true };
      }
    }
  }
  const values = props.$exception_values;
  if (Array.isArray(values) && typeof values[0] === 'string') return { value: values[0] as string, synthetic: false };
  return undefined;
};

const exceptionMessage = (
  props: Record<string, unknown> | undefined,
): string | undefined => exceptionEntry(props)?.value;

export const tagErrorKind = (
  event: { event?: string; properties?: Record<string, unknown> },
): void => {
  if (event.event !== '$exception' || !event.properties) return;
  // Don't clobber an explicit kind set at the capture site.
  if (typeof event.properties.error_kind === 'string') return;
  const entry = exceptionEntry(event.properties);
  if (entry === undefined) return;
  const kind = classifyLoadError(
    entry.value,
    event.properties.context,
    { type: entry.type, synthetic: entry.synthetic },
  );
  // Only tag recognised families — never stamp `unknown` onto an unrelated
  // exception (that would mislabel it as a triaged load error).
  if (kind === 'unknown') return;
  event.properties.error_kind = kind;
};

// ── Wasm trap attribution (#1196, #2527) ────────────────────────────────────
// A Rust panic in the wasm engine reaches JS as `RuntimeError: unreachable`
// (`panic = "abort"`), so the second bare-trap PostHog issue in a row arrived
// carrying nothing to triage — the panic hook had printed the real location to
// the console, but the console is not captured. The engine's panic hook
// (rust/wasm-bindings/src/utils.rs) now stashes the panic's SOURCE LOCATION on
// the realm's global as `__ifclite_wasm_panic = { location, at }`; here — the
// same realm, since posthog runs where the main-thread trap surfaced — it is
// attached to the trap's exception event as `wasm_panic_location`.
//
// Only the source location ever travels: the panic's payload message can embed
// model-derived text, so it stays console-only. The stash is consumed on
// attach, ignored when stale (a trap surfaces within milliseconds of its
// panic; anything older is a suppressed trap that must not mislabel a later
// one), and left in place for a non-trap exception that merely interleaved.
// Deliberately a property, never an `error_kind` or fingerprint — #1196
// settled that bare traps stay ungrouped (see load-errors.ts).
const WASM_PANIC_STASH_KEY = '__ifclite_wasm_panic';
const WASM_PANIC_STASH_TTL_MS = 60_000;

// Trap identity: the stable `.type` (the spec fixes `RuntimeError` for every
// wasm trap) or, on the string-only path, the engine's trap phrasings.
// Excludes bare "unreachable" inside network-failure phrasing ("network is
// unreachable", "host unreachable", etc.) — those are not wasm traps, and
// matching them would consume the panic stash and stamp a genuine Rust
// panic location onto an unrelated network error while leaving the real
// trap that arrives a moment later with nothing (Safari lookbehind support:
// stable since 16.4, so this is safe to rely on across all supported
// browsers). Kept in lockstep with the identical `WASM_TRAP_TEXT` in
// `packages/geometry/src/wasm-panic-forward.ts` and
// `packages/parser/src/wasm-panic-forward.ts`.
const WASM_TRAP_TEXT =
  /(?<!network is |host |destination |address )\bunreachable\b|\bRuntimeError\b|memory access out of bounds|index out of bounds|indirect call to null|integer (?:overflow|divide by zero)|call stack exhausted/i;

const isWasmTrapException = (props: Record<string, unknown>): boolean => {
  const list = props.$exception_list;
  if (
    Array.isArray(list) &&
    list.some((e) => (e as { type?: unknown } | null)?.type === 'RuntimeError')
  ) {
    return true;
  }
  const message = exceptionMessage(props);
  return message !== undefined && WASM_TRAP_TEXT.test(message);
};

export const attachWasmPanicLocation = (
  event: { event?: string; properties?: Record<string, unknown> },
): void => {
  if (event.event !== '$exception' || !event.properties) return;
  const g = globalThis as Record<string, unknown>;
  const stash = g[WASM_PANIC_STASH_KEY];
  if (stash === undefined) return;
  if (!isWasmTrapException(event.properties)) return;
  // Consume-once for ANY trap exception — stale or malformed included — so one
  // stash can never label two traps. Delete BEFORE validating shape: a
  // non-object stash must not linger on the global just because it failed
  // validation (that would contradict "malformed included" above).
  delete g[WASM_PANIC_STASH_KEY];
  if (typeof stash !== 'object' || stash === null) return;
  const { location, at } = stash as { location?: unknown; at?: unknown };
  if (typeof location !== 'string' || location === '') return;
  if (typeof at !== 'number' || !(Date.now() - at <= WASM_PANIC_STASH_TTL_MS)) return;
  // A location deliberately set at the capture site wins.
  if (typeof event.properties.wasm_panic_location === 'string') return;
  event.properties.wasm_panic_location = location;
};

// ── Issue grouping ──────────────────────────────────────────────────────────
// PostHog groups exceptions into issues by hashing the exception type + message
// (+ stack) unless the client supplies `$exception_fingerprint`, which takes
// priority over every server-side rule. Our recognised failure families embed
// volatile numbers in their message — "stalled after 40000ms. Last rendered
// meshes: 120070." — so every distinct mesh count minted its OWN issue: one
// real bug arrived as eleven separate issues (and eleven GitHub issues) in a
// single retention window, which is exactly the "same problem, one fix" case
// PostHog documents custom fingerprints for.
//
// A constant message is not enough on its own, which is what #2354 showed: the
// minimap's WebGL report is one fixed string per reason, yet it minted a fresh
// issue on each deploy, because the stack that feeds the default hash names the
// hashed bundle it came from (`main-DnUx64at.js`, then `index-B0OhdiDw.js`, …).
// Four issues, one benign condition. A fingerprint is the only thing that
// survives a release.
//
// Scoped deliberately to the families `classifyLoadError` recognises. An
// unrecognised exception keeps PostHog's default per-message grouping, so we
// never over-group unrelated failures into one meaningless bucket. The volatile
// detail is not lost — it stays in the message and in the event's properties,
// both still queryable within the issue.
export const stampFingerprint = (
  event: { event?: string; properties?: Record<string, unknown> },
): void => {
  if (event.event !== '$exception' || !event.properties) return;
  // Never override a fingerprint chosen at the capture site.
  if (typeof event.properties.$exception_fingerprint === 'string') return;
  const kind = event.properties.error_kind;
  if (typeof kind !== 'string' || kind === 'unknown') return;
  event.properties.$exception_fingerprint = `ifc-lite:${kind}`;
};

// ── Benign-vs-real severity ─────────────────────────────────────────────────
// posthog-js stamps every captured exception `$exception_level: 'error'`, which
// says "the app is broken". Two of our recognised families are not: a dropped
// connection and a cancellation are user-side and transient — issue #1903 was
// one user's cold-cache first visit whose engine download blipped, and whose
// session went on to load a model successfully 22 s later.
//
// They are DOWNGRADED, not dropped, so they stay queryable (a spike in
// `network_unavailable` is a real signal about a CDN or a region) while no
// longer competing with genuine breakage on an error-level issue list. Only a
// level of `error` is rewritten, so a capture site that deliberately chose
// `fatal` / `warning` / `info` is never clobbered. `wasm_engine_load` is
// pointedly NOT in this set: a rotated or 404ing engine binary means the deploy
// is broken for everyone and must stay loud.
//
// `webgl_unavailable` joins them for the same reason, on stronger evidence
// (#2354). It is not a failure at all in the sense `error` claims: the minimap
// probes for a WebGL context, the device refuses one, and `LocationMap` paints
// its fallback with the coordinate readout, place search, the external map
// links and KMZ export all still working. Nothing the user or a code change can
// alter — the reported occurrences are a device whose GPU is missing an
// extension or whose GPU process could not serve a second context. It stays
// captured and queryable (with `map_unavailable_reason` and `webgl_status`
// intact), just not competing with real breakage on an error-level list.
//
// three.js's `THREE.WebGLRenderer: Error creating WebGL context.` was pointedly
// NOT in this bucket while nothing caught it: it threw out of an `/mcp` mount
// effect and took the React tree down, which is breakage and had to stay
// error-level. #2401 removed that premise — both `/mcp` scenes now mount behind
// `useThreeScene`, degrade to a static panel, and report once as a HANDLED
// exception — so #2458 folds those wordings into `webgl_unavailable` (see
// `isThreeContextRefusal` in ./webgl-unavailable.ts) and they inherit this severity
// with it. If a WebGLRenderer is ever constructed outside that guard again, the
// throw would arrive here benign; the guard is the thing keeping this honest.
//
// `file_unreadable` is safe here because its ambiguous WebKit wording is
// context-gated (./file-not-found-errors.ts). `invalid_archive` only claims
// anchored parser content/size refusals (./invalid-archive-errors.ts).
const BENIGN_ERROR_KINDS = new Set<string>([
  'network_unavailable', 'cancelled', 'webgl_unavailable', 'file_unreadable', 'invalid_archive', 'invalid_input', 'wasm_simd_unsupported',
]);

export const downgradeBenignExceptions = (
  event: { event?: string; properties?: Record<string, unknown> },
): void => {
  if (event.event !== '$exception' || !event.properties) return;
  const kind = event.properties.error_kind;
  if (typeof kind !== 'string' || !BENIGN_ERROR_KINDS.has(kind)) return;
  if (event.properties.$exception_level !== 'error') return;
  event.properties.$exception_level = 'warning';
};

// The browser told us it was offline when the fetch failed, so the failure is
// definitionally user-side and there is nothing on our end to act on. Requires
// ALL THREE signals: `online === false` alone could accompany an unrelated bug,
// and `network_unavailable` alone may well be ours (a dead CDN edge reads the
// same to an online client). Capture sites set `online` from `navigator.onLine`.
//
// The third is the frameless gate, and it closes a case that was live rather
// than hypothetical (#2410). `network_unavailable`'s doc comment in
// ./load-errors.ts rests on these strings originating INSIDE `fetch()` and so
// arriving with an EMPTY stack — but nothing enforced that, and the reproduction
// confirmed the drop fired just as readily on an exception carrying our own
// frames. A stack of ours is positive evidence that the throw happened in our
// code, whatever `navigator.onLine` said at the time, and deleting that is
// irreversible. Same `frameCount === 0` shape the two noise-filter arms above
// use, for the same reason.
//
// An ABSENT or empty `$exception_list` keeps the event: an irreversible drop
// must require positive evidence of its premise, never the mere absence of
// counter-evidence. The production shape from #1903 — one entry, no
// `stacktrace` key at all — is frameless and still drops.
const isFramelessException = (list: unknown): boolean =>
  Array.isArray(list) && list.length > 0 && list.every((entry) => frameCount(entry) === 0);

export const isOfflineNetworkFailure = (
  event: { event?: string; properties?: Record<string, unknown> },
): boolean =>
  event.event === '$exception' &&
  event.properties?.error_kind === 'network_unavailable' &&
  event.properties?.online === false &&
  isFramelessException(event.properties?.$exception_list);
