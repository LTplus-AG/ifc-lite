/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Without workers the engine runs one stream at a time, for the whole page or process. So a second one waits here until the
 * first is through. The first may be waiting for its own reader, perhaps the very one that asks for the second: then the
 * rest of it is computed into memory, and its reader collects it from there.
 */
let running: Stream<unknown> | null = null;

class Stream<T> {
  readonly #events: AsyncIterator<T>;
  readonly #ready: T[] = [];
  #pulling: Promise<void> | null = null;
  #ended = false;
  #failure: { error: unknown } | null = null;

  constructor(events: AsyncIterable<T>) {
    this.#events = events[Symbol.asyncIterator]();
  }

  /** One more event, or the end. Everybody who asks meanwhile waits for the same one. */
  #pull(): Promise<void> {
    this.#pulling ??= this.#events.next().then(
      (next) => { if (next.done) this.#end(); else this.#ready.push(next.value); },
      (error: unknown) => { this.#failure = { error }; this.#end(); },
    ).finally(() => { this.#pulling = null; });
    return this.#pulling;
  }

  #end(): void {
    this.#ended = true;
    if (running === this) running = null;
  }

  async finish(): Promise<void> {
    while (!this.#ended) await this.#pull();
  }

  async *read(): AsyncGenerator<T, void, undefined> {
    try {
      for (;;) {
        while (this.#ready.length > 0) yield this.#ready.shift()!;
        if (!this.#ended) await this.#pull();
        else if (this.#ready.length === 0) break;
      }
      if (this.#failure) throw this.#failure.error;
    } finally {
      this.#ready.length = 0;
      if (!this.#ended) {
        // The turn only passes on once the engine has really let go.
        try { await this.#events.return?.(); } finally { this.#end(); }
      }
    }
  }
}

export async function* inTurn<T>(start: () => AsyncIterable<T>): AsyncGenerator<T, void, undefined> {
  while (running) await running.finish();
  const mine = new Stream(start());
  running = mine;
  yield* mine.read();
}
