/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isLoopbackHostname } from './loopback.js';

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
// the PostHog timeout arm in ./analytics-noise.ts. An application type such as
// `ModelError`, or a fresh `TypeError(String(cause))`, that wraps the text
// keeps it. Group 2 is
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

export const isLoopbackChunkFailure = (entry: unknown, value: string, pageUrl: unknown): boolean => {
  const type = (entry as { type?: unknown } | null)?.type;
  for (const { wording, name, asset, keyedOnPage } of LOOPBACK_CHUNK_ARMS) {
    const match = wording.exec(value);
    if (!match) continue;
    if (name !== undefined && !(match[1] === undefined ? type === name : isStringifiedCarrier(entry, type))) return false;
    return keyedOnPage ? isLoopbackUrl(pageUrl) : isLoopbackUrl(match[2], asset);
  }
  return false;
};
