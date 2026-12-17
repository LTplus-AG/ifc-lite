/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isMapWebglInitFailureMessage } from './geo/map-webgl-support.js';
import { isLoopbackHostname } from './loopback.js';

// ── Noise filter ───────────────────────────────────────────────────────────
// Every matcher here decides whether to DELETE an event — irreversibly and
// silently, since nothing anywhere records that the event existed. A
// misclassification can at least be re-derived from the stored event; a drop
// cannot be re-derived from anything.
//
// INVARIANT, a property of the whole boolean and not of any one clause: every
// arm matches the exception value AS A WHOLE — anchored at BOTH ends, or
// structural (parse the payload and require the field to BE the token) — so an
// unrelated actionable error that merely QUOTES one of these strings still
// reaches us. #1914 named that hazard while anchoring one arm; three siblings
// were found loose afterwards, each by checking the neighbours of an arm
// somebody had already fixed. A one-end anchor is NOT enough and reads exactly
// like a fix: `^`-only still eats our trailing sentence, `$`-only still eats
// our leading one.
//
// There are TWO axes and an arm has to be tight on both. EXTENT: how much of
// the value the match covers, which is what anchoring buys. IDENTITY: whether
// what matched actually IS the third-party failure. An arm can be exact about
// the shape it matched and vague about whose shape that is — "contains these
// three key names" dropped anything HTTP-ish until `isCesiumRequestError`
// below required Cesium's own-property set exactly. Same defect family,
// different axis, found one review apart.
//
// Adding an arm means constraining both ends AND listing its wording in
// `DROPPED_NOISE_SAMPLES` (./analytics.test.ts), which re-runs every sample
// under four carriers — text before, text after, both sides, and a comma-led
// trailing sentence for the arms that SPLIT the value — and fails unless each
// survives with its own kind, level and fingerprint.
//
// Know what that does and does not buy you. Every wording IN the list is
// protected: loosening any registered arm turns the harness red, including
// arms nobody wrote a dedicated test for. An arm you add and DON'T register is
// invisible to it — a fresh `value.includes(…)` clause with no list entry
// passes everything. Registration is a convention this comment asks for, not a
// gate. Skipping it is how the next instance of this defect gets in.
//
// Cesium rejects failed tile / terrain / imagery / ion-asset requests with a
// `RequestErrorEvent` — a plain `{ statusCode, response, responseHeaders }`
// object, not an Error. During continuous globe rendering these fire from deep
// inside Cesium's request scheduler (a tile 403/404/429/timeout), so the geo
// call sites we own (all `try/catch`-wrapped) can't intercept them, and they
// surface as unhandled rejections that PostHog's exception autocapture records.
// They are unactionable third-party network failures, not ifc-lite bugs, so we
// drop the `$exception` event entirely. Match on Cesium's stable property-name
// shape (those three keys), NOT the minified class name (`D_`), which changes
// every build. posthog-js stringifies a non-Error throwable as
// "'<ctor>' captured as exception with keys: <comma-separated own keys>", and
// that IS the whole value — even for an unhandled rejection, whose non-Error
// reason posthog re-coerces through this same path rather than prefixing it.
//
// STRUCTURAL, over the complete value: the ctor token (quoted or bare depending
// on which coercion ran, never spaced), then a key list whose members are
// EXACTLY Cesium's three own properties. Anchoring at `^` alone was not enough and is
// the same half-measure this file exists to remove: the lookaheads scanned the
// rest of the value, so "RequestErrorEvent captured as exception with keys:
// statusCode, response, responseHeaders and our uploader then wrote 0 bytes"
// was dropped with our own trailing sentence inside it. Validating the list
// instead of searching it also leaves posthog free to reorder or respace the
// keys (it sorts and `", "`-joins them today), which a fully literal `^…$`
// would not.
//
// The ctor token is matched but NOT required to read `RequestErrorEvent`, and
// that is not an oversight: in production Cesium's class name is minified —
// the recorded occurrence behind #1175 is literally `'D_'`, which is why that
// issue keyed on the property shape in the first place. Requiring the readable
// name makes this arm dead everywhere it matters (verified: it fails #1175's
// own regression test). The identity constraint that DOES survive minification
// is the exact own-property set, which is what the length check below enforces.
const CESIUM_REQUEST_ERROR_KEYS = ['statusCode', 'response', 'responseHeaders'];

// The whole stringification, with the key list captured for validation rather
// than searched. Bounded runs only: no nested quantifier to backtrack on.
const CAPTURED_WITH_KEYS = /^\S{1,64} captured as exception with keys:[ \t]*(\S[^\n]{0,512})$/;

const isCesiumRequestError = (value: string): boolean => {
  const match = CAPTURED_WITH_KEYS.exec(value);
  if (!match) return false;
  const keys = match[1].split(',').map((key) => key.trim());
  // EXACTLY Cesium's three own properties, not merely "contains" them. Own
  // property names are unique, so length plus containment IS set equality, and
  // set equality is what carries both jobs at once:
  //
  //  identity — containment alone left this arm precise about the shape it
  //    matched and vague about whose shape it was, so any throwable carrying
  //    those three among its keys was deleted as Cesium noise. `{statusCode,
  //    response, responseHeaders}` is a generic HTTP-ish shape, not a
  //    Cesium-unique one, and ours may legitimately carry all three plus its
  //    own request id.
  //  extent — three members that each equal one of three fixed names cannot
  //    also carry a sentence of ours, so the trailing prose case falls out of
  //    the same check. (An explicit "every member is a bare identifier" guard
  //    stood here and was deleted with this change: set equality made it
  //    unable to alter any outcome, and a check that cannot fail is worse than
  //    no check — it reads as protection.)
  if (keys.length !== CESIUM_REQUEST_ERROR_KEYS.length) return false;
  return CESIUM_REQUEST_ERROR_KEYS.every((key) => keys.includes(key));
};

// Microsoft's Outlook SafeLinks / Office link-preview crawler injects a script
// into the page and rejects a promise with this bare string when its own
// bookkeeping misses. It is not our code, carries no stack, and fires only for
// visitors arriving from an Outlook link — 18 occurrences made it the single
// highest-volume "issue" in error tracking, all of it someone else's crawler.
//
// Anchored at BOTH ends over the crawler's complete sentence, so the phrase
// quoted inside a message of OURS survives. The optional leading group is
// posthog's own wrapper for a rejection whose reason was a bare string, which
// is how this one always arrives and why `^` alone will not do; the trailing
// `ParamCount` is optional so a crawler build that omits it still drops.
// Everything before it is attested verbatim in our recorded occurrences.
const OUTLOOK_SAFELINK_NOISE =
  /^(?:Non-Error promise rejection captured with value:\s*)?Object Not Found Matching Id:\s*\d+,\s*MethodName:\s*\w{1,64}(?:,\s*ParamCount:\s*\d+)?\.?\s*$/i;

// MapLibre cannot get a WebGL context: `_setupPainter()` throws either a bare
// "Failed to initialize WebGL" or that message wrapped in a JSON blob carrying
// the driver's `statusMessage` and `type: 'webglcontextcreationerror'`. The
// LocationMap now probes first, catches the construction, and reports the
// condition ONCE as a handled exception (see lib/geo/map-webgl-support.ts), so
// this is not the fix — it is the net under the one path we genuinely cannot
// catch: MapLibre restoring a lost context calls `_setupPainter()` again from
// inside a DOM event listener, where no try/catch of ours is on the stack.
//
// The condition is a property of the user's GPU (missing OES_packed_depth_
// stencil, or a GPU process that could not serve a context), unactionable in
// our code and unfixable by the user beyond reloading. Matched on MapLibre's
// stable message + the `webglcontextcreationerror` token, never on a minified
// name — the same discipline as the Cesium matcher above. Deliberately narrow:
// a WebGL failure that is ever actionable must not be silently dropped.
//
// Both shapes come from `isMapWebglInitFailureMessage`, imported rather than
// restated so MapLibre's wordings keep ONE home. #1914 anchored the bare
// message and left the payload arm a bare `"type": "webglcontextcreationerror"`
// substring test, so an uncaught `Upload failed: driver shim logged
// {"type":"webglcontextcreationerror"} while retrying` was deleted outright and
// no record kept. That arm is now structural: the message must PARSE as JSON
// whose `type` field IS the token and whose `message` is MapLibre's own
// anchored wording — the shape v5 actually threw.
//
// The set stays exactly MapLibre's two throw shapes and is NOT widened to v6's
// `WebGL2 is required to display this map`: #2354 keeps that family (classified
// `webgl_unavailable`, one fingerprint, downgraded to `warning`) precisely so
// the condition stays queryable, and dropping more of it would undo that.

// The browser's opaque cross-origin error: `window.onerror` reports literally
// "Script error." with no file, line, or stack when a script from another
// origin throws (an extension, a translated page, an ISP-injected script). It
// is information-free by construction — and PostHog's own ingestion fragments
// it into hundreds of orphaned issues. Only dropped when there are NO frames:
// if a "Script error." ever arrives with a usable stack, it is ours to fix.
const OPAQUE_CROSS_ORIGIN = /^Script error\.?$/i;

// The browser dispatches this as a bare ErrorEvent on `window` whenever a
// ResizeObserver callback resized something, so a notification round has to
// be deferred to the next frame — the spec's documented, intentionally
// non-fatal condition, not a hung page or an infinite loop. It fires from
// textbook-correct observer code (this repo's dozen ResizeObserver call
// sites in Viewport.tsx, Drawing2DCanvas.tsx, GanttTimeline.tsx,
// AnnotationLayer.tsx, etc. were audited for #2120 and none mutates the
// element it observes), which is exactly why it surfaces as a warning-shaped
// message rather than throwing a real Error: no Error object, no file/line,
// no stack — the same opaque, information-free shape as "Script error."
// above, so it gets the same `frameCount === 0` gate: if this message ever
// arrives WITH a stack, something in our code threw it deliberately, and
// that is ours to look at, not noise. Anchored to the two known browser
// wordings (Chromium's current text and the older/WebKit "loop limit
// exceeded"), never a substring test — dropping is irreversible.
const RESIZE_OBSERVER_LOOP =
  /^ResizeObserver loop (?:completed with undelivered notifications\.?|limit exceeded)$/i;

// posthog-js aborts timed-out telemetry/flags HTTP requests with
// `createNamedError('AbortError', 'PostHog request timed out' + (timeout ? ` after ${timeout}ms` : ''))`.
// `ErrorCoercer` puts `AbortError` on `entry.type` rather than `entry.value`, so
// `classifyLoadError` misses it and PostHog autocaptures its own SDK timeout as
// an app error (#12971).
//
// Scoped on both axes:
// - `isUnhandled`: only autocaptured throws, never an explicit `captureException`.
// - `AbortError` identity: bare wording requires `entry.type === 'AbortError'`;
//   coerced/stringified forms (`Error`, `DOMException`, or absent `type`) require
//   an explicit `AbortError:` prefix. Both patterns are anchored at both ends.
// - No `frameCount === 0` gate: `posthog-js` is bundled into the viewer bundle,
//   so SDK timeout errors legitimately carry bundle frames.
const POSTHOG_REQUEST_TIMEOUT_BARE =
  /^(?:AbortError:[ \t]*)?PostHog request timed out(?: after \d+ms)?$/;
const POSTHOG_REQUEST_TIMEOUT_STRINGIFIED =
  /^AbortError:[ \t]*PostHog request timed out(?: after \d+ms)?$/;

// A lazy chunk that failed to load from a loopback host (#13718, #13719,
// #13763). The PostHog key ships only in Vercel builds, so a chunk URL on
// localhost means a copy of a production bundle served or proxied locally,
// whose asset serving we do not control. A real production chunk failure names
// the production URL and still reaches us. Handled reports (ChunkErrorBoundary's)
// drop too: keyed on where the chunk lives, not on whether anyone caught it,
// both come from the same local copy.
//
// Whole value, matched as reported (not trimmed, so nothing invisible rides
// after the URL): one engine or loader sentence, then exactly one URL that must
// parse with a loopback hostname, so `localhost.example.com` stays. IDENTITY is
// the error name where the wording has one: the bare sentence needs
// `entry.type` to be that name, and the explicit `<Name>:` prefix (group 1) of
// a stringified error counts only on a generic carrier (see
// isStringifiedCarrier), even when the type is that name, the same split as
// the PostHog timeout arm above. An application type such as `ModelError`, or
// a fresh `TypeError(String(cause))`, that wraps the text keeps it. Group 2 is
// the URL. For the #13763 arms it must also name the asset the loader fetches
// (its pathname ends in that extension, so query and hash are free), and the
// parentheses before its query or hash must balance: a real route segment
// like `/(auth)/` passes, while a trailing `(note)` of ours, which leaves the
// URL ending `.js)(note`, does not. A query may hold any parenthesis
// (`?v=(`). Every URL arm, #13718's and the page URL included, needs an
// explicit `http(s)://` authority and visible characters only (HTTP_AUTHORITY).
interface LoopbackChunkArm {
  readonly wording: RegExp;
  /** The error name the bare wording requires; absent for the #13718 arm. */
  readonly name?: string;
  /** The URL pathname the loader fetches; absent for the #13718 arm. */
  readonly asset?: RegExp;
  /** No URL in the message: the page origin stands in for the chunk's. */
  readonly keyedOnPage?: true;
}

const CHUNK_URL = '(\\S{1,2048})';
// Whitespace, the `Other` categories (control, format such as a zero-width
// space, private use, unassigned) and default-ignorable code points (a
// combining grapheme joiner, variation selectors), which `new URL()` strips,
// skips or maps away: a URL or chunk id carrying one is not what the loader
// wrote. The patterns built from it are Unicode-aware (`u`).
const INVISIBLE = '\\s\\p{C}\\p{Default_Ignorable_Code_Point}';
// A webpack chunk id is a number or a chunk NAME, and names may contain
// spaces or colons (`admin:reports`). So it may not swallow a line, a URL or
// an earlier failure ahead of the one webpack wrote, its characters are
// visible (no line break or control character), joined only by plain spaces,
// and it never holds an EMBEDDED_URL or runs across a ` failed.` that ends a
// sentence, whatever follows it but a word character (a space, a line, the
// comma of a joined list): `payment failed.page` is still one name. Every
// position but the last is guarded; none of these can start at the last,
// which precedes ` failed.`.
const CHUNK_CHAR = `[^${INVISIBLE}]`;
// The start of another URL: two adjacent slashes of either kind (`//`, `/\`,
// which a browser resolves as protocol-relative) or an `http:` or `https:`
// word in any case (even a page-relative `https:host/x`).
const EMBEDDED_URL = '[/\\\\][/\\\\]|\\b[Hh][Tt][Tt][Pp][Ss]?:';
const CHUNK_GUARD = `(?!${EMBEDDED_URL}| failed\\.\\W)`;
const CHUNK_ID = `${CHUNK_GUARD}${CHUNK_CHAR}(?:(?:${CHUNK_GUARD}(?:${CHUNK_CHAR}| )){0,254}${CHUNK_CHAR})?`;
const CSS_ASSET = /\.css$/;

const LOOPBACK_CHUNK_ARMS: ReadonlyArray<LoopbackChunkArm> = [
  // Chromium / Gecko dynamic imports (two wordings in ./chunk-load-error.ts).
  { wording: /^(TypeError:[ \t]*)?(?:Failed to fetch|error loading) dynamically imported module: (\S{1,2048})$/ },
  // Vite's CSS preload, `new Error(`Unable to preload CSS for ${dep}`)`. Vite 8
  // builds `dep` with `import.meta.resolve`, so it is always an absolute URL,
  // and raises this only for a dependency whose pathname ends in `.css`.
  { wording: new RegExp(`^(Error:[ \\t]*)?Unable to preload CSS for ${CHUNK_URL}$`), name: 'Error', asset: CSS_ASSET },
  // webpack's JS `ChunkLoadError`: `Loading chunk <id> failed.`, a newline, then
  // `(<type>: <url>)`, where webpack always writes `missing`, `error` or `timeout`.
  {
    wording: new RegExp(`^(ChunkLoadError:[ \\t]*)?Loading chunk ${CHUNK_ID} failed\\.\\n\\((?:missing|error|timeout): ${CHUNK_URL}\\)$`, 'u'),
    name: 'ChunkLoadError',
    asset: /\.m?js$/,
  },
  // mini-css-extract's CSS `ChunkLoadError`: `(error: <url>)`, or `(<url>)` in
  // its older releases. It has no timeout.
  {
    wording: new RegExp(`^(ChunkLoadError:[ \\t]*)?Loading CSS chunk ${CHUNK_ID} failed\\.\\n\\((?:error: )?${CHUNK_URL}\\)$`, 'u'),
    name: 'ChunkLoadError',
    asset: CSS_ASSET,
  },
  // WebKit's dynamic-import failure carries no URL at all, so the page origin
  // stands in for the chunk's: the viewer serves its chunks same-origin, and a
  // page on loopback is the same local copy the URL arms key on. `$current_url`
  // is read raw, because this filter runs before `scrubProperties` strips it.
  // No page URL, or an unparseable one, keeps the event.
  { wording: /^(TypeError:[ \t]*)?Importing a module script failed\.$/, name: 'TypeError', keyedOnPage: true },
];

// A stringified error arrives with no type, or as a plain `Error` posthog-js
// flags synthetic (`mechanism.synthetic: true`): built from a string, or given
// a replacement for a missing stack, which ensureCapturableStack supplies
// first on the viewer's capture path. Any other plain
// `Error`, a real `new Error(String(cause))` with our stack, flagged
// `synthetic: false` or not flagged at all (a handled capture), is an
// application wrapper, kept like `ModelError`. The loaders' own errors arrive
// bare, not prefixed. Not posthog-js's `UnhandledRejection` either: it wraps a
// non-Error reason in its own sentence.
const isStringifiedCarrier = (entry: unknown, type: unknown): boolean =>
  type === undefined
  || (type === 'Error' && (entry as { mechanism?: { synthetic?: unknown } } | null)?.mechanism?.synthetic === true);

const hasBalancedParentheses = (text: string): boolean => {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
};

// An explicit `http(s)://` authority: `https:localhost/app.css` parses alone
// with a loopback host, but a browser resolves it against the page. The host is
// plain ASCII (a name or a bracketed IPv6 literal, then an optional port), as
// every loopback host is: `new URL()` folds a full-width, percent-encoded or
// invisible-marked host into `localhost`. The rest is visible characters only,
// for the page URL too. No `i` flag: with `u` it folds `ſ` and the Kelvin sign
// into `[a-z]`, and `new URL()` folds them the same way.
const HTTP_AUTHORITY = new RegExp(
  `^[Hh][Tt][Tt][Pp][Ss]?://(?:[A-Za-z0-9.-]+|\\[[0-9A-Fa-f:.]+\\])(?::[0-9]{1,5})?(?:[/?#][^${INVISIBLE}]*)?$`,
  'u',
);

// `new URL()` folds a second URL joined on (`a.css,https://prod/a.css`, an
// array's `toString()`) into the first one's pathname, or its query or hash
// after one (`a.css?v=1,https://prod/a.css`), and its dot segments can erase it
// from the pathname altogether (`a.css;https://cdn/../../x.css`). So the path
// is read RAW, as written between the authority and the query or hash: it may
// not hold the start of another URL at all, the query and hash not right after
// a comma. An ordinary `?next=https://…` parameter stays part of the one URL.
const URL_IN_PATH = new RegExp(EMBEDDED_URL, 'u');
const JOINED_URL = new RegExp(`,(?:${EMBEDDED_URL})`, 'u');
const rawPathOf = (url: string): string => url.replace(/^[^:]+:\/\/[^/?#]*/, '').split(/[?#]/, 1)[0];

const isLoopbackUrl = (raw: unknown, asset?: RegExp): boolean => {
  if (typeof raw !== 'string' || !HTTP_AUTHORITY.test(raw) || JOINED_URL.test(raw)) return false;
  const rawPath = rawPathOf(raw);
  if (URL_IN_PATH.test(rawPath) || (asset && !hasBalancedParentheses(rawPath))) return false;
  try {
    const url = new URL(raw);
    return isLoopbackHostname(url.hostname) && (!asset || asset.test(url.pathname));
  } catch { /* swallow-ok: an unparseable URL is not a loopback chunk */
    return false;
  }
};

const isLoopbackChunkFailure = (entry: unknown, value: string, pageUrl: unknown): boolean => {
  const type = (entry as { type?: unknown } | null)?.type;
  for (const { wording, name, asset, keyedOnPage } of LOOPBACK_CHUNK_ARMS) {
    const match = wording.exec(value);
    if (!match) continue;
    if (name !== undefined && !(match[1] === undefined ? type === name : isStringifiedCarrier(entry, type))) return false;
    return keyedOnPage ? isLoopbackUrl(pageUrl) : isLoopbackUrl(match[2], asset);
  }
  return false;
};

export const frameCount = (e: unknown): number => {
  const frames = (e as { stacktrace?: { frames?: unknown } } | null)
    ?.stacktrace?.frames;
  return Array.isArray(frames) ? frames.length : 0;
};

// posthog-js stamps `mechanism.handled: false` on anything it autocaptured from
// `onerror` / `onunhandledrejection`, and `true` on an explicit
// `captureException`. Only the autocaptured ones are "nobody is dealing with
// this"; a deliberate capture is a report we asked for and must never be
// dropped by a message matcher aimed at the uncaught form of the same failure.
// (The loopback chunk arm is keyed on where the code runs, not on who caught
// it, so it drops both forms on purpose.)
const isUnhandled = (e: unknown): boolean =>
  (e as { mechanism?: { handled?: unknown } } | null)?.mechanism?.handled === false;

const isPostHogRequestTimeout = (entry: unknown, value: string): boolean => {
  if (!isUnhandled(entry)) return false;
  const type = (entry as { type?: unknown } | null)?.type;
  const trimmed = value.trim();
  if (type === 'AbortError') return POSTHOG_REQUEST_TIMEOUT_BARE.test(trimmed);
  return (type === undefined || type === 'Error' || type === 'DOMException')
    && POSTHOG_REQUEST_TIMEOUT_STRINGIFIED.test(trimmed);
};

export const isUnactionableThirdPartyException = (
  event: { event?: string; properties?: Record<string, unknown> },
): boolean => {
  if (event.event !== '$exception') return false;
  const list = event.properties?.$exception_list;
  if (!Array.isArray(list)) return false;
  const pageUrl = event.properties?.$current_url;
  // Every entry must be noise: an AggregateError or `cause` chain that also
  // carries a production failure or an error of ours has to survive (#13983).
  return list.length > 0 && list.every((entry) => {
    const value = (entry as { value?: unknown })?.value;
    if (typeof value !== 'string') return false;
    if (isLoopbackChunkFailure(entry, value, pageUrl)) return true;
    if (isCesiumRequestError(value)) return true;
    if (OUTLOOK_SAFELINK_NOISE.test(value)) return true;
    // Scoped to the UNCAUGHT form only: the LocationMap's own once-per-session
    // handled report carries the same message and has to survive, otherwise
    // this rule would blind us to the very condition it exists to de-noise.
    if (isMapWebglInitFailureMessage(value) && isUnhandled(entry)) return true;
    if (isPostHogRequestTimeout(entry, value)) return true;
    if (OPAQUE_CROSS_ORIGIN.test(value.trim()) && frameCount(entry) === 0) return true;
    if (RESIZE_OBSERVER_LOOP.test(value.trim()) && frameCount(entry) === 0) return true;
    return false;
  });
};
