/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared by test/benchmark.test.ts (the CI floor) and scripts/bench-matcher.mjs (the README numbers). */

/** `06.` accepts the whole group; `06.003` accepts itself and its variants (`06.003.01`). */
export const accepted = (code, accept) => accept.some((a) => (a.endsWith('.') ? code.startsWith(a) : code === a || code.startsWith(`${a}.`)));

/** Stops at the first failure: the other workers take no new case and in-flight matches get an aborted signal, as in `matchMaterials`. */
export async function scoreBenchmark(matcher, dataset, cases, concurrency = 1) {
  const got = new Array(cases.length);
  const stop = new AbortController();
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < cases.length; i = next++) {
      try {
        got[i] = await matcher.match({ name: cases[i].query, ifcType: cases[i].ifcType }, dataset, 3, stop.signal);
      } catch (err) {
        next = cases.length;
        stop.abort(err);
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(concurrency) || 1, cases.length)) }, worker));
  let top1 = 0;
  let top3 = 0;
  const misses = [];
  cases.forEach((c, i) => {
    if (got[i][0] && accepted(got[i][0].code, c.accept)) top1++;
    else misses.push(`${c.query} (${c.ifcType}) -> ${got[i][0]?.code ?? 'none'}`);
    if (got[i].some((g) => accepted(g.code, c.accept))) top3++;
  });
  return { top1, top3, n: cases.length, misses };
}
