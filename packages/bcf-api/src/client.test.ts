/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  FoundationApiClient,
  FoundationApiError,
  normalizeApiBaseUrl,
} from '@ifc-lite/opencde-foundation';
import { describe, expect, it } from 'vitest';
import { BcfApiClient, normalizeBcfBaseUrl } from './client.js';
import { BcfApiError, BcfAuthenticationError } from './errors.js';
import type { BcfApiVersion, FetchLike } from './types.js';

interface RecordedRequest {
  url: string;
  init?: RequestInit;
}

function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): { fetchFn: FetchLike; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    requests.push({ url, init });
    return handler(url, init);
  };
  return { fetchFn, requests };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('bcf-api builds on @ifc-lite/opencde-foundation, not a parallel copy of it', () => {
  it('re-exports the Foundation API error and base-URL classes/functions by identity', () => {
    // These are the SAME class/function objects, not lookalikes: a fork back
    // to bcf-api-local implementations would keep every other test in this
    // file green while failing only these identity checks.
    expect(normalizeBcfBaseUrl).toBe(normalizeApiBaseUrl);
    // The error classes are Foundation subclasses, so every BCF error is a
    // Foundation error too.
    expect(new BcfApiError('x', { status: 500, url: 'https://host' })).toBeInstanceOf(FoundationApiError);
  });

  it('keeps the historical error names for directly constructed BCF errors too (#5438 review)', () => {
    const apiError = new BcfApiError('x', { status: 500, url: 'https://host' });
    expect(apiError.name).toBe('BcfApiError');
    const authError = new BcfAuthenticationError('y', { status: 400, url: 'https://host/token', errorCode: 'invalid_grant' });
    expect(authError.name).toBe('BcfAuthenticationError');
    expect(authError.errorCode).toBe('invalid_grant');
    // As before the Foundation extraction, an authentication error is a BcfApiError.
    expect(authError).toBeInstanceOf(BcfApiError);
    expect(new FoundationApiError('z', { status: 500, url: 'https://host' })).not.toBeInstanceOf(BcfApiError);
  });

  it('BcfApiClient is a FoundationApiClient carrying BCF resource methods', () => {
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn: async () => new Response('{}') });
    expect(client).toBeInstanceOf(FoundationApiClient);
  });
});

describe('normalizeBcfBaseUrl', () => {
  it('strips trailing slashes and pasted version segments', () => {
    expect(normalizeBcfBaseUrl('https://host/bcf')).toBe('https://host/bcf');
    expect(normalizeBcfBaseUrl('https://host/bcf/')).toBe('https://host/bcf');
    expect(normalizeBcfBaseUrl('https://host/bcf/2.1')).toBe('https://host/bcf');
    expect(normalizeBcfBaseUrl('https://host/bcf/3.0/')).toBe('https://host/bcf');
    expect(normalizeBcfBaseUrl('  https://host/bcf  ')).toBe('https://host/bcf');
  });

  it('keeps URLs whose last segment is not a version number', () => {
    expect(normalizeBcfBaseUrl('https://host/api/v1')).toBe('https://host/api/v1');
  });

  it('drops a query or fragment, which is never part of a base path', () => {
    expect(normalizeBcfBaseUrl('https://host/bcf?tenant=a')).toBe('https://host/bcf');
    expect(normalizeBcfBaseUrl('https://host/#/projects')).toBe('https://host');
    expect(normalizeBcfBaseUrl('https://host/bcf/2.1?x=1#y')).toBe('https://host/bcf');
  });

  it('leaves an address it cannot parse to the request that reports it', () => {
    expect(normalizeBcfBaseUrl('not a url/')).toBe('not a url');
  });
});

describe('BcfApiClient URL construction', () => {
  it('serves /versions beside the version segment, everything else under it', async () => {
    const { fetchFn, requests } = mockFetch((url) =>
      url.endsWith('/versions')
        ? jsonResponse({ versions: [{ version_id: '2.1' }] })
        : jsonResponse([]),
    );
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf/', fetchFn });
    // Typed as BcfApiVersion[], as before the Foundation extraction: an entry
    // with no `api_id` is a valid BCF /versions entry (#5438 review).
    const versions: BcfApiVersion[] = await client.getVersions();
    expect(versions).toEqual([{ version_id: '2.1' }]);
    // A caller's override (or mock) returning plain BCF entries must still
    // type-check; with the inherited FoundationVersion[] it did not.
    class FixedVersions extends BcfApiClient {
      override async getVersions(): Promise<BcfApiVersion[]> {
        return [{ version_id: '3.0' }];
      }
    }
    expect(await new FixedVersions({ baseUrl: 'https://host/bcf', fetchFn }).getVersions()).toEqual([{ version_id: '3.0' }]);
    await client.getProjects();
    expect(requests[0].url).toBe('https://host/bcf/versions');
    expect(requests[1].url).toBe('https://host/bcf/2.1/projects');
  });

  it('encodes OData topic query options as $-prefixed params', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse([]));
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    await client.getTopics('p1', { top: 50, skip: 100, filter: "topic_status eq 'Open'" });
    const url = new URL(requests[0].url);
    expect(url.pathname).toBe('/bcf/2.1/projects/p1/topics');
    expect(url.searchParams.get('$top')).toBe('50');
    expect(url.searchParams.get('$skip')).toBe('100');
    expect(url.searchParams.get('$filter')).toBe("topic_status eq 'Open'");
    expect(url.searchParams.has('$orderby')).toBe(false);
  });

  it('URL-encodes project and topic identifiers', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse([]));
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    await client.getComments('a b', 'c/d');
    expect(requests[0].url).toBe('https://host/bcf/2.1/projects/a%20b/topics/c%2Fd/comments');
  });
});

describe('BcfApiClient auth handling', () => {
  it('attaches the Bearer token from the async provider', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse([]));
    const client = new BcfApiClient({
      baseUrl: 'https://host/bcf',
      fetchFn,
      getAccessToken: async () => 'tok-123',
    });
    await client.getProjects();
    expect(new Headers(requests[0].init?.headers).get('Authorization')).toBe('Bearer tok-123');
  });

  it('sends no Authorization header when the provider yields undefined', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse([]));
    const client = new BcfApiClient({
      baseUrl: 'https://host/bcf',
      fetchFn,
      getAccessToken: () => undefined,
    });
    await client.getVersions();
    expect(new Headers(requests[0].init?.headers).get('Authorization')).toBeNull();
  });

  it('surfaces 401 as an isAuthError BcfApiError with the server message', async () => {
    const { fetchFn } = mockFetch(() => jsonResponse({ message: 'Not authenticated' }, 401));
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    const error = await client.getProjects().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BcfApiError);
    const apiError = error as BcfApiError;
    expect(apiError.status).toBe(401);
    expect(apiError.isAuthError).toBe(true);
    expect(apiError.message).toBe('Not authenticated');
    // The historical name, not the Foundation class's default: callers
    // serialize and dispatch on `name` (#5438 review).
    expect(apiError.name).toBe('BcfApiError');
  });

  it('reports non-JSON error bodies by status line and request URL', async () => {
    const { fetchFn } = mockFetch(
      () => new Response('<html>gateway timeout</html>', { status: 504 }),
    );
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    const error = await client.getProjects().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BcfApiError);
    expect((error as BcfApiError).message).toBe(
      'BCF request failed (HTTP 504) at https://host/bcf/2.1/projects',
    );
  });
});

describe('BcfApiClient bodies and binary responses', () => {
  it('POSTs comments as JSON with Content-Type', async () => {
    const { fetchFn, requests } = mockFetch(() =>
      jsonResponse({ guid: 'c1', comment: 'hello' }),
    );
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    const created = await client.createComment('p1', 't1', { comment: 'hello' });
    expect(created.guid).toBe('c1');
    expect(requests[0].init?.method).toBe('POST');
    expect(new Headers(requests[0].init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ comment: 'hello' });
  });

  it('returns the snapshot as a Blob with its content type', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const { fetchFn, requests } = mockFetch(
      () => new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    const blob = await client.getViewpointSnapshot('p1', 't1', 'v1');
    expect(requests[0].url).toBe(
      'https://host/bcf/2.1/projects/p1/topics/t1/viewpoints/v1/snapshot',
    );
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(4);
  });
});

describe('write request controls (#6896)', () => {
  it('passes the caller signal and headers to the write request without dropping the body', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse({ guid: 'server-guid', title: 'T' }, 201));
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    const controller = new AbortController();
    await client.createTopic('p1', { title: 'T' }, { signal: controller.signal, headers: { 'X-Correlation': 'c1' } });
    const init = requests[0].init;
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ title: 'T' });
    expect(new Headers(init?.headers).get('X-Correlation')).toBe('c1');
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
  });
});

describe('BcfApiClient on BCF API 3.0', () => {
  const user = { id: 'architect@example.com', name: 'Architect' };
  const auth = { oauth2_token_url: 'https://host/oauth/token', supported_oauth2_flows: [] };

  it('keeps resources under /bcf/3.0 and asks the Foundation API for /auth and /current-user', async () => {
    const { fetchFn, requests } = mockFetch((url) => {
      const { pathname } = new URL(url);
      if (pathname === '/foundation/versions') return jsonResponse({ versions: [{ api_id: 'foundation', version_id: '1.1' }] });
      if (pathname === '/foundation/1.1/current-user') return jsonResponse(user);
      if (pathname === '/foundation/1.1/auth') return jsonResponse(auth);
      return jsonResponse([]);
    });
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn, getAccessToken: () => 'tok' });
    expect(await client.getCurrentUser()).toEqual(user);
    expect(await client.getAuthInfo()).toEqual(auth);
    await client.getProjects();
    // The Foundation listing is read once and reused.
    expect(requests.map((request) => request.url)).toEqual([
      'https://host/foundation/versions',
      'https://host/foundation/1.1/current-user',
      'https://host/foundation/1.1/auth',
      'https://host/bcf/3.0/projects',
    ]);
    // The listing is public and read without the token; the identity request carries it.
    expect(new Headers(requests[0].init?.headers).get('Authorization')).toBeNull();
    expect(new Headers(requests[1].init?.headers).get('Authorization')).toBe('Bearer tok');
  });

  it('uses /foundation/1.0 when the server has no Foundation listing, and asks again next time', async () => {
    const { fetchFn, requests } = mockFetch((url) =>
      new URL(url).pathname === '/foundation/1.0/current-user' ? jsonResponse(user) : jsonResponse({}, 404),
    );
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn });
    await client.getCurrentUser();
    await client.getCurrentUser();
    expect(requests.map((request) => request.url)).toEqual([
      'https://host/foundation/versions',
      'https://host/foundation/1.0/current-user',
      'https://host/foundation/versions',
      'https://host/foundation/1.0/current-user',
    ]);
  });

  it('follows a relocated Foundation api_base_url on the same origin or over https only', async () => {
    const listing = (apiBaseUrl: string) => mockFetch((url) =>
      new URL(url).pathname === '/foundation/versions'
        ? jsonResponse({ versions: [{ api_id: 'foundation', version_id: '1.0', api_base_url: apiBaseUrl }] })
        : jsonResponse(user),
    );
    const sameOrigin = listing('https://host/cde/foundation/1.0/');
    await new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn: sameOrigin.fetchFn }).getCurrentUser();
    expect(sameOrigin.requests[1].url).toBe('https://host/cde/foundation/1.0/current-user');
    // The bearer token must not follow a listing to plain http on another host.
    const elsewhere = listing('http://identity.example/foundation/1.0');
    await new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn: elsewhere.fetchFn }).getCurrentUser();
    expect(elsewhere.requests[1].url).toBe('https://host/foundation/1.0/current-user');
  });

  it('reads the origin Foundation API when none sits beside a relocated /bcf (CodeRabbit, local)', async () => {
    const { fetchFn, requests } = mockFetch((url) => {
      const { pathname } = new URL(url);
      if (pathname === '/foundation/versions') return jsonResponse({ versions: [{ api_id: 'foundation', version_id: '1.0' }] });
      if (pathname === '/foundation/1.0/current-user') return jsonResponse(user);
      return jsonResponse({}, 404);
    });
    await new BcfApiClient({ baseUrl: 'https://host/somepath/bcf', version: '3.0', fetchFn }).getCurrentUser();
    expect(requests.map((request) => request.url)).toEqual([
      'https://host/somepath/foundation/versions',
      'https://host/foundation/versions',
      'https://host/foundation/1.0/current-user',
    ]);
  });

  it('reads the Foundation API at the origin when the base does not end in /bcf', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse(user));
    await new BcfApiClient({ baseUrl: 'https://host/api/v1', version: '3.0', fetchFn }).getCurrentUser();
    expect(requests[0].url).toBe('https://host/foundation/versions');
  });

  it('speaks a blank version as the default rather than building an empty segment (review #12098)', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse([]));
    await new BcfApiClient({ baseUrl: 'https://host/bcf', version: ' ', fetchFn }).getProjects();
    expect(requests[0].url).toBe('https://host/bcf/2.1/projects');
  });

  it('keeps /auth and /current-user under the version segment on 2.1', async () => {
    const { fetchFn, requests } = mockFetch(() => jsonResponse(user));
    const client = new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn });
    await client.getAuthInfo();
    await client.getCurrentUser();
    expect(requests.map((request) => request.url)).toEqual([
      'https://host/bcf/2.1/auth',
      'https://host/bcf/2.1/current-user',
    ]);
  });
});

describe('BcfApiClient.getExtensions', () => {
  it("returns 3.0's `users` under 2.1's `user_id_type` too, and the reverse", async () => {
    const v3 = mockFetch(() => jsonResponse({ topic_type: ['Issue'], users: ['a@example.com'] }));
    const fromV3 = await new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn: v3.fetchFn }).getExtensions('p1');
    expect(fromV3).toEqual({ topic_type: ['Issue'], users: ['a@example.com'], user_id_type: ['a@example.com'] });
    expect(v3.requests[0].url).toBe('https://host/bcf/3.0/projects/p1/extensions');
    const v21 = mockFetch(() => jsonResponse({ user_id_type: ['b@example.com'] }));
    const fromV21 = await new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn: v21.fetchFn }).getExtensions('p1');
    expect(fromV21).toEqual({ users: ['b@example.com'], user_id_type: ['b@example.com'] });
  });

  it("prefers the version's own name when a server sends both", async () => {
    const both = { users: [], user_id_type: ['legacy@example.com'] };
    const v3 = mockFetch(() => jsonResponse(both));
    expect((await new BcfApiClient({ baseUrl: 'https://host/bcf', version: '3.0', fetchFn: v3.fetchFn }).getExtensions('p1')).user_id_type).toEqual([]);
    const v21 = mockFetch(() => jsonResponse(both));
    expect((await new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn: v21.fetchFn }).getExtensions('p1')).users).toEqual(['legacy@example.com']);
  });

  it('leaves extensions that name no users as the server sent them', async () => {
    const { fetchFn } = mockFetch(() => jsonResponse({ topic_type: ['Issue'] }));
    expect(await new BcfApiClient({ baseUrl: 'https://host/bcf', fetchFn }).getExtensions('p1')).toEqual({ topic_type: ['Issue'] });
  });
});
