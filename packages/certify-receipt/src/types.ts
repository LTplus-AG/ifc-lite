/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The signed receipt (`ifc-certify-receipt/v1`) and the published key set (`ifc-certify-keys/v1`). See README.md. */

export const RECEIPT_FORMAT = 'ifc-certify-receipt/v1';
export const KEYS_FORMAT = 'ifc-certify-keys/v1';
export const DEFAULT_ISSUER = 'https://certify.ifclite.dev';
/** Two names of one service. A receipt from either is trusted, with the keys of either. */
export const TRUSTED_ISSUERS: readonly string[] = [DEFAULT_ISSUER, 'https://certify.ifclite.com'];
export const KEYS_PATH = '/.well-known/ifc-certify-keys.json';

/**
 * - `pass`: every check ran to the end and found nothing.
 * - `fail`: at least one finding.
 * - `incomplete`: no finding, but at least one check gave no answer. Never a pass.
 * - `unsupported`: there are no verified rules for the declared schema.
 */
export type ReceiptVerdict = 'pass' | 'fail' | 'incomplete' | 'unsupported';
export const VERDICTS: readonly ReceiptVerdict[] = ['pass', 'fail', 'incomplete', 'unsupported'];

export interface ReceiptModel {
  /** SHA-256 of the exact bytes that were checked, in lowercase hex. */
  sha256: string;
  bytes: number;
  /** The EXPRESS tables used, or null when the declared schema has none. */
  schema: string | null;
  /** `FILE_SCHEMA` as the file declares it. */
  declaredSchema: string[];
  /** The view definition the file claims in `FILE_DESCRIPTION`. Informational: nothing checks the claim. */
  headerViewDefinition: string | null;
}

export interface ReceiptCoverage {
  /** Entity WHERE rules that ran, and that the schema has. */
  whereCompiled: number;
  whereTotal: number;
  /** WHERE rules of the schema that have no compiled program. */
  skippedRules: string[];
  /** Rule families the verified programs do not check. The receipt says nothing about them. */
  outOfScope: string[];
  /** How each check ended: `complete`, `timed-out`, `not-installed`, `refused` or `unsupported`. */
  checks: Record<string, string>;
  /** Why a check gave no answer. */
  notEvaluated: string[];
  records: number;
  fields: number;
  whereApplications: number;
  /** Rule applications with the EXPRESS result UNKNOWN. EXPRESS does not count them as violations. */
  whereUnknown: number;
  placements: { total: number; rational: number; irrational: number; errors: number };
}

export interface ReceiptVerifier {
  engine: 'rattle';
  rattleIfcCommit: string;
  /** SHA-256 of the release's `SHA256SUMS` file. */
  manifestSha256: string;
  /** The programs that ran, and the compiled rule tables they were given. */
  binarySha256s: Record<string, string>;
  bundleSha256s: Record<string, string>;
  /** Extra axioms declared by the release's own proofs. */
  axioms: 0;
  /** The checking functions are proved to terminate without panic. Reading input and writing output is outside the proof. */
  total: true;
}

export interface ReceiptFinding {
  category: string;
  /** `IfcWall.CorrectPredefinedType`, `IfcRoot.UR1`, or the name of a schema check. */
  rule: string;
  check: string;
  message: string;
  /** STEP instance number, `#instance`. */
  instance?: number;
  entity?: string;
  attribute?: string;
  /** Half-open byte range in the checked file. */
  byteStart?: number;
  byteEnd?: number;
}

export interface ReceiptBody {
  format: typeof RECEIPT_FORMAT;
  issuer: string;
  /** ISO 8601, UTC, from the issuer's clock. */
  issuedAt: string;
  model: ReceiptModel;
  verdict: ReceiptVerdict;
  coverage: ReceiptCoverage;
  verifier: ReceiptVerifier;
  /** All findings, listed or not. */
  findingsTotal: number;
  /** The first findings in report order. Shorter than `findingsTotal` for a file with very many. */
  findings: ReceiptFinding[];
}

export interface ReceiptSignature {
  alg: 'Ed25519';
  /** RFC 7638 thumbprint of the public key. */
  keyId: string;
  /** base64url, over the RFC 8785 form of the receipt without this one field. */
  value: string;
}

export interface CertifyReceipt extends ReceiptBody {
  signature: ReceiptSignature;
}

/** A JWK (RFC 8037) with the lifetime of the key. */
export interface CertifyKey {
  kty: 'OKP';
  crv: 'Ed25519';
  /** base64url of the 32 key bytes. */
  x: string;
  kid?: string;
  alg?: string;
  use?: string;
  /** A receipt issued outside this range is refused. */
  notBefore?: string;
  notAfter?: string;
  /** Set when the private key may have leaked. Every receipt of the key is then refused, whatever its date. */
  revokedAt?: string;
}

export interface CertifyKeySet {
  format: typeof KEYS_FORMAT;
  issuer: string;
  keys: CertifyKey[];
}
