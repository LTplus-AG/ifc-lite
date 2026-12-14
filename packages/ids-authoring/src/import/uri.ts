/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which URIs a sheet's `URI` cell may give. */

/** Schemes a URI may use: none runs code or reads a local file. */
const URI_SCHEMES = new Set(['http:', 'https:', 'ftp:', 'urn:']);

/**
 * Whether `text` is an absolute URI a sheet may give: it parses, uses a safe scheme, and a `urn:` names something.
 * It holds what `ids.xsd`'s xs:anyURI (libxml2) refuses nowhere: no whitespace or control character, stray `%`,
 * second `#`, bracket outside an IPv6 host, second `@` or empty port in an authority. Stricter than the gate.
 */
export function isUri(text: string): boolean {
  if (/[\s\p{Cc}]/u.test(text) || /%(?![0-9A-Fa-f]{2})/.test(text) || text.indexOf('#') !== text.lastIndexOf('#')) return false;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return false;
  }
  if (!URI_SCHEMES.has(u.protocol) || (u.protocol === 'urn:' && !u.pathname)) return false;
  // The authority as written, after `scheme://` and before the path, query or fragment; none without `//`.
  const authority = /^[a-z][\w+.-]*:\/\/([^/?#]*)/i.exec(text)?.[1];
  if (authority === undefined) return !/[[\]]/.test(text);
  const rest = text.slice(text.indexOf('//') + 2 + authority.length);
  const at = authority.lastIndexOf('@');
  const [userinfo, host] = [authority.slice(0, Math.max(at, 0)), authority.slice(at + 1)];
  // A host is a name or an IPv6 literal in brackets, with an optional port of digits.
  const hostOk = /^(\[[^\]/?#@[]*\]|[^[\]:@]*)(:\d+)?$/.test(host);
  return hostOk && !/[[\]@]/.test(userinfo) && !/[[\]]/.test(rest);
}
