/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What everybody gets who still waits for a cancelled model, whatever reason the caller gave. */
export function cancelled(reason: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  return new DOMException('Opening or using this model was cancelled.', 'AbortError');
}

/**
 * Every call that waits goes through here. As soon as the model is closed or cancelled it rejects with that reason, also
 * if the work inside goes on for a while, fails for another reason or still gives a result.
 */
export function whileOpen<T>(ended: AbortSignal, start: () => Promise<T>): Promise<T> {
  if (ended.aborted) return Promise.reject(ended.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(ended.reason);
    // Registered before the work starts, so the reason of the end always comes before an error the end causes inside.
    ended.addEventListener('abort', stop, { once: true });
    // An error thrown at once comes the same way as a later one, and the listener goes in both cases.
    (async () => start())().then(resolve, reject).finally(() => ended.removeEventListener('abort', stop));
  });
}

/** The same for a stream: after the end, the next part is an error and no part comes any more. */
export async function* streamWhileOpen<T>(ended: AbortSignal, start: () => AsyncIterable<T>): AsyncGenerator<T, void, undefined> {
  if (ended.aborted) throw ended.reason;
  const parts = start()[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      const next = await whileOpen(ended, () => Promise.resolve(parts.next()));
      if (next.done) {
        finished = true;
        return;
      }
      yield next.value;
    }
  } finally {
    // Not awaited after the end: a source that hangs must not hold back the error.
    if (!finished) {
      const stopped = Promise.resolve(parts.return?.());
      if (ended.aborted) stopped.catch(() => { /* swallow-ok: the caller already gets the reason of the end */ });
      else await stopped;
    }
  }
}
