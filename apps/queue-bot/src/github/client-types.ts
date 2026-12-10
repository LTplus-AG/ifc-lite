/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The public types of `GitHubClient` (client.ts). */

import type { EtagStore } from './etag-store.js';

export type GitHubAuth =
  | { kind: 'app'; appId: string; privateKeyPem: string; installationId: number }
  /** A ready token (fallback host, dev harness). Never refreshed. */
  | { kind: 'token'; token: string };

export type ClientEvent =
  | { type: 'token-refreshed'; expiresAt: number }
  | { type: 'rate-limit-wait'; kind: 'primary' | 'secondary'; waitMs: number; method: string; path: string }
  | { type: 'retry'; reason: string; attempt: number; method: string; path: string };

export interface GitHubClientOptions {
  auth: GitHubAuth;
  fetch?: typeof fetch;
  apiBase?: string;
  userAgent?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  etagStore?: EtagStore;
  /** Requests allowed per tick (default 200). Reset with `beginTick`. */
  requestBudget?: number;
  /** Longest single rate-limit wait the client will sleep through (default 60 s). */
  maxRateLimitWaitMs?: number;
  /** Attempts beyond the first, for retryable failures (default 3). */
  maxRetries?: number;
  onEvent?: (event: ClientEvent) => void;
}

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** GET only: use the ETag store (default true). */
  cache?: boolean;
  /** false: send at most once, surface every failure (merges). Default true. */
  retry?: boolean;
  accept?: string;
}

export interface GitHubResponse<T> {
  status: number;
  data: T;
  headers: Headers;
  /** The body came from the ETag store after a 304. */
  notModified: boolean;
}

export interface ClientStats {
  sent: number;
  notModified: number;
  tokenRequests: number;
  rateLimitWaits: number;
}
