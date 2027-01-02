/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SourceIdentity } from '@ifc-lite/plugin-api';

/**
 * The signed-in account, read from the access token's claims. The openCDE
 * API has no current-user endpoint, and buildagil's tokens come from
 * Microsoft Entra ID, whose JWTs carry `oid`, `name` and
 * `preferred_username`. Display only: the claims are decoded, not verified;
 * the API verifies the token on every request. An opaque token still signs
 * in, under a generic identity.
 */
export function identityFromAccessToken(token: string): SourceIdentity {
  const claims = decodeClaims(token);
  const str = (key: string) => (typeof claims[key] === 'string' && claims[key] !== '' ? claims[key] as string : undefined);
  const email = [str('email'), str('preferred_username'), str('upn')].find((value) => value?.includes('@'));
  return {
    id: str('oid') ?? str('sub') ?? email ?? 'buildagil-account',
    displayName: str('name') ?? email,
    email,
  };
}

type NodeProcessLike = {
  versions?: { node?: unknown };
  release?: { name?: unknown };
  env?: Record<string, string | undefined>;
  stderr?: { write?: unknown };
  stdout?: { write?: unknown };
};

function nodeProcess(): NodeProcessLike | undefined {
  if (typeof window !== 'undefined') return undefined;
  const g = globalThis as {
    importScripts?: unknown;
    WorkerGlobalScope?: unknown;
    process?: NodeProcessLike;
  };
  if (typeof g.importScripts === 'function' || typeof g.WorkerGlobalScope === 'function') return undefined;
  const proc = g.process;
  if (
    typeof proc?.versions?.node === 'string' &&
    proc.release?.name === 'node' &&
    typeof proc.stderr?.write === 'function' &&
    typeof proc.stdout?.write === 'function'
  ) {
    return proc;
  }
  return undefined;
}

function writeDebug(...args: unknown[]): void {
  const proc = nodeProcess();
  if (!proc) console.debug(...args);
  else if (proc.env?.IFC_DEBUG === 'true') console.error(...args);
}

function decodeClaims(token: string): Record<string, unknown> {
  const payload = token.split('.')[1];
  if (!payload) return {};
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch (error) {
    writeDebug('[source-buildagil] access token is not a decodable JWT', error instanceof Error ? error.name : error);
    return {};
  }
}
