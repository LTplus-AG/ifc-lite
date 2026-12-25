/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Requests several version sets at once, and falls back to one at a time as
 * soon as the server refuses a request, so that going faster loses no rows. */

export type SweepOutcome<R> =
  | { readonly ok: true; readonly value: R }
  | { readonly ok: false; readonly error: unknown };

/** What a failed request says about trying it again. */
export interface Refusal {
  /** The wait the server asked for. */
  readonly retryAfterMs?: number;
}

const MAX_IN_FLIGHT = 4;
/** Waits before a request is tried again when the server names none. */
const BACKOFF_MS = [150, 300, 600];
/** All waits of one sweep together. Without a limit, a server that refuses everything would hold up a long history for hours. */
const MAX_TOTAL_WAIT_MS = 30_000;

/**
 * Runs `request` for every item and returns the outcomes in the order of `items`.
 *
 * `refusalOf` returns undefined for an error that trying again cannot change.
 * Refused requests are tried again, one after another, until one of them has
 * used up its tries or the server asks for more time than is left. From then on
 * every remaining item gets one try, and what was refused stays failed.
 */
export async function sweepWithBackoff<T, R>(
  items: readonly T[],
  request: (item: T) => Promise<R>,
  refusalOf: (error: unknown) => Refusal | undefined,
): Promise<SweepOutcome<R>[]> {
  const outcomes = new Array<SweepOutcome<R>>(items.length);
  const refused = new Map<number, Refusal>();
  let next = 0;

  const run = async (index: number): Promise<Refusal | undefined> => {
    try {
      outcomes[index] = { ok: true, value: await request(items[index]) };
      return undefined;
    } catch (error) {
      outcomes[index] = { ok: false, error };
      return refusalOf(error);
    }
  };

  const worker = async (): Promise<void> => {
    while (next < items.length && refused.size === 0) {
      const index = next++;
      const refusal = await run(index);
      if (refusal) refused.set(index, refusal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, items.length) }, worker));

  let waitLeftMs = MAX_TOTAL_WAIT_MS;
  const retry = async (index: number, first: Refusal): Promise<void> => {
    let refusal: Refusal | undefined = first;
    for (const backoffMs of BACKOFF_MS) {
      const waitMs: number = refusal.retryAfterMs ?? backoffMs;
      if (waitMs > waitLeftMs) break;
      waitLeftMs -= waitMs;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      refusal = await run(index);
      if (!refusal) return;
    }
    waitLeftMs = -1;
  };
  for (const [index, refusal] of [...refused].sort(([a], [b]) => a - b)) await retry(index, refusal);
  while (next < items.length) {
    const index = next++;
    const refusal = await run(index);
    if (refusal) await retry(index, refusal);
  }
  return outcomes;
}
