/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads single records of a file whose index is known. Neighbours come together, so a page of the file serves many. */
import type { Records } from './scan.js';

const PAGE = 1 << 17;
const PAGES = 64;
/** No record is read further than this unless asked. Point lists run to many megabytes. */
const USUAL = 1 << 16;

const exact = new TextDecoder('utf-8', { fatal: true });
const loose = new TextDecoder('latin1');

function decode(bytes: Uint8Array): string {
  try {
    return exact.decode(bytes);
  } catch {
    // Not UTF-8, so one byte is one character. Old programs write names like that.
    return loose.decode(bytes);
  }
}

export class Shelf {
  private readonly pages = new Map<number, Promise<Uint8Array>>();

  constructor(private readonly file: Blob, private readonly records: Records) {}

  private page(n: number): Promise<Uint8Array> {
    let page = this.pages.get(n);
    if (page) this.pages.delete(n);
    else page = this.file.slice(n * PAGE, (n + 1) * PAGE).arrayBuffer().then((buffer) => new Uint8Array(buffer));
    // The one used last goes to the end; the one at the front was not wanted for longest.
    this.pages.set(n, page);
    if (this.pages.size > PAGES) this.pages.delete(this.pages.keys().next().value ?? n);
    return page;
  }

  async bytes(from: number, length: number): Promise<Uint8Array> {
    if (length > PAGE * 4) return new Uint8Array(await this.file.slice(from, from + length).arrayBuffer());
    const [first, last] = [Math.floor(from / PAGE), Math.floor((from + length - 1) / PAGE)];
    const out = new Uint8Array(length);
    for (let n = first; n <= last; n += 1) {
      const page = await this.page(n);
      const skip = Math.max(0, from - n * PAGE);
      out.set(page.subarray(skip, skip + length - Math.max(0, n * PAGE - from)), Math.max(0, n * PAGE - from));
    }
    return out;
  }

  /** A record as written, on one line. */
  async line(row: number, most = USUAL): Promise<string> {
    const { offsets, lengths } = this.records;
    return decode(await this.bytes(offsets[row], Math.min(lengths[row], most))).replace(/\s*[\r\n]+\s*/g, '');
  }
}
