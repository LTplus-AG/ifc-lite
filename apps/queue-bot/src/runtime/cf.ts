/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The slices of the Cloudflare runtime the queue bot uses, as structural
 * interfaces. Production passes the real objects (`cf-compat.ts` proves at
 * compile time that `@cloudflare/workers-types` satisfies each one); tests pass
 * in-memory doubles. Nothing here imports Cloudflare code.
 */

export interface DoStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Several keys in one call; Cloudflare applies a multi-key put atomically. */
  put<T>(entries: Record<string, T>): Promise<void>;
  delete(key: string): Promise<boolean>;
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
}

export interface DoState {
  readonly storage: DoStorage;
  /** Holds the object's input gate while `fn` runs (used once, at construction). */
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
}

export interface D1Like {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

export interface DoStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface DoNamespace {
  idFromName(name: string): unknown;
  get(id: never): DoStub;
}

/**
 * Worker bindings and configuration. Names of secrets only; values are set
 * with `wrangler secret put` and never logged.
 */
export interface Env {
  QUEUE_DO: DoNamespace;
  TELEMETRY_DB?: D1Like;

  /** `owner/name` of the managed repository. */
  GITHUB_REPOSITORY: string;
  GITHUB_APP_ID: string;
  GITHUB_INSTALLATION_ID: string;
  /** GitHub App bot login (with or without `[bot]`), used to verify bot-originated hold events (#13786). */
  GITHUB_BOT_LOGIN?: string;
  /** `"true"` lets the Worker report `grokManagerEnabled: true`; anything else halts Grok. */
  GROK_MANAGER_ENABLED?: string;
  /** Requests one tick may send (default 150). */
  REQUEST_BUDGET?: string;
  /**
   * Comma-separated queue label names (mirror of `.github/queue-bot.yml`
   * `labels`) for the webhook filter; unset means `queue`, `queue:*`, `grok-bot:*`.
   */
  WEBHOOK_LABELS?: string;

  // Secrets (by name):
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  /** For the Grok relay (D-7); unused until it lands. */
  GROK_RELAY_TOKEN?: string;
  /** Comma-separated `name:token` pairs for `/control`. A name starting with `grok` is Grok Bot. */
  CONTROL_TOKENS?: string;
}

/** The Durable Object instance that runs the queue. One per Worker environment. */
export const QUEUE_OBJECT_NAME = 'queue:main';
