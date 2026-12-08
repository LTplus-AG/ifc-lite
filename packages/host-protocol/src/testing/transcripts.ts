/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Recorded message sequences (`transcripts/*.json`) that both sides replay:
 * the viewer's tests feed the host's messages to the real bridge and expect
 * the viewer's, and host tests can do the reverse against `connectViewer`.
 *
 * In an expected message, the string `"<any>"` matches any value that is
 * present, `"<string>"` and `"<number>"` any value of that type.
 */

export interface TranscriptStep {
  /** `window`: a window message (the hello carries a port); `port`: on the port after the handshake. */
  via: 'window' | 'port';
  from: 'host' | 'viewer';
  message: unknown;
  note?: string;
  /** A deliberately malformed message (the viewer must refuse it): not valid against the schema. */
  outsideSchema?: true;
}

export interface Transcript {
  name: string;
  description: string;
  /** The protocol the exchange uses: 1 (window messages) or 2 (handshake, then a port). */
  version: 1 | 2;
  steps: TranscriptStep[];
}

/** Why `actual` does not match `expected` (a path and both values), or null when it does. */
export function mismatch(expected: unknown, actual: unknown, path = '$'): string | null {
  if (expected === '<any>') return actual === undefined ? `${path}: missing` : null;
  if (expected === '<string>') return typeof actual === 'string' ? null : `${path}: expected a string, got ${JSON.stringify(actual)}`;
  if (expected === '<number>') return typeof actual === 'number' ? null : `${path}: expected a number, got ${JSON.stringify(actual)}`;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected an array, got ${JSON.stringify(actual)}`;
    if (expected.length !== actual.length) return `${path}: expected ${expected.length} items, got ${actual.length}`;
    for (let i = 0; i < expected.length; i++) { const why = mismatch(expected[i], actual[i], `${path}[${i}]`); if (why) return why; }
    return null;
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) return `${path}: expected an object, got ${JSON.stringify(actual)}`;
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) { const why = mismatch((expected as Record<string, unknown>)[key], (actual as Record<string, unknown>)[key], `${path}.${key}`); if (why) return why; }
    return null;
  }
  return Object.is(expected, actual) ? null : `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}
