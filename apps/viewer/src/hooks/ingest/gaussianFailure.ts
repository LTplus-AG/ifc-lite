/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why a Gaussian capture cannot be read, as a code that crosses the worker
 * boundary (#14777). The English is what logs and scripts read; the interface
 * words the code in the user's language (gaussianRefusals.ts). No catalogue is
 * imported here, so the decode worker does not carry one.
 */
export const GAUSSIAN_FAILURE = {
  recordCount: 'Invalid Gaussian record count.',
  allocation: 'Gaussian input exceeds the admission allocation limit.',
  splatSize: 'Truncated or empty .splat input (32-byte records required).',
  headerSize: 'PLY header is truncated or exceeds the 64 KiB admission limit.',
  headerMagic: 'Unsupported Gaussian decoder header whitespace or magic.',
  headerDirective: 'Unsupported Gaussian decoder header directive.',
  headerDeclaration: 'Unsupported Gaussian decoder element or property declaration.',
  headerComment: 'Unsupported indented Gaussian decoder header comment.',
  compressed: 'Unsupported compressed Gaussian PLY (packed_position).',
  elementOrder: 'Unsupported Gaussian PLY element before vertex.',
  schema: 'Malformed Gaussian PLY vertex schema.',
  harmonics: 'Unsupported or incomplete Gaussian PLY spherical harmonics.',
  encoding: 'Unsupported Gaussian PLY encoding.',
  payload: 'Truncated Gaussian PLY vertex payload.',
  notCapture: 'Not a Gaussian capture.',
  timeout: 'Gaussian decoding timed out.',
  worker: 'Gaussian decoder worker failed.',
  transfer: 'Gaussian decoder transfer failed.',
  start: 'Gaussian worker initialization failed.',
  decode: 'Gaussian decoding failed.',
} as const;

export type GaussianFailureCode = keyof typeof GAUSSIAN_FAILURE;

export class GaussianFailure extends Error {
  constructor(readonly code: GaussianFailureCode) {
    super(GAUSSIAN_FAILURE[code]);
    this.name = 'GaussianFailure';
  }
}

export interface GaussianFailureReply { ok: false; reason: string; code?: GaussianFailureCode }

/** The worker's side: an error as a reply that can be posted. */
export function gaussianFailureReply(error: unknown): GaussianFailureReply {
  if (error instanceof GaussianFailure) return { ok: false, reason: error.message, code: error.code };
  return error instanceof Error ? { ok: false, reason: error.message } : { ok: false, reason: GAUSSIAN_FAILURE.decode, code: 'decode' };
}

/** The page's side: the reply as an error again. */
export const gaussianReplyError = ({ reason, code }: GaussianFailureReply): Error => (code ? new GaussianFailure(code) : new Error(reason));
