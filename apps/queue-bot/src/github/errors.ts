/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Error types raised by the GitHub client. Messages carry the method, the
 * request path and GitHub's own error text, never a token, a JWT or a key.
 */

/** A non-2xx response that the client did not (or must not) retry. */
export class GitHubApiError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  /** GitHub's `message` field, when the body was JSON. */
  readonly githubMessage: string | undefined;
  /** Parsed JSON body, when there was one. */
  readonly body: unknown;

  constructor(init: { status: number; method: string; path: string; githubMessage?: string; body?: unknown }) {
    const detail = init.githubMessage ? `: ${init.githubMessage}` : '';
    super(`GitHub ${init.method} ${init.path} failed with ${init.status}${detail}`);
    this.name = 'GitHubApiError';
    this.status = init.status;
    this.method = init.method;
    this.path = init.path;
    this.githubMessage = init.githubMessage;
    this.body = init.body;
  }
}

/** A rate limit whose wait exceeds what one tick may spend, or a request sent with `retry: false`. */
export class RateLimitError extends Error {
  readonly kind: 'primary' | 'secondary';
  /** Milliseconds until GitHub says the request may be sent again. */
  readonly retryAfterMs: number;
  readonly method: string;
  readonly path: string;

  constructor(init: { kind: 'primary' | 'secondary'; retryAfterMs: number; method: string; path: string }) {
    super(`GitHub ${init.kind} rate limit on ${init.method} ${init.path}; retry in ${Math.ceil(init.retryAfterMs / 1000)} s`);
    this.name = 'RateLimitError';
    this.kind = init.kind;
    this.retryAfterMs = init.retryAfterMs;
    this.method = init.method;
    this.path = init.path;
  }
}

/** The per-tick request budget is spent; the request was not sent. */
export class BudgetExceededError extends Error {
  readonly budget: number;

  constructor(budget: number, method: string, path: string) {
    super(`GitHub request budget of ${budget} for this tick is spent; not sending ${method} ${path}`);
    this.name = 'BudgetExceededError';
    this.budget = budget;
  }
}

/** A GraphQL response that carried `errors`. */
export class GitHubGraphQLError extends Error {
  readonly errors: ReadonlyArray<{ message: string; type?: string; path?: ReadonlyArray<string | number> }>;
  readonly data: unknown;

  constructor(errors: GitHubGraphQLError['errors'], data: unknown) {
    super(`GitHub GraphQL error: ${errors.map((e) => e.message).join('; ')}`);
    this.name = 'GitHubGraphQLError';
    this.errors = errors;
    this.data = data;
  }
}

/** The request may or may not have reached GitHub (network failure, timeout). */
export class GitHubTransportError extends Error {
  readonly method: string;
  readonly path: string;

  constructor(method: string, path: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`GitHub ${method} ${path} did not complete: ${reason}`);
    this.name = 'GitHubTransportError';
    this.method = method;
    this.path = path;
  }
}

/** True when `error` failed while fetching an App installation token before the intended API call was sent (#13786). */
export function isTokenAcquisitionError(error: unknown): boolean {
  return (
    (error instanceof GitHubApiError || error instanceof GitHubTransportError) &&
    /^\/app\/installations\/[^/]+\/access_tokens$/.test(error.path)
  );
}
