/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

interface Entry {
  pages: Uint8Array[];
  bytes: number;
  readOn: number;
}

/** Session-only LRU for complete or deterministically capped response groups from live French feeds. */
export class FranceResponseCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;

  constructor(private readonly maxEntries: number, private readonly maxBytes: number,
    private readonly ttlMs = 5 * 60_000) {}

  private forget(key: string, entry: Entry) {
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }

  read(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.forget(key, entry);
    if (Date.now() - entry.readOn >= this.ttlMs) return undefined;
    this.entries.set(key, entry);
    this.bytes += entry.bytes;
    return entry;
  }

  write(key: string, pages: Uint8Array[], readOn: number) {
    const bytes = pages.reduce((total, page) => total + page.byteLength, 0);
    if (bytes > this.maxBytes) return;
    const old = this.entries.get(key);
    if (old) this.forget(key, old);
    for (const [oldKey, entry] of this.entries) {
      if (this.bytes + bytes <= this.maxBytes && this.entries.size < this.maxEntries) break;
      this.forget(oldKey, entry);
    }
    this.entries.set(key, { pages, bytes, readOn });
    this.bytes += bytes;
  }
}
