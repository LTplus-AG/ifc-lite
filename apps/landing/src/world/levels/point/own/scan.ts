/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finds every record of a STEP file, one slice at a time. It keeps where each record is, not what it says: 18 to 22
 * bytes a record, so a file of several hundred megabytes fits. The records are read again when they are needed.
 */

/** Something the visitor should read as it is. */
export class Refusal extends Error {}

const enum In { Gap, Word, Id, Name, Body, Quote, Comment }

const HASH = 35;
const QUOTE = 39;
const OPEN = 40;
const STAR = 42;
const SLASH = 47;
const SEMICOLON = 59;
const EQUALS = 61;
const NEWLINE = 10;
/** Longest word of the header kept, and longest entity name. */
const WORDS = 4096;
const NAME = 80;

export interface Records {
  count: number;
  ids: Uint32Array;
  offsets: Float64Array | Uint32Array;
  lengths: Uint32Array;
  types: Uint16Array;
  /** Entity names in the order the file first uses them. */
  typeNames: string[];
}

const grown = <T extends Uint32Array | Float64Array | Uint16Array>(from: T, into: T): T => {
  into.set(from);
  return into;
};

export class Scanner {
  /** The header, as far as it is worth keeping. */
  header = '';
  /** Whether the closing words of the file were seen. */
  complete = false;
  /** Records that end before they should. */
  broken = 0;
  count = 0;
  private ids = new Uint32Array(1 << 16);
  private offsets: Float64Array | Uint32Array;
  private lengths = new Uint32Array(1 << 16);
  private types = new Uint16Array(1 << 16);
  private readonly typeNames: string[] = [];
  private readonly known = new Map<number, number>();
  private state = In.Gap;
  /** State to go back to after a comment. */
  private back = In.Gap;
  private before = 0;
  private id = 0;
  private start = 0;
  private type = 0;
  private hash = 0;
  private readonly name = new Uint8Array(NAME);
  private nameLength = 0;
  private word = '';

  constructor(private readonly size: number) {
    this.offsets = this.wide(1 << 16);
  }

  private wide(length: number): Float64Array | Uint32Array {
    return this.size > 0xffffffff ? new Float64Array(length) : new Uint32Array(length);
  }

  /** `at` is where the slice begins in the file. Slices come in order and without gaps. */
  feed(bytes: Uint8Array, at: number): void {
    let { state, before } = this;
    const end = bytes.length;
    for (let i = 0; i < end; i += 1) {
      const c = bytes[i];
      if (state === In.Body) {
        // The hot loop: nearly the whole file is inside a record.
        if (c === SEMICOLON) {
          this.add(at + i + 1);
          state = In.Gap;
        } else if (c === QUOTE) state = In.Quote;
        else if (c === STAR && before === SLASH) {
          this.back = state;
          state = In.Comment;
        }
      } else if (state === In.Quote) {
        if (c === QUOTE) state = In.Body;
        else if (c === HASH && before === NEWLINE) {
          // A text that never ends would swallow the rest of the file. The next line starts afresh.
          this.broken += 1;
          this.begin(at + i);
          state = In.Id;
        }
      } else if (state === In.Id) {
        if (c >= 48 && c <= 57) this.id = this.id * 10 + c - 48;
        else if (c === EQUALS) {
          this.hash = 5381;
          this.nameLength = 0;
          state = In.Name;
        } else if (c > 32) {
          this.broken += 1;
          state = c === QUOTE ? In.Quote : In.Body;
          this.id = 0;
        }
      } else if (state === In.Name) {
        if (c === OPEN) {
          this.type = this.typeOf();
          state = In.Body;
        } else if (c === SEMICOLON) state = In.Gap;
        else if (c > 32 && this.nameLength < NAME) {
          this.name[this.nameLength] = c;
          this.nameLength += 1;
          this.hash = (Math.imul(this.hash, 33) + c) | 0;
        }
      } else if (state === In.Gap) {
        if (c === HASH) {
          this.begin(at + i);
          state = In.Id;
        } else if (c === STAR && before === SLASH) {
          this.back = state;
          this.word = '';
          state = In.Comment;
        } else if (c > 32) {
          this.word = String.fromCharCode(c);
          state = c === SLASH ? In.Gap : In.Word;
        }
      } else if (state === In.Comment) {
        if (c === SLASH && before === STAR) state = this.back;
      } else if (c === SEMICOLON) {
        this.told(this.word);
        state = In.Gap;
      } else if (c === HASH && before === NEWLINE && !this.word.includes('(')) {
        this.begin(at + i);
        state = In.Id;
      } else if (this.word.length < WORDS) this.word += String.fromCharCode(c);
      before = c;
    }
    this.state = state;
    this.before = before;
  }

  private begin(offset: number): void {
    this.start = offset;
    this.id = 0;
  }

  /** Words outside records: the header, and the names of the sections. */
  private told(word: string): void {
    if (word.startsWith('END-ISO')) this.complete = true;
    if (!this.count && this.header.length < 4 * WORDS) this.header += `${word};\n`;
  }

  private typeOf(): number {
    const seen = this.known.get(this.hash);
    if (seen !== undefined) return seen;
    const name = String.fromCharCode(...this.name.subarray(0, this.nameLength)).toUpperCase();
    const type = this.typeNames.length;
    if (type > 0xffff) return 0xffff;
    this.typeNames.push(name);
    this.known.set(this.hash, type);
    return type;
  }

  private add(end: number): void {
    if (!this.id || this.id > 0xffffffff) return;
    const n = this.count;
    if (n === this.ids.length) {
      const room = n < 1 << 22 ? n * 2 : n + (1 << 22);
      this.ids = grown(this.ids, new Uint32Array(room));
      this.offsets = grown(this.offsets, this.wide(room));
      this.lengths = grown(this.lengths, new Uint32Array(room));
      this.types = grown(this.types, new Uint16Array(room));
    }
    this.ids[n] = this.id;
    this.offsets[n] = this.start;
    this.lengths[n] = Math.min(0xffffffff, end - this.start);
    this.types[n] = this.type;
    this.count = n + 1;
  }

  records(): Records {
    const { count, ids, offsets, lengths, types, typeNames } = this;
    return { count, ids, offsets, lengths, types, typeNames };
  }
}

/** Row of a record by its id. Most files are sorted, and then this needs no memory at all. */
export function rowFinder({ ids, count }: Records): (id: number) => number {
  let sorted = true;
  let most = 0;
  for (let i = 0; i < count; i += 1) {
    if (i && ids[i] <= ids[i - 1]) sorted = false;
    if (ids[i] > most) most = ids[i];
  }
  const search = (at: (i: number) => number) => (id: number): number => {
    let [low, high] = [0, count - 1];
    while (low <= high) {
      const middle = (low + high) >> 1;
      const found = at(middle);
      if (found === id) return middle;
      if (found < id) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  };
  if (sorted) return search((i) => ids[i]);
  if (most < count * 6 + 1e6) {
    const rows = new Uint32Array(most + 1);
    for (let i = 0; i < count; i += 1) rows[ids[i]] = i + 1;
    return (id) => (id <= most ? rows[id] - 1 : -1);
  }
  const order = Uint32Array.from({ length: count }, (_, i) => i).sort((a, b) => ids[a] - ids[b]);
  const find = search((i) => ids[order[i]]);
  return (id) => {
    const at = find(id);
    return at < 0 ? -1 : order[at];
  };
}
