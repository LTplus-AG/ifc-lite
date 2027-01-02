/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * String table - deduplicated string storage
 * Reduces memory by storing each unique string once
 */

export class StringTable {
  private strings: string[] = [''];
  private index: Map<string, number> | undefined = new Map([['', 0]]);
  /** Every slot of a text held more than once, first slot first. Only a restored table can hold one. */
  private aliases: Map<string, number[]> | undefined;

  readonly NULL_INDEX = -1;

  /**
   * Reconstruct a StringTable from a flat array as produced by `getAll()`.
   *
   * Used by the parser-worker → main thread transport so a complete table
   * round-trips without re-interning each string at every call site.
   * The first slot must be the canonical empty string at index 0.
   */
  static fromArray(strings: string[]): StringTable {
    const table = new StringTable();
    table.strings = strings.length > 0 && strings[0] === '' ? strings.slice() : ['', ...strings];
    // Indexed reads need only the array; hashing every string blocks hydration.
    table.index = undefined;
    return table;
  }
  
  get count(): number {
    return this.strings.length;
  }
  
  /**
   * Get string by index
   */
  get(idx: number): string {
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.strings.length) {
      return '';
    }
    return this.strings[idx] ?? '';
  }
  
  /**
   * Intern string (add if not exists, return index)
   */
  intern(value: string | null | undefined): number {
    if (value === null || value === undefined) {
      return this.NULL_INDEX;
    }
    
    const index = this.ensureIndex();
    const existing = index.get(value);
    if (existing !== undefined) {
      return existing;
    }
    
    const newIndex = this.strings.length;
    this.strings.push(value);
    index.set(value, newIndex);
    return newIndex;
  }
  
  /**
   * Check if string exists
   */
  has(value: string): boolean {
    return this.ensureIndex().has(value);
  }
  
  /**
   * Get index of string (returns -1 if not found)
   */
  indexOf(value: string): number {
    return this.ensureIndex().get(value) ?? -1;
  }
  
  /**
   * Every slot that holds `value`, in ascending order; empty if none does.
   * `indexOf` answers only the first, but the columns of a restored table may
   * name any of them (#15631).
   */
  slotsOf(value: string): readonly number[] {
    const first = this.indexOf(value);
    return first < 0 ? [] : this.aliases?.get(value) ?? [first];
  }

  /** The rows that `index`, a lookup keyed by slot, holds for `value`, in ascending order whatever slot they name. */
  rowsOf(index: ReadonlyMap<number, readonly number[]>, value: string): readonly number[] {
    const slots = this.slotsOf(value);
    if (slots.length === 1) return index.get(slots[0]) ?? [];
    return slots.flatMap((slot) => index.get(slot) ?? []).sort((a, b) => a - b);
  }

  private ensureIndex(): Map<string, number> {
    if (this.index) return this.index;
    const index = new Map<string, number>();
    for (let i = 0; i < this.strings.length; i++) {
      const text = this.strings[i];
      const first = index.get(text);
      if (first === undefined) {
        index.set(text, i);
        continue;
      }
      this.aliases ??= new Map();
      const slots = this.aliases.get(text);
      if (slots) slots.push(i);
      else this.aliases.set(text, [first, i]);
    }
    this.index = index;
    return index;
  }

  /**
   * Get all strings (for debugging/export)
   */
  getAll(): string[] {
    return [...this.strings];
  }
}
