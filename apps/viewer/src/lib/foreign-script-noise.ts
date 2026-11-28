/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

interface StackFrameLike {
  filename?: unknown;
  abs_path?: unknown;
}

interface ExceptionLike {
  stacktrace?: { frames?: unknown };
}

function isViewerSource(source: unknown, origin: string | undefined): boolean {
  if (typeof source !== 'string') return false;
  const url = source.trim();
  // Vite emits assets/ and assets/dpl_…/ paths. Recognize relative bundle
  // paths without treating opaque names such as <anonymous> as local URLs.
  if (/^(?:\.?\/)?assets\//.test(url)) return true;
  if (!origin || origin === 'null') return false;
  try {
    return new URL(url, url.startsWith('//') ? origin : undefined).origin === origin;
  } catch {
    return false; // The frame has no attributable URL.
  }
}

/** Drop an exception event only if every entry has frames and none are from the viewer (#11573). */
export function shouldSuppressForeignScriptNoise(
  event: { event?: string; properties?: Record<string, unknown> } | null,
): boolean {
  if (event?.event !== '$exception') return false;
  const list = event.properties?.$exception_list;
  if (!Array.isArray(list) || list.length === 0) return false;

  const origin = globalThis.location?.origin;
  for (const entry of list) {
    const frames = (entry as ExceptionLike | null)?.stacktrace?.frames;
    if (!Array.isArray(frames) || frames.length === 0) return false;
    for (const frame of frames) {
      const { filename, abs_path } = (frame ?? {}) as StackFrameLike;
      if (isViewerSource(filename, origin) || isViewerSource(abs_path, origin)) return false;
    }
  }
  return true;
}
