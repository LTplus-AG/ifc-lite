/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read the JSON fields before resolving a key or checking a signature. */
export function parseRoomTokenFields(headerJson: string, payloadJson: string) {
  try {
    const header: unknown = JSON.parse(headerJson);
    if (!isJsonObject(header) || header.alg !== 'HS256') return null;

    const claims: unknown = JSON.parse(payloadJson);
    if (!isJsonObject(claims)) return null;

    return { kid: typeof header.kid === 'string' ? header.kid : undefined, claims };
  } catch {
    return null;
  }
}
