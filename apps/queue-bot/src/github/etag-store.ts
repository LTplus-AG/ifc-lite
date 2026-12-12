/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conditional-GET cache. A 304 costs no primary rate limit, so every
 * repeated read in a tick loop should go through it. The interface is small
 * so the Durable Object can back it with its own storage later.
 */

export interface EtagEntry {
  etag: string;
  status: number;
  data: unknown;
  /** The 200's `Link` header, restored on a 304 that omits it so pagination is not lost (#13196). */
  link?: string;
}

export interface EtagStore {
  get(key: string): EtagEntry | undefined;
  set(key: string, entry: EtagEntry): void;
  delete(key: string): void;
}

/** In-memory LRU store, bounded by entry count. */
export class MemoryEtagStore implements EtagStore {
  private readonly entries = new Map<string, EtagEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new Error('maxEntries must be a positive integer');
    this.maxEntries = maxEntries;
  }

  get(key: string): EtagEntry | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      // Refresh recency.
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  set(key: string, entry: EtagEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }
}
