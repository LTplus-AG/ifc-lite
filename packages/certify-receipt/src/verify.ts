/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The verification steps, shared by Node and browsers. Only the two primitives differ. */

import { fromBase64Url, toBase64Url, toHex } from './encoding.js';
import { canonicalBytes } from './jcs.js';
import { thumbprintInput } from './keys.js';
import { parseReceipt } from './parse.js';
import type { CertifyKey, CertifyReceipt, ReceiptBody, ReceiptSignature } from './types.js';

export interface CryptoPrimitives {
  sha256(data: Uint8Array): Promise<Uint8Array>;
  verifyEd25519(publicKey: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>): Promise<boolean>;
}

export interface VerifyOptions {
  /** Keys the caller trusts. A key inside or beside the receipt proves nothing. */
  keys: readonly CertifyKey[];
  /** The IFC file. Without it, only the signature is checked. */
  model?: Uint8Array;
  /** SHA-256 of the IFC file in hex, when the caller has already computed it. */
  modelSha256?: string;
  /** Accepted issuers. Leave out when `keys` alone decides whom to trust. */
  issuers?: readonly string[];
}

export type StepResult = 'ok' | 'failed' | 'skipped';

export interface VerifyResult {
  /** Every step is `ok`, including the model. This is about authenticity: a genuine receipt can say `fail`. */
  ok: boolean;
  steps: { format: StepResult; issuer: StepResult; key: StepResult; signature: StepResult; model: StepResult };
  /** Why a step failed. */
  problems: string[];
  /** Present when the format is valid. Do not rely on it unless the signature is `ok`. */
  receipt?: CertifyReceipt;
  /** SHA-256 of the given model. */
  modelSha256?: string;
}

export function signedBytes(body: ReceiptBody, { alg, keyId }: Omit<ReceiptSignature, 'value'>): Uint8Array<ArrayBuffer> {
  return canonicalBytes({ ...body, signature: { alg, keyId } });
}

function keyProblem(key: CertifyKey, issuedAt: string): string | undefined {
  const issued = Date.parse(issuedAt);
  if (key.revokedAt !== undefined) return `The signing key was revoked on ${key.revokedAt}`;
  if (key.notBefore !== undefined && issued < Date.parse(key.notBefore)) return `The receipt is older than its key (${key.notBefore})`;
  if (key.notAfter !== undefined && issued > Date.parse(key.notAfter)) return `The key had expired when the receipt was issued (${key.notAfter})`;
  return undefined;
}

export async function verifyWith(crypto: CryptoPrimitives, input: unknown, options: VerifyOptions): Promise<VerifyResult> {
  const steps: VerifyResult['steps'] = { format: 'skipped', issuer: 'skipped', key: 'skipped', signature: 'skipped', model: 'skipped' };
  const problems: string[] = [];
  const settle = (step: keyof typeof steps, problem: string | undefined) => {
    steps[step] = problem === undefined ? 'ok' : 'failed';
    if (problem !== undefined) problems.push(problem);
  };
  const { model } = options;
  const modelSha256 = model ? toHex(await crypto.sha256(model)) : options.modelSha256?.toLowerCase();
  const known = modelSha256 === undefined ? {} : { modelSha256 };

  let receipt: CertifyReceipt;
  try {
    receipt = parseReceipt(input);
  } catch (error) {
    settle('format', (error as Error).message);
    return { ok: false, steps, problems, ...known };
  }
  settle('format', undefined);

  if (options.issuers) settle('issuer', options.issuers.includes(receipt.issuer) ? undefined : `The issuer ${receipt.issuer} is not trusted`);

  const { value, ...protectedPart } = receipt.signature;
  let key: CertifyKey | undefined;
  for (const candidate of options.keys) {
    if (toBase64Url(await crypto.sha256(thumbprintInput(candidate.x))) === protectedPart.keyId) key = candidate;
  }
  settle('key', key ? keyProblem(key, receipt.issuedAt) : `No trusted key has the id ${protectedPart.keyId}`);
  if (key) {
    const publicKey = fromBase64Url(key.x, 32);
    const signature = fromBase64Url(value, 64);
    let valid = false;
    if (publicKey && signature) {
      try {
        const { signature: _, ...body } = receipt;
        valid = await crypto.verifyEd25519(publicKey, signedBytes(body, protectedPart), signature);
      } catch (error) {
        // Text without a canonical form was never signed. Anything else is a fault of this machine, not of the receipt.
        if (!(error instanceof TypeError)) throw error;
      }
    }
    settle('signature', valid ? undefined : 'The signature does not match: the receipt was changed or signed with another key');
  }

  if (modelSha256 !== undefined) {
    const { sha256, bytes } = receipt.model;
    const same = modelSha256 === sha256 && (model === undefined || model.byteLength === bytes);
    settle('model', same ? undefined : `The receipt is for another file (SHA-256 ${sha256}, this file is ${modelSha256})`);
  }
  const ok = problems.length === 0 && steps.signature === 'ok' && steps.key === 'ok' && steps.model === 'ok';
  return { ok, steps, problems, receipt, ...known };
}
