/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The HS256 room-token codec: claims, signing and verification. Split out of
 * `room-token.ts`, which keeps the websocket authenticator and HTTP mint
 * route, and re-exports the public codec API.
 */

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Role } from './auth.js';
import { parseRoomTokenFields } from './room-token-fields.js';

export const VALID_ROLES: ReadonlySet<string> = new Set([
  'viewer',
  'commenter',
  'editor',
  'admin',
]);

export const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const DEFAULT_CLOCK_TOLERANCE_SEC = 30; // sec; reused by principal-expiry.ts

/**
 * Pseudo-room scope handed to `authenticate` for blob requests. Blobs are
 * content-addressed and not room-scoped, but reusing the WS `authenticate`
 * hook keeps the credential scheme identical. Custom authenticators that
 * key off roomId see this sentinel and can grant/deny blob access
 * explicitly.
 */
export const BLOB_AUTH_ROOM = '__blobs__';

/** Room key used by the opt-in derived registry authorizer. */
export const REGISTRY_AUTH_ROOM = '__layer_registry__';

/**
 * Whether `roomId` is one of the pseudo-rooms above. A room token for one of
 * these names could be confused with an HTTP credential, so room tokens
 * are never minted or accepted for them.
 */
export function isReservedAuthRoom(roomId: string): boolean {
  return roomId === BLOB_AUTH_ROOM || roomId === REGISTRY_AUTH_ROOM;
}

export interface RoomTokenClaims {
  /** Room id this token grants access to. */
  room: string;
  /** Granted access role. */
  role: Role;
  /** Issued-at (seconds since epoch). */
  iat: number;
  /** Expiry (seconds since epoch). */
  exp: number;
  /** Unique token id — enables single-link revocation. */
  jti: string;
  /** Key id (for rotation). Mirrors the JWS header `kid`. */
  kid?: string;
}

/** Resolve a secret, optionally by `kid`, for verification (key rotation). */
export type SecretResolver = string | ((kid: string | undefined) => string | undefined);

function b64urlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBuffer(input: string): Buffer {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return Buffer.from(b64 + pad, 'base64');
}

function hmac(signingInput: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(signingInput).digest();
}

function resolveSecret(secret: SecretResolver, kid: string | undefined): string | undefined {
  return typeof secret === 'function' ? secret(kid) : secret;
}

export interface SignRoomTokenOptions {
  roomId: string;
  role: Role;
  /** Signing secret (must match the verifier's secret for this `kid`). */
  secret: string;
  /** Token lifetime in seconds (default 7 days). */
  ttlSeconds?: number;
  /** Key id written to the JWS header for rotation. */
  kid?: string;
  /** Override the unique token id (default: random UUID). */
  jti?: string;
  /** Injectable clock (ms) for deterministic tests. */
  now?: () => number;
}

/** Mint a signed room token. */
export function signRoomToken(opts: SignRoomTokenOptions): string {
  if (!VALID_ROLES.has(opts.role)) {
    throw new Error(`signRoomToken: invalid role "${opts.role}"`);
  }
  if (!opts.roomId) throw new Error('signRoomToken: roomId is required');
  if (isReservedAuthRoom(opts.roomId)) throw new Error('signRoomToken: roomId is reserved');
  if (!opts.secret) throw new Error('signRoomToken: secret is required');

  const nowSec = Math.floor((opts.now ? opts.now() : Date.now()) / 1000);
  const claims: RoomTokenClaims = {
    room: opts.roomId,
    role: opts.role,
    iat: nowSec,
    exp: nowSec + (opts.ttlSeconds ?? DEFAULT_TTL_SECONDS),
    jti: opts.jti ?? randomUUID(),
    ...(opts.kid ? { kid: opts.kid } : {}),
  };

  const header = { alg: 'HS256', typ: 'JWT', ...(opts.kid ? { kid: opts.kid } : {}) };
  const signingInput = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(JSON.stringify(claims))}`;
  const sig = b64urlEncode(hmac(signingInput, opts.secret));
  return `${signingInput}.${sig}`;
}

export interface VerifyRoomTokenOptions {
  secret: SecretResolver;
  /** When set, require the token's `room` claim to equal this value. */
  room?: string;
  /** Injectable clock (ms) for deterministic tests. */
  now?: () => number;
  /** Allowed clock skew in seconds (default 30). */
  clockToleranceSec?: number;
}

function hasRequiredClaims(
  claims: Record<string, unknown>,
): claims is Record<string, unknown> & RoomTokenClaims {
  return typeof claims.room === 'string' &&
    typeof claims.exp === 'number' &&
    typeof claims.iat === 'number' &&
    typeof claims.jti === 'string' &&
    typeof claims.role === 'string' &&
    VALID_ROLES.has(claims.role);
}

/**
 * Verify a room token. Returns the decoded claims, or `null` for any failure
 * (bad shape, wrong/unknown key, tampered signature, expired, room mismatch).
 * Never throws on malformed input.
 */
export function verifyRoomToken(token: string, opts: VerifyRoomTokenOptions): RoomTokenClaims | null {
  if (typeof token !== 'string' || token.length === 0) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  const fields = parseRoomTokenFields(
    b64urlToBuffer(headerB64).toString('utf8'),
    b64urlToBuffer(payloadB64).toString('utf8'),
  );
  if (!fields) return null;
  const { kid, claims } = fields;
  const secret = resolveSecret(opts.secret, kid);
  if (!secret) return null;

  // Constant-time signature comparison.
  const expected = hmac(`${headerB64}.${payloadB64}`, secret);
  const provided = b64urlToBuffer(sigB64);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return null;
  }

  // Structural + role validation.
  if (!hasRequiredClaims(claims) || isReservedAuthRoom(claims.room)) return null;

  const nowSec = Math.floor((opts.now ? opts.now() : Date.now()) / 1000);
  const tolerance = opts.clockToleranceSec ?? DEFAULT_CLOCK_TOLERANCE_SEC;
  if (claims.exp + tolerance < nowSec) return null; // expired
  if (claims.iat - tolerance > nowSec) return null; // issued in the future

  if (opts.room !== undefined && claims.room !== opts.room) return null;

  return claims;
}
