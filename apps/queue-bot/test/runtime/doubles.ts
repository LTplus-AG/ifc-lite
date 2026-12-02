/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** In-memory doubles for the Cloudflare runtime: DO storage (with crash injection), D1, a queue. */

import type { D1Like, D1Statement, DoState, DoStorage, QueueProducer } from '../../src/runtime/cf.js';

export class CrashError extends Error {
  constructor() {
    super('simulated crash: the Worker was evicted');
    this.name = 'CrashError';
  }
}

/**
 * Durable Object storage over a Map, cloning values like the real store does.
 * `crashOnPut(n)` makes the n-th following `put` throw before writing, which
 * is what a redeploy or eviction mid-tick looks like to the next instance.
 */
export class MemoryStorage implements DoStorage {
  readonly data = new Map<string, unknown>();
  alarm: number | null = null;
  puts = 0;
  private crashAt: number | null = null;

  crashOnPut(nth: number): void {
    this.crashAt = this.puts + nth;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }

  async put<T>(entries: Record<string, T>): Promise<void> {
    this.puts++;
    if (this.crashAt !== null && this.puts >= this.crashAt) {
      this.crashAt = null;
      throw new CrashError();
    }
    for (const [k, v] of Object.entries(entries)) this.data.set(k, structuredClone(v));
  }

  async delete(key: string): Promise<boolean> {
    return this.data.delete(key);
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }

  async setAlarm(at: number): Promise<void> {
    this.alarm = at;
  }
}

export function doState(storage: MemoryStorage): DoState & { ready: Promise<unknown> } {
  let ready: Promise<unknown> = Promise.resolve();
  return {
    storage,
    blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      const p = fn();
      ready = p;
      return p;
    },
    get ready() {
      return ready;
    },
  };
}

export interface RecordedSql {
  sql: string;
  values: unknown[];
}

/** Records statements; optionally forwards them to a real SQLite database. */
export class RecordingD1 implements D1Like {
  readonly executed: RecordedSql[] = [];
  constructor(private readonly exec?: (sql: string, values: unknown[]) => void) {}

  prepare(sql: string): D1Statement {
    const values: unknown[] = [];
    const stmt: D1Statement = {
      bind: (...v: unknown[]) => {
        values.push(...v);
        return stmt;
      },
      run: async () => {
        this.run(sql, values);
        return {};
      },
    };
    (stmt as D1Statement & { sql: string; values: unknown[] }).sql = sql;
    (stmt as D1Statement & { sql: string; values: unknown[] }).values = values;
    return stmt;
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    for (const s of statements) {
      const r = s as D1Statement & { sql: string; values: unknown[] };
      this.run(r.sql, r.values);
    }
    return statements.map(() => ({}));
  }

  private run(sql: string, values: unknown[]): void {
    this.executed.push({ sql, values });
    this.exec?.(sql, values);
  }
}

export class MemoryQueue<T> implements QueueProducer<T> {
  readonly sent: T[] = [];
  async send(body: T): Promise<void> {
    this.sent.push(body);
  }
}
