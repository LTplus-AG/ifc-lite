/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Checks the shape of a receipt that may come from anywhere, before any of it is shown or trusted. */

import { RECEIPT_FORMAT, VERDICTS, type CertifyReceipt } from './types.js';

type Check = (value: unknown, path: string) => void;

export class ReceiptFormatError extends Error {
  override name = 'ReceiptFormatError';
}

const fail = (path: string, expected: string): never => {
  throw new ReceiptFormatError(`${path} is not ${expected}`);
};
const string: Check = (value, path) => { if (typeof value !== 'string') fail(path, 'a string'); };
const count: Check = (value, path) => { if (!Number.isSafeInteger(value) || (value as number) < 0) fail(path, 'a non-negative integer'); };
const matching = (pattern: RegExp, expected: string): Check => (value, path) => {
  if (typeof value !== 'string' || !pattern.test(value)) fail(path, expected);
};
const sha256 = matching(/^[0-9a-f]{64}$/, 'a SHA-256 in lowercase hex');
const only = (...allowed: readonly unknown[]): Check => (value, path) => { if (!allowed.includes(value)) fail(path, allowed.map(String).join(' or ')); };
const optional = (check: Check): Check => (value, path) => { if (value !== undefined) check(value, path); };
const nullable = (check: Check): Check => (value, path) => { if (value !== null) check(value, path); };
const list = (check: Check): Check => (value, path) => {
  if (!Array.isArray(value)) return fail(path, 'a list');
  value.forEach((item, index) => check(item, `${path}[${index}]`));
};

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(path, 'an object');
  return value as Record<string, unknown>;
}
const map = (check: Check): Check => (value, path) => {
  for (const [key, item] of Object.entries(record(value, path))) check(item, `${path}.${key}`);
};
const object = (fields: Record<string, Check>): Check => (value, path) => {
  const entries = record(value, path);
  for (const [key, check] of Object.entries(fields)) check(Object.hasOwn(entries, key) ? entries[key] : undefined, `${path}.${key}`);
};

const receipt = object({
  format: only(RECEIPT_FORMAT),
  issuer: string,
  issuedAt: (value, path) => {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value) || Number.isNaN(Date.parse(value))) fail(path, 'a UTC time');
  },
  model: object({
    sha256, bytes: count, schema: nullable(string), declaredSchema: list(string), headerViewDefinition: nullable(string),
  }),
  verdict: only(...VERDICTS),
  coverage: object({
    whereCompiled: count, whereTotal: count, skippedRules: list(string), outOfScope: list(string), checks: map(string), notEvaluated: list(string),
    records: count, fields: count, whereApplications: count, whereUnknown: count,
    placements: object({ total: count, rational: count, irrational: count, errors: count }),
  }),
  verifier: object({
    engine: only('rattle'), rattleIfcCommit: matching(/^[0-9a-f]{40}$/, 'a commit hash'), manifestSha256: sha256,
    binarySha256s: map(sha256), bundleSha256s: map(sha256), axioms: only(0), total: only(true),
  }),
  findingsTotal: count,
  findings: list(object({
    category: string, rule: string, check: string, message: string, instance: optional(count), entity: optional(string),
    attribute: optional(string), byteStart: optional(count), byteEnd: optional(count),
  })),
  signature: object({ alg: only('Ed25519'), keyId: string, value: string }),
});

/** Throws `ReceiptFormatError` unless `value` is a well-formed receipt that does not contradict itself. */
export function parseReceipt(value: unknown): CertifyReceipt {
  receipt(value, 'receipt');
  const parsed = value as CertifyReceipt;
  if (parsed.findings.length > parsed.findingsTotal) fail('receipt.findingsTotal', 'the number of findings');
  if ((parsed.verdict === 'fail') !== (parsed.findingsTotal > 0) && parsed.verdict !== 'unsupported') fail('receipt.verdict', 'consistent with the findings');
  return parsed;
}
