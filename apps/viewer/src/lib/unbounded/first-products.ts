/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drops products whose number an earlier one in the file has (#14796).
 *
 * A file should use each number once. When it does not, the mesher takes the first record, so a tile of a later one
 * would show the first again, in the wrong place.
 */

const PAGE_BITS = 16;
const PAGE_WORDS = 2 ** (PAGE_BITS - 5);
/** 64 MiB in pages of 8 KiB, enough for 537 million consecutive numbers. */
const MAX_PAGES = 8192;

export class FirstProducts {
  /** One bit for each number seen, in pages by the upper half of the number. */
  private readonly pages = new Map<number, Uint32Array>();

  constructor(private maxPages = MAX_PAGES, private readonly newPage = () => new Uint32Array(PAGE_WORDS)) {}

  /** The rows with a number seen for the first time. Beyond the limit it cannot be told, and every row counts. */
  rows(ids: Uint32Array): number[] {
    const rows: number[] = [];
    for (let row = 0; row < ids.length; row++) {
      const id = ids[row]!, key = id >>> PAGE_BITS;
      let page = this.pages.get(key);
      if (!page && this.pages.size < this.maxPages) page = this.addPage(key);
      if (page) {
        const word = (id >>> 5) & (PAGE_WORDS - 1), bit = 1 << (id & 31);
        if (page[word]! & bit) continue;
        page[word]! |= bit;
      }
      rows.push(row);
    }
    return rows;
  }

  private addPage(key: number): Uint32Array | undefined {
    try {
      const page = this.newPage();
      this.pages.set(key, page);
      return page;
    } catch {
      // swallow-ok: without memory for more, the limit is what there is. A number shown twice is no reason to end the scan.
      this.maxPages = this.pages.size;
      return undefined;
    }
  }
}
