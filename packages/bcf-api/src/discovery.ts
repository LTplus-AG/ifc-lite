/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolving what a user typed into the base URL of a BCF API service. */

import {
  apiBaseUrlFor,
  foundationApiBaseUrlFrom,
  getFoundationVersions,
  resolveApiBaseUrl,
  type FoundationVersion,
} from '@ifc-lite/opencde-foundation';
import { BcfApiClient, bcfServerRoot, DEFAULT_BCF_VERSION, foundationRoots, givenBcfVersion, normalizeBcfBaseUrl } from './client.js';
import type { BcfAuthInfo, FetchLike } from './types.js';

/** BCF API versions this client speaks, most preferred first. */
const SUPPORTED_BCF_VERSIONS = ['3.0', '2.1'];

export interface NegotiateBcfVersionOptions {
  /** Base URL up to but excluding the version segment, e.g. `https://example.com/bcf`. */
  baseUrl: string;
  fetchFn?: FetchLike;
}

/** Version ids at `{base}/versions`, where 2.1 servers list theirs (BCF API 2.1 §3.1). */
async function bcfListing(baseUrl: string, fetchFn: FetchLike | undefined): Promise<string[]> {
  try {
    return (await new BcfApiClient({ baseUrl, fetchFn }).getVersions()).map((entry) => entry.version_id);
  } catch {
    // Any failure means "lists nothing here": a 404, an SPA's HTML, CORS, and
    // also a 5xx, which 2.1 servers without this optional resource send too.
    return [];
  }
}

/** Same absolute URL once canonicalized (host case, default port); an unparseable one matches nothing. */
function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

/** What the Foundation API's `/foundation/versions` says about one BCF base. */
interface FoundationListing {
  /** BCF version ids listed for this base. */
  bcfVersions: string[];
  /** Whether a listing names a Foundation API the client can sign in through. */
  foundation: boolean;
}

/**
 * Read `/foundation/versions`, where a 3.0 server lists itself and need not
 * serve `{base}/versions` (BCF API 3.0 §1.1, Foundation API §2.1), at each
 * of {@link foundationRoots} until it has both a BCF entry for this base and
 * a usable Foundation API. Only entries whose base is this one count:
 * `apiBaseUrlFor` resolves each to where the server serves it (its
 * `api_base_url`, else `{root}/bcf/{version}`), so an entry for another
 * mount, or a guessed root's default, cannot claim this base. The Foundation
 * API is judged by `foundationApiBaseUrlFrom`, the same rule the client's
 * own lookup applies, so negotiation never picks a 3.0 the client cannot
 * sign in to.
 */
async function foundationListing(baseUrl: string, fetchFn: FetchLike | undefined): Promise<FoundationListing> {
  const listing: FoundationListing = { bcfVersions: [], foundation: false };
  for (const root of foundationRoots(baseUrl)) {
    let versions: FoundationVersion[];
    try {
      versions = await getFoundationVersions({ baseUrl: root, fetchFn });
    } catch {
      // No Foundation listing at this root (404, an SPA's HTML, CORS); try the next.
      continue;
    }
    listing.foundation ||= foundationApiBaseUrlFrom(versions, root) !== undefined;
    listing.bcfVersions.push(...versions
      .filter((entry) => entry.api_id === 'bcf' && sameUrl(apiBaseUrlFor(root, entry), `${baseUrl}/${entry.version_id}`))
      .map((entry) => entry.version_id));
    if (listing.foundation && listing.bcfVersions.length > 0) break;
  }
  return listing;
}

/**
 * Pick the BCF API version to speak to a server: 3.0 when either listing
 * names it and the server has a Foundation listing, otherwise 2.1. On 3.0
 * `/auth` and `/current-user` are the Foundation API's (BCF API 3.0 §1.1),
 * so a server listing 3.0 without one keeps the 2.1 routes it signed in
 * over before negotiation existed. A server that lists neither version, or
 * nothing at all, gets 2.1 too. Both listings are public, so no
 * credentials are sent. Pass the result as `BcfApiClient`'s `version`.
 */
export async function negotiateBcfVersion(options: NegotiateBcfVersionOptions): Promise<string> {
  const baseUrl = normalizeBcfBaseUrl(options.baseUrl);
  const [listed, foundation] = await Promise.all([
    bcfListing(baseUrl, options.fetchFn),
    foundationListing(baseUrl, options.fetchFn),
  ]);
  const usable = foundation.foundation ? SUPPORTED_BCF_VERSIONS : SUPPORTED_BCF_VERSIONS.filter((version) => version !== '3.0');
  return usable.find((version) => listed.includes(version) || foundation.bcfVersions.includes(version)) ?? DEFAULT_BCF_VERSION;
}

/** The one path worth guessing: what vendors mount the BCF API at. */
const CONVENTIONAL_BCF_PATH = '/bcf';

/**
 * Base URLs to try for a user-entered BCF server address, in order.
 *
 * Vendors serve the API under a path but tell users to enter the bare space
 * or instance address — Solibri's and the BCF managers' BIMcollab setup is
 * literally "https://myspace.bimcollab.com", while the API answers under
 * `/bcf`. A host with no path of its own is therefore ambiguous, so it
 * yields a second candidate with `/bcf` appended; anything that already
 * names a path is taken at its word.
 *
 * Only `/bcf` is guessed. Vendors that mount elsewhere (OpenProject's
 * `/api/bcf`) still need the full URL, which is what their preset asks for.
 */
export function bcfBaseUrlCandidates(input: string): string[] {
  const base = normalizeBcfBaseUrl(input);
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    // Not parseable: hand it back unchanged so the caller's request fails
    // with the address the user actually entered.
    return [base];
  }
  // Safe to append: normalizeBcfBaseUrl has already dropped any query or
  // fragment, which would otherwise swallow the suffix ('https://host?x=1'
  // plus '/bcf' parses as the query 'x=1/bcf' on path '/').
  if (url.pathname !== '/') return [base];
  return [base, `${base}${CONVENTIONAL_BCF_PATH}`];
}

export interface DiscoverBcfServiceOptions {
  /** Server URL as the user entered it; normalized here. */
  baseUrl: string;
  /** BCF API version to use; negotiated per candidate with {@link negotiateBcfVersion} when omitted or blank. */
  version?: string;
  fetchFn?: FetchLike;
}

export interface BcfServiceDiscovery {
  /** Resolved base URL, to construct every later client with. */
  baseUrl: string;
  /** BCF API version the service is spoken to as, to construct every later client with. */
  version: string;
  /** The service's `/auth` document. */
  authInfo: BcfAuthInfo;
}

/**
 * Run `probe` against each candidate base URL until one succeeds, and hand
 * back what it returned. Any failure means "no BCF service here": a wrong
 * base answers with a 404, or with an SPA's HTML index that fails to parse.
 *
 * A probe may therefore run against a base URL that turns out to be wrong,
 * so it must not commit anything (persist a session, register a client)
 * before the request that proves the address is right has succeeded.
 *
 * BCF-specific only in the way it turns the user's raw input into candidates
 * ({@link bcfBaseUrlCandidates}, the `/bcf` suffix guess); the try-each,
 * prefer-the-most-actionable-error retry itself is
 * `@ifc-lite/opencde-foundation`'s generic `resolveApiBaseUrl` (a
 * rejected-credentials error — the user's likelier mistake, and it proves
 * the address was right — beats any error naming a status and URL, which
 * beats the first candidate's; the middle rung matters because a
 * cross-origin probe that CORS blocks rejects with a bare TypeError carrying
 * neither status nor URL).
 */
export function resolveBcfBaseUrl<T>(
  input: string,
  probe: (baseUrl: string) => Promise<T>,
): Promise<T> {
  return resolveApiBaseUrl(bcfBaseUrlCandidates(input), probe);
}

/**
 * Find the BCF service behind a user-entered address: for each candidate
 * base URL, negotiate the version (unless one is given) and fetch that
 * version's `/auth` discovery document.
 */
export function discoverBcfService(
  options: DiscoverBcfServiceOptions,
): Promise<BcfServiceDiscovery> {
  // A blank version names none: negotiate rather than speak it.
  const given = givenBcfVersion(options.version);
  let candidates = bcfBaseUrlCandidates(options.baseUrl);
  // A given 3.0 reads /auth from the Foundation API at the server base, which
  // answers alike for every candidate and so cannot tell them apart: a
  // pathless address then means the conventional /bcf mount.
  if (given === '3.0' && candidates.length > 1) {
    candidates = candidates.filter((candidate) => bcfServerRoot(candidate) !== undefined);
  }
  return resolveApiBaseUrl(candidates, async (baseUrl) => {
    const version = given ?? (await negotiateBcfVersion({ baseUrl, fetchFn: options.fetchFn }));
    const client = new BcfApiClient({ baseUrl, version, fetchFn: options.fetchFn });
    return { baseUrl, version, authInfo: await client.getAuthInfo() };
  });
}

/** A user-entered address resolved without credentials; see {@link resolveBcfService}. */
export interface BcfServiceResolution {
  baseUrl: string;
  /** The version discovery settled on when resolving took discovery (an ambiguous address), else the given one. */
  version?: string;
}

/**
 * Resolve a user-entered address to its BCF service WITHOUT sending
 * credentials, for callers holding a token or password: probing with the
 * secret itself would send it to a candidate not yet known to be a BCF
 * service. An unambiguous address resolves with no request at all, keeping
 * only a version the caller gave; an ambiguous one runs
 * {@link discoverBcfService} and keeps the version it negotiated, so the
 * caller need not negotiate a second time.
 */
export async function resolveBcfService(options: DiscoverBcfServiceOptions): Promise<BcfServiceResolution> {
  const candidates = bcfBaseUrlCandidates(options.baseUrl);
  if (candidates.length === 1) {
    const version = givenBcfVersion(options.version);
    return version === undefined ? { baseUrl: candidates[0] } : { baseUrl: candidates[0], version };
  }
  const { baseUrl, version } = await discoverBcfService(options);
  return { baseUrl, version };
}

/**
 * {@link resolveBcfService}'s base URL alone.
 * @deprecated Use {@link resolveBcfService}, which also keeps the negotiated version.
 */
export async function resolveBcfServiceBaseUrl(options: DiscoverBcfServiceOptions): Promise<string> {
  return (await resolveBcfService(options)).baseUrl;
}
