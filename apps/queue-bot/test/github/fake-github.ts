/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scripted GitHub for tests: an injectable `fetch` that answers from
 * hand-built fixtures and records every request. Each route holds a queue of
 * responses consumed in order; the last one repeats. An unmatched request
 * fails the test loudly.
 */

import { GitHubClient, type GitHubClientOptions } from '../../src/github/client.js';

export interface RecordedRequest {
  method: string;
  path: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Responder = FakeResponse | ((req: RecordedRequest) => FakeResponse) | Error;

interface Route {
  method: string;
  path: string | RegExp;
  responses: Responder[];
  hits: number;
}

export const TOKEN = 'ghs_test_installation_token_0000';

export class FakeGitHub {
  readonly requests: RecordedRequest[] = [];
  private readonly routes: Route[] = [];

  on(method: string, path: string | RegExp, ...responses: Responder[]): this {
    if (responses.length === 0) throw new Error('a route needs at least one response');
    this.routes.push({ method, path, responses, hits: 0 });
    return this;
  }

  /** Requests other than installation-token exchanges. */
  get apiRequests(): RecordedRequest[] {
    return this.requests.filter((r) => !r.path.endsWith('/access_tokens'));
  }

  calls(method: string, path: string | RegExp): RecordedRequest[] {
    return this.requests.filter((r) => r.method === method && matches(path, r.path));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const req: RecordedRequest = { method, path: parsed.pathname, url, headers, body };
    this.requests.push(req);

    const route = this.routes.find((r) => r.method === method && matches(r.path, parsed.pathname));
    if (!route) throw new Error(`FakeGitHub: no route for ${method} ${parsed.pathname}`);
    const responder = route.responses[Math.min(route.hits, route.responses.length - 1)];
    route.hits++;
    if (responder instanceof Error) throw responder;
    const res = typeof responder === 'function' ? responder(req) : responder;
    // A string body is sent as plain text (job logs); anything else as JSON.
    const raw = typeof res.body === 'string';
    const text = res.body === undefined ? null : raw ? (res.body as string) : JSON.stringify(res.body);
    return new Response(res.status === 204 || res.status === 304 || (res.status >= 300 && res.status < 400) ? null : text, {
      status: res.status,
      headers: { 'content-type': raw ? 'text/plain' : 'application/json', ...res.headers },
    });
  };
}

function matches(pattern: string | RegExp, path: string): boolean {
  return typeof pattern === 'string' ? pattern === path : pattern.test(path);
}

export interface Harness {
  gh: FakeGitHub;
  client: GitHubClient;
  clock: { now: number };
  sleeps: number[];
}

/** A client in static-token mode over a fresh fake, with a manual clock and recorded sleeps. */
export function harness(options: Partial<GitHubClientOptions> = {}): Harness {
  const gh = new FakeGitHub();
  const clock = { now: Date.parse('2026-12-01T12:00:00Z') };
  const sleeps: number[] = [];
  const client = new GitHubClient({
    auth: { kind: 'token', token: TOKEN },
    fetch: gh.fetch,
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.now += ms;
    },
    ...options,
  });
  return { gh, client, clock, sleeps };
}

export const REPO = { owner: 'acme', repo: 'widgets' };
export const API = `/repos/${REPO.owner}/${REPO.repo}`;

/** A 40-hex sha that is easy to read in failures: sha('base') -> 'base' padded with 0. */
export function sha(label: string): string {
  const hex = Array.from(label)
    .map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('');
  return hex.padEnd(40, '0').slice(0, 40);
}
