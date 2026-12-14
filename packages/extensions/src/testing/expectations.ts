/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ManifestTestExpect } from '../types.js';
import { checkRegexExpectation, type RegexEvaluator } from './regex-evaluator.js';

/** Result of evaluating declared manifest expectations against a test return value. */
export interface ExpectationResult {
  passed: boolean;
  error?: string;
}

/**
 * Apply each declared expectation to the test's return value.
 * Expectations accumulate — every failed matcher is reported in the
 * error string so authors don't have to fix-and-rerun for each one.
 */
export async function applyExpectations(
  value: unknown,
  expect: ManifestTestExpect,
  evaluateRegex: RegexEvaluator,
): Promise<ExpectationResult> {
  const reasons: string[] = [];

  if (expect.mimeType !== undefined) {
    const mime = readField(value, 'mimeType');
    if (mime !== expect.mimeType) {
      reasons.push(`mimeType: expected ${expect.mimeType}, got ${formatValue(mime)}`);
    }
  }

  const byteLength = readByteLength(value);
  if (expect.minBytes !== undefined) {
    if (byteLength === undefined) {
      reasons.push(`minBytes: result has no measurable byte length`);
    } else if (byteLength < expect.minBytes) {
      reasons.push(`minBytes: expected >=${expect.minBytes}, got ${byteLength}`);
    }
  }
  if (expect.maxBytes !== undefined) {
    if (byteLength === undefined) {
      reasons.push(`maxBytes: result has no measurable byte length`);
    } else if (byteLength > expect.maxBytes) {
      reasons.push(`maxBytes: expected <=${expect.maxBytes}, got ${byteLength}`);
    }
  }

  if (expect.regex !== undefined) {
    // Guards (length cap, catastrophic-backtracking shape) and the
    // evaluator call live in regex-evaluator.ts.
    const reason = await checkRegexExpectation(expect.regex, readText(value), evaluateRegex);
    if (reason !== undefined) reasons.push(reason);
  }

  if (expect.jsonShape !== undefined) {
    const mismatch = compareJsonShape(value, expect.jsonShape, '$');
    if (mismatch) {
      reasons.push(`jsonShape: ${mismatch}`);
    }
  }

  if (reasons.length === 0) return { passed: true };
  return { passed: false, error: reasons.join('; ') };
}

function readField(value: unknown, field: string): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  return (value as Record<string, unknown>)[field];
}

function readByteLength(value: unknown): number | undefined {
  // Check string before the object guard — strings are not objects but
  // do have a measurable encoded byte length.
  if (typeof value === 'string') return new TextEncoder().encode(value).byteLength;
  if (value === null || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj.byteLength === 'number') return obj.byteLength;
  if (obj.bytes instanceof Uint8Array) return obj.bytes.byteLength;
  if (typeof obj.text === 'string') return new TextEncoder().encode(obj.text).byteLength;
  return undefined;
}

function readText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value === null || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj.text === 'string') return obj.text;
  if (obj.bytes instanceof Uint8Array) {
    try {
      return new TextDecoder().decode(obj.bytes);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Recursively check that every key in `expected` exists in `actual`
 * with a matching shape. Values in `expected` describe shape:
 *
 *   - primitive literal → strict equality
 *   - {type: "string"|"number"|...} → typeof check
 *   - nested object → recurse
 *   - array → check actual is array, optionally check first-element
 *     shape if expected[0] is provided.
 *
 * Returns undefined if it matches; otherwise a single-line reason
 * describing the first mismatch encountered (depth-first).
 */
function compareJsonShape(actual: unknown, expected: unknown, path: string): string | undefined {
  if (isShapeDescriptor(expected)) {
    const want = expected.type;
    const got = jsonTypeOf(actual);
    if (got !== want) return `${path} expected type ${want}, got ${got}`;
    return undefined;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path} expected array, got ${jsonTypeOf(actual)}`;
    if (expected.length === 0) return undefined;
    for (let i = 0; i < actual.length; i++) {
      const reason = compareJsonShape(actual[i], expected[0], `${path}[${i}]`);
      if (reason) return reason;
    }
    return undefined;
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object') {
      return `${path} expected object, got ${jsonTypeOf(actual)}`;
    }
    const a = actual as Record<string, unknown>;
    for (const [key, val] of Object.entries(expected as Record<string, unknown>)) {
      if (!(key in a)) return `${path}.${key} is missing`;
      const reason = compareJsonShape(a[key], val, `${path}.${key}`);
      if (reason) return reason;
    }
    return undefined;
  }
  if (actual !== expected) {
    return `${path} expected ${formatValue(expected)}, got ${formatValue(actual)}`;
  }
  return undefined;
}

function isShapeDescriptor(value: unknown): value is { type: string } {
  return (
    value !== null
    && typeof value === 'object'
    && typeof (value as { type?: unknown }).type === 'string'
    && Object.keys(value as Record<string, unknown>).length === 1
  );
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function formatValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
