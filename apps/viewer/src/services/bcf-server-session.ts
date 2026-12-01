/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared tail of every BCF server sign-in flow, and the lazy loader for
 * `@ifc-lite/bcf-api` (a dynamic import so the connector stays out of the
 * entry bundle until a user actually connects). Split out of
 * `bcf-server.ts` so the browser OAuth flow (`bcf-server-oauth.ts`) and the
 * password / token / client-credentials flows (`bcf-server.ts`) share it
 * without importing each other.
 */

import { bcfFetch } from './bcf-server-fetch.js';
import { saveBcfServerConfig } from './bcf-server-config.js';
import { bcfServerProfile, userIdFromAccessToken } from './bcf-server-profiles.js';
import type { BcfServerConfig } from './bcf-server-config.js';

export function loadApi() {
  return import('@ifc-lite/bcf-api');
}

async function currentUserId(baseUrl: string, version: string, accessToken: string, signal?: AbortSignal): Promise<string> {
  const api = await loadApi();
  const client = new api.BcfApiClient({ baseUrl, version, getAccessToken: () => accessToken, fetchFn: bcfFetch(signal) });
  return (await client.getCurrentUser()).id;
}

/** A resolved BCF service; `version` is negotiated here when the caller has none. */
export interface BcfSignInService {
  baseUrl: string;
  version?: string;
}

/**
 * Resolve the signed-in identity for a fresh token set, persist the
 * connection, and hand it back. Shared tail of every sign-in flow.
 */
export async function completeSignIn(
  service: BcfSignInService,
  token: { access_token: string; refresh_token?: string; expires_in?: number },
  appCredentials?: { clientId: string; clientSecret: string; tokenRelay?: string },
  signal?: AbortSignal,
): Promise<BcfServerConfig> {
  const { baseUrl } = service;
  const profile = bcfServerProfile(baseUrl);
  // A blank version names none, so it is negotiated too (`||`, not `??`).
  const version = profile?.version || service.version?.trim()
    || (await (await loadApi()).negotiateBcfVersion({ baseUrl, fetchFn: bcfFetch(signal) }));
  // A profiled server without `current-user` (buildagil) names the account in its token.
  const userId = profile?.identityFromToken
    ? userIdFromAccessToken(token.access_token)
    : (await currentUserId(baseUrl, version, token.access_token, signal));
  const config: BcfServerConfig = {
    serverUrl: baseUrl,
    bcfVersion: version,
    userId,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? '',
    tokenExpiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : 0,
    clientId: appCredentials?.clientId ?? '',
    clientSecret: appCredentials?.clientSecret ?? '',
    tokenRelay: appCredentials?.tokenRelay ?? '',
    projectId: '',
    projectName: '',
  };
  signal?.throwIfAborted();
  saveBcfServerConfig(config);
  return config;
}
