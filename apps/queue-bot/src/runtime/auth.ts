/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Request authentication: GitHub's webhook signature and `/control` bearer
 * tokens. Both compare in constant time. Neither ever logs or returns a
 * secret: callers get a boolean or a token's name.
 */

const encoder = new TextEncoder();

/** Constant-time equality over bytes; the length check leaks only the length. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Verifies `X-Hub-Signature-256: sha256=<hex>` over the raw body. A missing
 * secret, a missing or malformed header and a mismatch all return false.
 */
export async function verifyWebhookSignature(secret: string | undefined, body: Uint8Array, header: string | null): Promise<boolean> {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const given = hexToBytes(header.slice('sha256='.length));
  if (!given || given.length !== 32) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, body as Uint8Array<ArrayBuffer>));
  return timingSafeEqual(expected, given);
}

/** For tests and tooling: the header GitHub would send for `body`. */
export async function signWebhook(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, body as Uint8Array<ArrayBuffer>));
  return `sha256=${Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export interface ControlIdentity {
  /** The token's name from `CONTROL_TOKENS`, for the audit trail. */
  name: string;
  /** Names starting with `grok` belong to Grok Bot and obey the kill switch. */
  isGrok: boolean;
}

/**
 * Matches `Authorization: Bearer <token>` against `CONTROL_TOKENS`
 * (`name:token,name:token`). Every configured token is compared, so the
 * time taken does not say which one matched. Tokens shorter than 32
 * characters are ignored: a weak token never authenticates.
 */
export function authenticateControl(configured: string | undefined, header: string | null): ControlIdentity | null {
  if (!configured || !header) return null;
  const m = /^Bearer\s+(\S+)$/.exec(header);
  if (!m) return null;
  const given = encoder.encode(m[1]);
  let found: ControlIdentity | null = null;
  for (const pair of configured.split(',')) {
    const idx = pair.indexOf(':');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const token = pair.slice(idx + 1).trim();
    if (token.length < 32) continue;
    if (timingSafeEqual(encoder.encode(token), given) && found === null) found = { name, isGrok: name.toLowerCase().startsWith('grok') };
  }
  return found;
}
