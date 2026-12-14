/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The measuring and deciding half of `scripts/check-agents-md-size.mjs`: which
 * AGENTS.md files are tracked, which lines are too long, and how each file
 * stands against its budget in check and `--update` mode. The classifiers
 * format the per-file rows; the rationale for the two limits, the remedy text
 * and every exit live in that gate.
 */

import { spawnSync } from 'node:child_process';
import { worktreeTop } from './module-size-git.mjs';

/** Bytes a NEW AGENTS.md may have before it needs a row. See the gate's docblock. */
export const DEFAULT_BUDGET = 6000;

/** Characters, not bytes: a reader pays for glyphs, not for UTF-8 width. */
export const MAX_LINE_CHARS = 2000;

/** Only these. `FOO-AGENTS.md` is not an instruction file. */
const AGENTS_MD_RE = /(^|\/)AGENTS\.md$/;

/**
 * Every TRACKED AGENTS.md under `root`, relative to it, sorted.
 *
 * `root` must BE the top of its worktree. Without that check a synthetic tree
 * nested inside another repository would silently inherit that repository's
 * index — which is precisely the failure mode the 171 nested worktrees here
 * make likely rather than theoretical.
 *
 * Throws on any git failure; the top-of-worktree refusals are `worktreeTop`'s
 * (module-size-git.mjs). There is no filesystem fallback: see the gate's
 * docblock.
 */
export function trackedAgentsFiles(root) {
  const top = worktreeTop(root);
  if (top.error) throw new Error(top.error);
  const listed = spawnSync('git', ['-C', root, 'ls-files', '-z', '--', '*AGENTS.md', 'AGENTS.md'], {
    encoding: 'utf8',
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed in ${root}: ${listed.stderr.trim()}`);
  // The pathspec is fnmatch and would also match `FOO-AGENTS.md`; the regex is
  // what makes the population exact.
  return listed.stdout.split('\0').filter((p) => p !== '' && AGENTS_MD_RE.test(p)).sort();
}

/** Characters per line, 1-indexed, for every line over `limit`. */
export function longLines(text, limit = MAX_LINE_CHARS) {
  const over = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > limit) over.push({ line: i + 1, chars: lines[i].length });
  }
  return over;
}

/**
 * What `--update` would write and report: the next budget for every measured
 * file, plus the rows it raised, added, lowered or removed. Raised and added
 * rows loosen the ratchet; the caller refuses them without --allow-raise.
 * @param {{ rel: string, bytes: number }[]} measured
 * @param {Map<string, number>} budgets
 */
export function planUpdate(measured, budgets) {
  const next = new Map();
  const raised = [];
  const added = [];
  const lowered = [];
  for (const { rel, bytes } of measured) {
    const budget = budgets.get(rel);
    // CLAMPED TO 1. parseAllowlist refuses `budget <= 0`, so recording the true
    // size of a tracked EMPTY AGENTS.md would write a row this gate's own parser
    // then rejects: `--update` exits 0 having written it, and every later run
    // dies with "bad budget in" and no way out but hand-editing. A gate must not
    // be able to write a file it cannot read. A 1-byte budget is still a ratchet
    // floor -- an empty file cannot grow without failing.
    next.set(rel, Math.max(1, bytes));
    if (budget === undefined) {
      // Recording a file the DEFAULT already permitted is a tightening, not a
      // new exemption; only an over-default row loosens anything.
      if (bytes > DEFAULT_BUDGET) {
        added.push(`  ${rel}: ${bytes} bytes (new row, over the ${DEFAULT_BUDGET}-byte default)`);
      } else {
        lowered.push(`  ${rel}: ${bytes} bytes (new row, was the ${DEFAULT_BUDGET}-byte default)`);
      }
    } else if (bytes > budget) {
      raised.push(`  ${rel}: ${bytes} bytes, budget ${budget} (+${bytes - budget})`);
    } else if (bytes < budget && Math.max(1, bytes) !== budget) {
      // Compared against the CLAMPED value, which is what actually gets written.
      // A tracked empty file measures 0 and is recorded as 1, so an unguarded
      // `bytes < budget` reported it as "lowered" on every run while the file
      // stayed byte-identical -- a message claiming a change that did not happen.
      lowered.push(`  ${rel}: ${bytes} bytes, budget ${budget} (-${budget - bytes})`);
    }
  }
  const removed = [...budgets.keys()]
    .filter((rel) => !next.has(rel))
    .map((rel) => `  ${rel} (budget ${budgets.get(rel)}) is no longer a tracked file`);
  return { next, raised, added, lowered, removed };
}

/**
 * Check mode: every measured file against its budget. `grew`, `newOverDefault`
 * and `unrecorded` fail the gate; `slack` and `missing` are advisory notes.
 * @param {{ rel: string, bytes: number }[]} measured
 * @param {Map<string, number>} budgets
 */
export function auditBudgets(measured, budgets) {
  const grew = [];
  const newOverDefault = [];
  const unrecorded = [];
  const slack = [];
  for (const { rel, bytes } of measured) {
    const budget = budgets.get(rel);
    if (budget === undefined) {
      if (bytes > DEFAULT_BUDGET) {
        newOverDefault.push(`  ${rel}: ${bytes} bytes (default ${DEFAULT_BUDGET}, +${bytes - DEFAULT_BUDGET})`);
      } else {
        unrecorded.push(`  ${rel}: ${bytes} bytes, no row`);
      }
    } else if (bytes > budget) {
      grew.push(`  ${rel}: ${bytes} bytes, budget ${budget} (+${bytes - budget})`);
    } else if (bytes < budget) {
      // Guarded by the clamp, as the --update branch is. A tracked EMPTY file
      // measures 0 and is recorded as the clamped 1, so an unguarded check printed
      // a permanent "1 bytes of headroom; re-record with --update" note whose
      // stated remedy is a no-op. Same defect, other branch.
      if (Math.max(1, bytes) !== budget) {
        slack.push(`  ${rel}: ${bytes} bytes, budget ${budget} (${budget - bytes} bytes of headroom)`);
      }
    }
  }
  const missing = [...budgets.keys()]
    .filter((rel) => !measured.some((m) => m.rel === rel))
    .map((rel) => `  ${rel} (budget ${budgets.get(rel)})`);
  return { grew, newOverDefault, unrecorded, slack, missing };
}
