/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GLTF_SPLAT_FAILURE, GltfSplatError, type GltfSplatFailureCode, type GltfSplatFailureParams } from './gaussianGltfFailure.js';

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

export const GAUSSIAN_DECODE_FAILURE = {
  decodedSchema: 'Unsupported or inconsistent decoded Gaussian schema.',
  decodedDimensions: 'Invalid decoded Gaussian dimensions.',
  decodedAllocation: 'Decoded Gaussian allocation limit exceeded.',
  duplicateChannel: 'Duplicate decoded Gaussian channel.',
  invalidChannel: 'Invalid decoded Gaussian channel: {name}.',
  nonFiniteChannel: 'Non-finite decoded Gaussian channel: {name}.',
  nonFinitePosition: 'Non-finite decoded Gaussian channel: position.',
  degenerateRotation: 'Degenerate Gaussian rotation.',
  unrepresentableCovariance: 'Unrepresentable Gaussian covariance.',
  missingHeaderEnd: 'Missing Gaussian PLY header end.',
  positionLayout: 'Unsupported Gaussian PLY position layout.',
  inconsistentLayout: 'Inconsistent Gaussian PLY layout.',
  missingPositionChannel: 'Missing Gaussian position channel.',
  missingPositionRecords: 'Missing Gaussian position records.',
  rendererReinitialised: 'The viewer renderer was reinitialised while the capture decoded.',
  invalidPlacement: 'A capture placement needs 16 finite matrix values.',
  workerProtocol: 'Gaussian decoder replied out of order.',
  sessionBusy: 'A Gaussian decode session opens one capture.',
  sessionNotOpen: 'No Gaussian capture is open.',
  rowRange: 'Gaussian row request outside the capture.',
  sourceClosed: 'Source has been closed',
  windowChunk: 'A Gaussian decode window reads whole chunks only.',
  summaryRange: 'Gaussian summary range outside the capture.',
  summaryMismatch: 'Gaussian summary parts disagree with the capture.',
  captureChanged: 'The Gaussian capture changed since it was opened.',
} as const;

export type GaussianCoreFailureCode = keyof typeof GAUSSIAN_FAILURE;
export type GaussianDecodeFailureCode = keyof typeof GAUSSIAN_DECODE_FAILURE;
export type GaussianFailureCode = GaussianCoreFailureCode | GaussianDecodeFailureCode;
export type GaussianFailureParams = Readonly<Record<string, string | number>>;

export function formatGaussianFailure(code: GaussianFailureCode, params?: GaussianFailureParams): string {
  const template = Object.hasOwn(GAUSSIAN_FAILURE, code)
    ? GAUSSIAN_FAILURE[code as GaussianCoreFailureCode]
    : GAUSSIAN_DECODE_FAILURE[code as GaussianDecodeFailureCode];
  if (!params) return template;
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? match : String(value);
  });
}

export class GaussianFailure extends Error {
  constructor(readonly code: GaussianFailureCode, readonly params?: GaussianFailureParams) {
    super(formatGaussianFailure(code, params));
    this.name = 'GaussianFailure';
  }
}

export interface GaussianFailureReply {
  ok: false;
  reason: string;
  code?: GaussianFailureCode;
  gltfCode?: GltfSplatFailureCode;
  params?: GaussianFailureParams | GltfSplatFailureParams;
}

/** The worker's side: an error as a reply that can be posted. */
export function gaussianFailureReply(error: unknown): GaussianFailureReply {
  if (error instanceof GaussianFailure) {
    return { ok: false, reason: error.message, code: error.code, ...(error.params ? { params: error.params } : {}) };
  }
  if (error instanceof GltfSplatError) {
    return { ok: false, reason: error.message, gltfCode: error.code, ...(error.params ? { params: error.params } : {}) };
  }
  return error instanceof Error ? { ok: false, reason: error.message } : { ok: false, reason: GAUSSIAN_FAILURE.decode, code: 'decode' };
}

/** The page's side: the reply as an error again. */
export function gaussianReplyError({ reason, code, gltfCode, params }: GaussianFailureReply): Error {
  if (code && (Object.hasOwn(GAUSSIAN_FAILURE, code) || Object.hasOwn(GAUSSIAN_DECODE_FAILURE, code))) {
    return new GaussianFailure(code, params);
  }
  if (gltfCode && Object.hasOwn(GLTF_SPLAT_FAILURE, gltfCode)) return new GltfSplatError(gltfCode, params);
  return new Error(reason);
}
