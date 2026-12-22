/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a merge-queue batch runs the SMLib native-adapter lane
 * (geometry-platform.yml): its paths list, less BATCH_EXCLUDE, plus BATCH_KEEP.
 * The lane takes over an hour, and the full list (the labelled-PR route's)
 * sent unrelated batches through it (#10595: a CLI test and
 * tests/models/manifest.json). FAILS CLOSED: an unreadable paths list, a
 * checkout without a known batch base, an empty or unreadable
 * diff, and any change to a file the decision reads (the workflow, the CLI
 * and its imports, read from the batch's HEAD) all answer `run: true`. The
 * CLI and the guard live in scripts/check-native-adapter-triggers.mjs.
 */

import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, posix } from 'node:path';
import { matchesAny } from './ci-path-coverage.mjs';
import { QUEUE_PUSH_REF_PREFIX } from './queue-ref.mjs';

/**
 * Globs of `on.pull_request.paths` that do NOT run the lane on a merge-queue
 * batch: inputs the labelled-PR route wants, outside the native/retained
 * engine (crates in the closure that are not the engine, the CLI and wasm
 * packaging, the viewer host, corpus and repo-wide config). Each entry is
 * removed verbatim, so a narrower glob under it (rust/processing/src/processor/**)
 * still runs, and a path added to the workflow runs until it is listed here.
 * A script the lane runs with `node scripts/...` cannot be excluded
 * (check-native-adapter-triggers.mjs's audit holds that).
 */
export const BATCH_EXCLUDE = [
  'rust/city-model/**',
  'rust/clash/**',
  'rust/core/**',
  'rust/export/**',
  'rust/ifcx-kernel/**',
  'rust/landxml/**',
  'rust/processing/**',
  'rust/testkit/**',
  'packages/cli/**',
  'packages/geometry/**',
  'packages/wasm/**',
  'apps/viewer/src/components/viewer/Viewport.tsx',
  'apps/viewer/src/components/viewer/ViewportContainer.tsx',
  'apps/viewer/vite.config.ts',
  'apps/viewer/vite-plugins/**',
  'apps/viewer/package.json',
  'apps/viewer/public/_fixtures/AC20-FZK-Haus.ifc',
  'apps/viewer/public/samples/building-architecture.ifc',
  'apps/viewer/public/samples/hello-wall.ifc',
  'playwright.config.ts',
  'tests/benchmark/frames/**',
  'tests/models/manifest.json',
  'pnpm-workspace.yaml',
  'package.json',
  'turbo.json',
  'LICENSE',
];

/** Retained code under an excluded glob, which a batch still runs on. Each must sit under a paths-list glob. */
export const BATCH_KEEP = [
  'packages/cli/src/**/*retained*',
  'packages/cli/src/**/*Retained*',
  'packages/cli/src/**/*retained*/**',
  'packages/cli/src/**/*Retained*/**',
  'rust/processing/**/*retained*',
  'rust/processing/**/*Retained*',
  'rust/processing/**/*retained*/**',
  'rust/processing/**/*Retained*/**',
];

/** On a batch, the paths list less `exclude`, plus `keep`. */
export const batchGlobs = (pr, exclude = BATCH_EXCLUDE, keep = BATCH_KEEP) => [...pr.filter((g) => !exclude.includes(g)), ...keep];

/**
 * `entries` and every `scripts/` module they import, transitively; a missing file ends its branch.
 * `read` returns a file's text or null (default: from disk under `root`); the reuse hash reads git trees with it.
 */
export function scriptImports(root, entries, read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null)) {
  const queue = [...entries];
  const seen = new Set();
  while (queue.length > 0) {
    const script = queue.pop();
    if (seen.has(script)) continue;
    seen.add(script);
    const text = read(script);
    if (text === null) continue;
    for (const m of text.matchAll(/from '(\.{1,2}\/[^']+\.mjs)'/g)) {
      const next = posix.normalize(posix.join(posix.dirname(script), m[1]));
      if (next.startsWith('scripts/')) queue.push(next);
    }
  }
  return seen;
}

// -z: without it git quotes a non-ASCII path, which then matches no glob.
const gitPaths = (root, args) => execFileSync('git', ['-C', root, ...args, '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);

export const batchEvent = () => ({ eventName: process.env.GITHUB_EVENT_NAME, ref: process.env.GITHUB_REF });

// Require an exact queue prefix before allowing a one-parent checkout to skip.
export const isLinearQueuePush = ({ eventName, ref }) =>
  eventName === 'push' && typeof ref === 'string' && ref.startsWith(QUEUE_PUSH_REF_PREFIX);

/** PR merges carry main as their first parent. Linear queue pushes can stack
 * several entries, so only their common ancestor with main bounds the batch.
 * The CLI prepares the refs. This decision never fetches missing history. */
export function decideBatch(root, pr, decider, options = batchEvent()) {
  let changed;
  let hits;
  try {
    const parents = execFileSync('git', ['-C', root, 'rev-list', '--parents', '-n', '1', 'HEAD'], { encoding: 'utf8' }).trim().split(' ').filter(Boolean);
    let base;
    if (parents.length === 3) {
      base = parents[1];
    } else if (parents.length === 2 && isLinearQueuePush(options)) {
      const { queueBaseRef = 'origin/main' } = options;
      base = execFileSync('git', ['-C', root, 'merge-base', queueBaseRef, 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }).trim();
      if (!/^[0-9a-f]{40}$/.test(base) || base === parents[0]) return { run: true, reason: 'no distinct queue merge base; running' };
    } else {
      return { run: true, reason: `HEAD has ${Math.max(parents.length - 1, 0)} parent(s) and no supported batch base; running` };
    }
    // --no-renames: a file moved out of a watched directory must count by its old path too.
    changed = gitPaths(root, ['diff', '--name-only', '--no-renames', base, 'HEAD']);
    if (changed.length === 0) return { run: true, reason: 'the batch diff is empty, which a real batch never is; running' };
    const own = changed.find((f) => decider.has(f));
    if (own) return { run: true, reason: `the batch changes ${own}, which this decision reads; running` };
    const globs = batchGlobs(pr);
    hits = changed.filter((f) => matchesAny(f, globs));
  } catch (err) {
    return { run: true, reason: `cannot decide (${err.message.split('\n')[0]}); running` };
  }
  if (hits.length === 0) return { run: false, reason: `none of the batch's ${changed.length} changed file(s) is a batch trigger (the paths list less BATCH_EXCLUDE, plus BATCH_KEEP)` };
  const shown = hits.slice(0, 10).join(', ');
  return { run: true, reason: `${hits.length} of ${changed.length} changed file(s) are batch triggers: ${shown}${hits.length > 10 ? ', ...' : ''}` };
}
