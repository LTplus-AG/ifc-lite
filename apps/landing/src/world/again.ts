/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Second and third chances for a shaky connection. */

/** Milliseconds before the second and the third try. */
export const WAITS: readonly number[] = [400, 1500];

/** A file that three tries did not bring, or that the server says is not there. Trying whatever needed it again would only ask for it three times more. */
export class LostFile extends Error {
  override name = 'LostFile';
}

interface Trying {
  signal?: AbortSignal;
  waits?: readonly number[];
  /** Told about every failure but the last, which is thrown. */
  onFailure?(error: unknown): void;
}

const pause = (milliseconds: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const stop = (): void => {
    clearTimeout(timer);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', stop);
    resolve();
  }, milliseconds);
  signal?.addEventListener('abort', stop, { once: true });
});

/** Does something up to three times, waiting longer each time. Stops at once when it is no longer wanted. */
export async function again<T>(work: (attempt: number) => Promise<T>, { signal, waits = WAITS, onFailure }: Trying = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await work(attempt);
    } catch (error) {
      if (signal?.aborted || attempt >= waits.length || error instanceof LostFile) throw error;
      onFailure?.(error);
      await pause(waits[attempt], signal);
    }
  }
}

/** The whole file, or an error once three tries have failed, at once where there is no such file. A connection that breaks off half way counts as a failure. */
export const fetchFile = (url: string, trying: Trying = {}): Promise<Blob> => again(async (attempt) => {
  // A broken answer may be in the browser cache, so later tries go past it.
  const response = await fetch(url, { signal: trying.signal, cache: attempt ? 'reload' : 'default' });
  const problem = `${url}: ${response.status}`;
  // After a release the files of the one before are gone for good.
  if (response.status === 404 || response.status === 410) throw new LostFile(problem);
  if (!response.ok) throw new Error(problem);
  return response.blob();
}, trying).catch((error: unknown) => {
  if (trying.signal?.aborted || error instanceof LostFile) throw error;
  throw new LostFile(`${url} did not arrive`, { cause: error });
});
