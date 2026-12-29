/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The findings of an import: bounded for each product and for all of them. */

import type { Finding } from '../param/finding.js';

/** What one product may add to a report, and what all of them may. */
export const MAX_FINDINGS = 1_000;
export const MAX_ALL_FINDINGS = 100_000;
/** The same for the notes, which have a limit of their own: a full package has some for each of its rows. */
export const MAX_ALL_NOTES = 500_000;
/** The first findings of each product are listed also when the import is past its limit. */
export const KEPT_FINDINGS = 10;

/** Counts down over all products of an import. */
export interface Budget { left: number }

/** The first findings of a product, and how many more there were. No refusal is without a reason, whatever other products add. */
export class Findings {
  readonly #list: Finding[] = [];
  #more = 0;
  constructor(private readonly budget: Budget = { left: MAX_ALL_FINDINGS }) {}

  add(...findings: readonly Finding[]): void {
    for (const finding of findings) {
      if (this.#list.length >= MAX_FINDINGS || (this.#list.length >= KEPT_FINDINGS && this.budget.left <= 0)) this.#more++;
      else {
        this.#list.push(finding);
        this.budget.left--;
      }
    }
  }
  get size(): number {
    return this.#list.length + this.#more;
  }
  /** How many are not listed. */
  get left(): number {
    return this.#more;
  }
  has(test: (finding: Finding) => boolean): boolean {
    return this.#list.some(test);
  }
  drop(test: (finding: Finding) => boolean): void {
    const at = this.#list.findIndex(test);
    if (at >= 0) this.#list.splice(at, 1);
  }
  /** The findings for the report, with a last line for those left out. */
  listed(): Finding[] {
    return this.#more === 0 ? [...this.#list] : [...this.#list, { code: 'more', message: `and ${this.#more} more` }];
  }
}

/** The first 50 of a list in a message, and how many more there are. */
export function firstOf(items: readonly string[]): string {
  return `${items.slice(0, 50).join(', ')}${items.length > 50 ? ` and ${items.length - 50} more` : ''}`;
}
