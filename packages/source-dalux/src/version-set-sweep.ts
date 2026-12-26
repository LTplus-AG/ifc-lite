/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Requests several version sets at once, and falls back to one at a time as
 * soon as the server refuses a request, so that going faster loses no rows. */

export type SweepOutcome<R> =
  | { readonly ok: true; readonly value: R }
  | { readonly ok: false; readonly error: unknown };

const MAX_IN_FLIGHT = 4;
/** Waits before a refused request is tried again. The host has already waited as long as a `Retry-After` asked. */
const BACKOFF_MS = [150, 300, 600];
/** Once this much time has gone into trying again, the host's own waits included, no further try starts. */
const MAX_RETRY_TIME_MS = 30_000;

/**
 * Runs `request` for every item and returns the outcomes in the order of `items`.
 *
 * `isRefusal` tells the errors that trying again may change. Refused requests
 * are tried again one after another. When one of them stays refused the sweep
 * stops, and every item that has not run fails with the same error: the result
 * is incomplete either way, and a busy server is left alone.
 */
export async function sweepWithBackoff<T, R>(
  items: readonly T[],
  request: (item: T) => Promise<R>,
  isRefusal: (error: unknown) => boolean,
): Promise<SweepOutcome<R>[]> {
  const outcomes = new Array<SweepOutcome<R>>(items.length);
  const refused: number[] = [];
  let next = 0;

  /** True when the request was refused. */
  const run = async (index: number): Promise<boolean> => {
    try {
      outcomes[index] = { ok: true, value: await request(items[index]) };
      return false;
    } catch (error) {
      outcomes[index] = { ok: false, error };
      return isRefusal(error);
    }
  };

  const worker = async (): Promise<void> => {
    while (next < items.length && refused.length === 0) {
      const index = next++;
      if (await run(index)) refused.push(index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, items.length) }, worker));

  let retryTimeMs = 0;
  /** True when the request is still refused after its last try. */
  const staysRefused = async (index: number): Promise<boolean> => {
    for (const waitMs of BACKOFF_MS) {
      let start = performance.now();
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      retryTimeMs += performance.now() - start;
      if (retryTimeMs >= MAX_RETRY_TIME_MS) return true;
      start = performance.now();
      const again = await run(index);
      retryTimeMs += performance.now() - start;
      if (!again) return false;
    }
    return true;
  };
  const stopAt = (index: number): SweepOutcome<R>[] => outcomes.fill(outcomes[index], next);

  for (const index of refused.sort((a, b) => a - b)) {
    if (await staysRefused(index)) return stopAt(index);
  }
  while (next < items.length) {
    const index = next++;
    if (await run(index) && await staysRefused(index)) return stopAt(index);
  }
  return outcomes;
}
