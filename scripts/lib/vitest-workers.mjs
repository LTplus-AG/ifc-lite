/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker limit for Vitest under nested cgroup v2 CPU limits (#15207).
 *
 * Vitest starts `os.availableParallelism() - 1` workers. Linux applies the
 * smallest `cpu.max` on the path from the process's cgroup to the root, but
 * libuv 1.51 to 1.53 returns the outermost one: a job limited to 4 CPUs inside
 * a group limited to 16 is told 16. Vitest then starts far more workers than
 * the job may run, the kernel pauses them, and tests pass their time limit.
 * libuv fixed this in https://github.com/libuv/libuv/pull/5377.
 *
 * Only that fault is covered, with cgroup v2 mounted whole at its usual place.
 * On cgroup v1 or a partial mount a limit can still be missed, as before.
 *
 * TODO(remove-by: every Node version in package.json#engines bundles that libuv fix, louistrue)
 */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { posix } from 'node:path';

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined; // swallow-ok: no cgroup v2 here (macOS, Windows) or not readable; Vitest's default stands
  }
}

/** Smallest whole-CPU `cpu.max` on this process's cgroup path, or undefined without one. */
export function cgroupCpuLimit({ root = '/sys/fs/cgroup', self = '/proc/self/cgroup' } = {}) {
  let group = readText(self)?.match(/^0::(\/.*)$/m)?.[1];
  let limit;
  while (group !== undefined) {
    const [, quota, period] = readText(posix.join(root, group, 'cpu.max'))?.match(/^(\d+) (\d+)\s*$/) ?? [];
    if (Number(period) > 0) {
      const cpus = Math.max(1, Math.floor(Number(quota) / Number(period)));
      limit = Math.min(limit ?? cpus, cpus);
    }
    group = group === '/' ? undefined : posix.dirname(group);
  }
  return limit;
}

/**
 * Spread into a Vitest config's `test`. Empty unless Node overstates the CPUs,
 * so Vitest's own default applies everywhere else. `--maxWorkers` still wins.
 * @returns {{ maxWorkers?: number }}
 */
export function cgroupWorkerLimit({ available = availableParallelism(), ...paths } = {}) {
  const limit = cgroupCpuLimit(paths);
  // Vitest's own rule for `vitest run`, which every `test` script uses: leave one
  // CPU for the main process. Watch mode would use half; a config cannot tell.
  return limit !== undefined && limit < available ? { maxWorkers: Math.max(1, limit - 1) } : {};
}
