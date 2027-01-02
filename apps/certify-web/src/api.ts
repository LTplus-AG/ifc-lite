/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Calls to certify-service. Only `certify` and `certificate` send anything. */

import { KEYS_PATH, parsePublicKeys, parseReceipt, type CertifyKey, type CertifyReceipt } from '@ifc-lite/certify-receipt/browser';

const API = import.meta.env.VITE_CERTIFY_API ?? '';
const KEYS_CACHE = 'certify-keys';

export interface Health {
  maxUploadBytes: number;
  comparison: boolean;
  ephemeralKey: boolean;
}

export interface DiffRow {
  rule: string;
  instance?: number;
  entity?: string;
  verified?: string;
  reference?: string;
}

export type Comparison =
  | { status: 'complete'; milliseconds: number; matched: number; onlyVerified: number; onlyReference: number; rows: DiffRow[]; truncated: boolean }
  | { status: 'unavailable' | 'timed-out' | 'failed'; reason: string };

async function call(path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, init);
  } catch (error) {
    throw new Error('The checking service cannot be reached. Your file was not checked.', { cause: error });
  }
  if (response.ok) return response;
  const detail = await response.json().then(
    (body: { error?: { message?: string } }) => body.error?.message,
    () => undefined, // swallow-ok: an answer from a proxy is not JSON, and the status below says enough.
  );
  throw new Error(detail ?? `The checking service answered with status ${response.status}`);
}

export async function health(): Promise<Health> {
  return (await call('/api/health')).json() as Promise<Health>;
}

export async function certify(file: Uint8Array<ArrayBuffer>, compare = false): Promise<{ receipt: CertifyReceipt; comparison?: Comparison }> {
  const response = await call(`/api/certify${compare ? '?compare=buildingsmart' : ''}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
  const { receipt, comparison } = (await response.json()) as { receipt: unknown; comparison?: Comparison };
  return { receipt: parseReceipt(receipt), ...(comparison ? { comparison } : {}) };
}

export async function certificate(receipt: CertifyReceipt): Promise<ArrayBuffer> {
  return (await call('/api/certificate.pdf', { method: 'POST', body: JSON.stringify(receipt), headers: { 'Content-Type': 'application/json' } })).arrayBuffer();
}

/** The published keys, from this site. The last copy is kept so a receipt can be verified without a connection. */
export async function publishedKeys(): Promise<{ keys: CertifyKey[]; cached: boolean }> {
  try {
    const response = await fetch(KEYS_PATH);
    if (!response.ok) throw new Error(`status ${response.status}`);
    const text = await response.text();
    const keys = parsePublicKeys(text);
    try {
      localStorage.setItem(KEYS_CACHE, text);
    } catch (error) {
      console.warn('[keys] storage unavailable', error);
    }
    return { keys, cached: false };
  } catch (error) {
    const saved = localStorage.getItem(KEYS_CACHE);
    if (saved) return { keys: parsePublicKeys(saved), cached: true };
    throw new Error(`The public keys cannot be loaded (${(error as Error).message})`, { cause: error });
  }
}
