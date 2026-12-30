/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Verification with WebCrypto alone. Nothing here imports a Node module or uses the network. */

import { toHex } from './encoding.js';
import { verifyWith, type CryptoPrimitives, type VerifyOptions, type VerifyResult } from './verify.js';

export * from './index.js';

export class Ed25519UnavailableError extends Error {
  override name = 'Ed25519UnavailableError';
}

const webCrypto: CryptoPrimitives = {
  sha256: async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)),
  verifyEd25519: async (publicKey, data, signature) => {
    let key: CryptoKey;
    try {
      key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    } catch (error) {
      if ((error as Error).name === 'NotSupportedError') {
        throw new Ed25519UnavailableError('This browser has no Ed25519 in WebCrypto. Use a current browser or `ifc-lite verify-receipt`.');
      }
      throw error;
    }
    return crypto.subtle.verify({ name: 'Ed25519' }, key, signature, data);
  },
};

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return toHex(await webCrypto.sha256(data));
}

export function verifyReceipt(receipt: unknown, options: VerifyOptions): Promise<VerifyResult> {
  return verifyWith(webCrypto, receipt, options);
}
