/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Problem } from '../types/model.js';

/**
 * Where everybody writes down what is missing or wrong in the model as a whole, in one state. What concerns only one result, such as a
 * name that somebody asked for, goes into the `problems` of that result and not in here.
 */
export class Reports {
  readonly #problems: Problem[] = [];
  readonly #pending = new Set<Promise<unknown>>();
  #failure: { error: unknown } | null = null;

  add(problem: Problem): void {
    this.#problems.push(problem);
  }

  /** Work that may still find something. all() waits for it. If it fails, all() fails too: then nobody knows the full list. */
  expect(work: Promise<unknown>): void {
    const done = work.then(() => undefined, (error: unknown) => { this.#failure ??= { error }; }).finally(() => this.#pending.delete(done));
    this.#pending.add(done);
  }

  /** What is known at this moment. */
  soFar(): readonly Problem[] {
    return [...this.#problems];
  }

  /** Complete: waits for all work, also for work that was added meanwhile. */
  async all(): Promise<readonly Problem[]> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
    if (this.#failure) throw this.#failure.error;
    return this.soFar();
  }
}
