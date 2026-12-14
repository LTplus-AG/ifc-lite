/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isUnactionableThirdPartyException } from './analytics-noise.js';
import {
  attachWasmPanicLocation,
  downgradeBenignExceptions,
  isOfflineNetworkFailure,
  stampFingerprint,
  tagErrorKind,
} from './analytics-exception-pipeline.js';

// PostHog `before_send` pipeline: the single gate every captured event passes
// through before it leaves the browser. Kept dependency-free (no posthog-js) so
// the privacy + tagging contract is unit-testable without the browser SDK; the
// client wiring lives in analytics.ts.

// ── Privacy guard ──────────────────────────────────────────────────────────
// ifc-lite opens confidential client building models, so the rule that keeps
// file / pset / property names out of git applies to analytics too: NO event
// may carry a file name, model name, BCF title, free text, or a filesystem
// path — even accidentally from a future call site. `scrubEvent` runs on every
// captured event (including PostHog's own $pageleave / $exception) as a safety
// net on top of the deliberately lean explicit properties.

// Keys whose values tend to be PII / free text / confidential identifiers.
// Matches whole `_`-delimited words, so analytics keys like `data_source`,
// `auto_color_source`, `template_id` or `field` are deliberately left intact.
const SENSITIVE_KEY =
  /(?:^|_)(?:name|filename|model|title|label|path|url|uri|href|email|author|comment|description|message|content|query|sql|expression|psetname|propertyname)(?:$|_)/i;

// PostHog auto-properties that are URLs — keep the route, drop query + hash
// (a share link can encode a model id or token).
const URL_KEYS = new Set<string>([
  '$current_url', '$referrer', '$referring_domain', '$pathname',
  '$initial_current_url', '$initial_referrer', '$initial_referring_domain',
  '$prev_pageview_pathname',
]);

// Path / model-file-name values. `file:` needs a path after it: `file:open` is a command id.
const PATHISH =
  /[\\/][^\\/]*\.(?:ifc|ifcx|ifczip|bcf|bcfzip|glb|gltf|obj|csv|xlsx|pdf|json|step|stp|las|laz)\b|^file:(?:[\\/]|[A-Za-z]:)|^blob:|^[A-Za-z]:\\|\/Users\/|\/home\//i;

// A building-model file name appearing INSIDE a longer string (an exception
// message, typically). PATHISH above answers "is this whole value a path?";
// this one cuts the file name out of surrounding text that is worth keeping.
//
// Real leaked names contain spaces ("16201598 Østraadt Havn - Hovedfil BT1
// Fabian 2.ifc"), so the match cannot stop at whitespace — but it must not run
// away and eat the whole sentence either.
//
// The run therefore extends leftwards across any word EXCEPT the small set of
// English connectives that realistically precede a file name in a message
// ("while loading X", "failed to parse X"). Keying on a stop-list rather than
// on "looks name-ish" is deliberate: an all-lower-case name — `while loading
// acme tower.ifc` — would otherwise keep its client-name prefix, which is
// exactly what this guard exists to prevent. Over-redacting a stray adjacent
// word is the acceptable direction to err in.
//
// Kept in step with PATHISH's extension list above — `json` included because
// IFC5/ifcx models are JSON, so a bare `.json` name can be just as
// confidential as a `.ifc` one.
const MODEL_EXTENSIONS = [
  'ifczip', 'bcfzip', 'ifcx', 'gltf', 'xlsx', 'step', 'json', 'ifc', 'bcf',
  'glb', 'obj', 'csv', 'pdf', 'stp', 'las', 'laz',
];
// Longest-first so `.ifcx` cannot be matched as `.ifc` plus a stray `x`.
const EXT_ALTERNATION = MODEL_EXTENSIONS
  .slice()
  .sort((a, b) => b.length - a.length)
  .join('|');

// Words that end the leftward run. A file name never starts with one, and
// every realistic message wraps the name in one of them.
const NAME_STOPWORDS = [
  'while', 'loading', 'load', 'loads', 'file', 'files', 'model', 'models',
  'open', 'opening', 'read', 'reading', 'parse', 'parsing', 'parsed',
  'import', 'importing', 'imported', 'export', 'exporting', 'exported',
  'process', 'processing', 'processed', 'fetch', 'fetching', 'save', 'saving',
  'for', 'from', 'in', 'at', 'of', 'the', 'to', 'and', 'with', 'on', 'a', 'an',
  'is', 'was', 'be', 'by', 'as', 'it', 'this', 'that',
].join('|');

// The Unicode-aware leading boundary (`\b` skips 東京塔.ifc) stops a run starting in the MIDDLE
// of a stop-word ("loading" -> "oading"), which sails straight past the
// lookahead and defeats the whole stop-list.
//
// Bounded quantifiers throughout - a negative lookahead plus one bounded run,
// never a nested star, so a hostile message cannot force catastrophic
// backtracking.
const FILE_TOKEN = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_])(?:(?!(?:${NAME_STOPWORDS})[ \t])[^\s\\/]{1,64}[ \t]{1,3}){0,12}` +
  String.raw`[^\s\\/]{1,80}\.(?:${EXT_ALTERNATION})\b`,
  'giu',
);

export const redactFileTokens = (value: string): string =>
  value.replace(FILE_TOKEN, '[file]');

const stripQueryAndHash = (value: string): string => {
  const cut = value.search(/[?#]/);
  return cut === -1 ? value : value.slice(0, cut);
};

// SDK-owned keys whose nested shape is schema, not payload. `scrubProperties`
// must NOT walk into these with the key-name rules: a stack frame carries
// `resolved_name` / `mangled_name`, which match SENSITIVE_KEY's `name` word and
// would be deleted outright — silently destroying every stack trace. Their
// human-readable strings are handled by `scrubExceptionMessages` instead.
const SDK_STRUCTURED_KEYS = new Set<string>([
  '$exception_list', '$exception_values', '$exception_types',
]);

// Bound depth and remember objects so pathological/cyclic payloads terminate.
const MAX_SCRUB_DEPTH = 5;

const scrubProperties = (
  props: Record<string, unknown> | undefined,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): void => {
  if (!props) return;
  if (depth > MAX_SCRUB_DEPTH || seen.has(props)) return;
  seen.add(props);
  for (const k of Object.keys(props)) {
    const v = props[k];
    // URL_KEYS must be checked BEFORE SENSITIVE_KEY: keys like `$current_url` match its `url`
    // word, so they'd be deleted outright instead of having their query/hash stripped —
    // losing the route we intend to keep (see the URL_KEYS comment above).
    if (URL_KEYS.has(k)) {
      if (typeof v === 'string') props[k] = stripQueryAndHash(v);
      continue;
    }
    if (k === 'model_count' && typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) continue; // aggregate only
    if (k === 'load_path' && typeof v === 'string' && /^(?:wasm|cache|server|point-cloud|landxml|3dm)$/.test(v)) continue; // closed pipeline id, never a file path (#6961)
    if (SENSITIVE_KEY.test(k)) {
      delete props[k];
      continue;
    }
    if (SDK_STRUCTURED_KEYS.has(k)) continue;
    if (typeof v === 'string') {
      if (PATHISH.test(v)) props[k] = '[redacted]';
      continue;
    }
    // Recurse: the privacy guard is a net for call sites that don't exist yet,
    // and a nested object was previously invisible to it — a `{ meta: { file:
    // 'Tower-A.ifc' } }` payload sailed straight through. Arrays are walked as
    // index-keyed records so their string members get the same treatment.
    if (v !== null && typeof v === 'object') {
      scrubProperties(v as Record<string, unknown>, depth + 1, seen);
    }
  }
};

// Exception messages are the one place a file name has actually reached error
// tracking in the field (the stream watchdog used to embed `file.name`; fixed
// at the source, but the net has to cover it too). Redact just the file-name
// token so the rest of the message — which is what makes the issue triageable
// — survives.
const scrubExceptionMessages = (
  props: Record<string, unknown> | undefined,
): void => {
  if (!props) return;
  const list = props.$exception_list;
  if (Array.isArray(list)) {
    for (const entry of list) {
      const e = entry as { value?: unknown };
      if (e && typeof e.value === 'string') e.value = redactFileTokens(e.value);
    }
  }
  const values = props.$exception_values;
  if (Array.isArray(values)) {
    props.$exception_values = values.map((v) =>
      typeof v === 'string' ? redactFileTokens(v) : v,
    );
  }
};

// Third-party noise filtering (`isUnactionableThirdPartyException`) lives in
// ./analytics-noise.ts so this module stays under its size budget.

// Exception error-family tagging, WASM trap attribution, grouping, and
// benign-severity rules live in ./analytics-exception-pipeline.ts so this
// module stays under its size budget.

// `before_send` shape: (event | null) => (event | null). Returning null drops
// the event (noise filter above); otherwise we mutate properties in place,
// which keeps PostHog's event intact. Generic so it satisfies posthog-js's
// BeforeSendFn (CaptureResult) signature.
export const scrubEvent = <
  T extends { event?: string; properties?: Record<string, unknown> } | null,
>(
  event: T,
): T | null => {
  if (!event) return event;
  if (isUnactionableThirdPartyException(event)) return null;
  // Order matters: tag first (stampFingerprint reads `error_kind`), then redact
  // messages, then walk the properties. Message redaction runs BEFORE tagging
  // would be wrong — `classifyLoadError` matches on the stable prefix, but
  // keeping the raw text until after classification means a future matcher can
  // still rely on the original wording.
  tagErrorKind(event);
  stampFingerprint(event);
  // Before the property walk, so the attached location passes the same
  // path-redaction net as every other property.
  attachWasmPanicLocation(event);
  // After tagging (both read `error_kind`) and before the property walk, which
  // may delete keys these read.
  if (isOfflineNetworkFailure(event)) return null;
  downgradeBenignExceptions(event);
  scrubExceptionMessages(event.properties);
  scrubProperties(event.properties);
  return event;
};
