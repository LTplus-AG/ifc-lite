/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

interface StackFrameLike {
  filename?: unknown;
  abs_path?: unknown;
}

interface ExceptionLike {
  value?: unknown;
  mechanism?: { handled?: unknown };
  stacktrace?: { frames?: unknown };
}

const EXTENSION_PROTOCOLS = new Set([
  'chrome-extension:',
  'moz-extension:',
  'safari-extension:',
  'safari-web-extension:',
  'webkit-masked-url:',
]);

function classifySource(source: unknown, origin: string | undefined): 'viewer' | 'foreign' | 'unknown' {
  if (typeof source !== 'string') return 'unknown';
  const url = source.trim();
  // Vite emits assets/ and assets/dpl_…/ paths.
  if (/^(?:\.?\/)?assets\//.test(url)) return 'viewer';
  try {
    const parsed = new URL(url, url.startsWith('//') ? origin : undefined);
    if (parsed.origin !== 'null' && parsed.origin === origin) return 'viewer';
    if (parsed.hostname && EXTENSION_PROTOCOLS.has(parsed.protocol)) return 'foreign';
    // A web URL needs an explicit authority and a viewer origin to compare against.
    if (origin && origin !== 'null' && /^(?:https?:)?\/\/[^/\\]/i.test(url)
      && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) return 'foreign';
  } catch {
    return 'unknown'; // The source is not a resolvable URL.
  }
  return 'unknown';
}

/** Drop only when every entry has frames and every frame identifies a foreign script (#11573). */
export function shouldSuppressForeignScriptNoise(
  event: { event?: string; properties?: Record<string, unknown> } | null,
): boolean {
  if (event?.event !== '$exception') return false;
  const list = event.properties?.$exception_list;
  if (!Array.isArray(list) || list.length === 0) return false;

  const origin = globalThis.location?.origin;
  for (const entry of list) {
    const { value, mechanism, stacktrace } = (entry ?? {}) as ExceptionLike;
    const frames = stacktrace?.frames;
    const walletMessage = mechanism?.handled === false && typeof value === 'string'
      && /window\.(?:ethereum|solana|phantom|tronWeb)\b/i.test(value);
    if (walletMessage && (!Array.isArray(frames) || frames.length === 0)) continue;
    if (!Array.isArray(frames) || frames.length === 0) return false;
    let hasViewerFrame = false;
    let everyFrameForeign = true;
    for (const frame of frames) {
      const { filename, abs_path } = (frame ?? {}) as StackFrameLike;
      const filenameSource = classifySource(filename, origin);
      const absolutePathSource = classifySource(abs_path, origin);
      // Either field can identify the frame. A viewer source takes precedence.
      if (filenameSource === 'viewer' || absolutePathSource === 'viewer') hasViewerFrame = true;
      if (filenameSource !== 'foreign' && absolutePathSource !== 'foreign') everyFrameForeign = false;
    }
    if (hasViewerFrame) return false;
    if (walletMessage) continue;
    if (!everyFrameForeign) return false;
  }
  return true;
}
