#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Grok Bot loop guard (build plan G-3). Grok Bot acts as Louis, so an event
 * caused by Grok Bot looks like one caused by Louis. This tells them apart
 * and returns `{ skip: true, reason }` for events Grok Bot caused itself, so
 * a routine never reacts to its own push or comment:
 *
 * - the head commit message carries a `Grok-Bot-Run:` trailer;
 * - the sender is `cursor[bot]` (Grok's cloud agents);
 * - the triggering comment or review carries `<!-- grok-bot-run: <id> -->`.
 *
 * Anything else, including a push by Louis without the trailer, is
 * `{ skip: false }`.
 *
 *   node scripts/grok-bot/loop-guard.mjs [event.json]     # default: $GITHUB_EVENT_PATH
 *
 * Prints the verdict as JSON. Exit 0 = proceed, 3 = skip, 2 = unreadable
 * event (callers should stop: fail closed, like the kill switch).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const GROK_CLOUD_AGENT = 'cursor[bot]';
/** A git trailer line: key at the start of a line, case-insensitive like git. */
export const TRAILER_RE = /^grok-bot-run:[ \t]*\S/im;
/** Same marker as apps/queue-bot/src/core/commands.ts (GROK_MARKER_RE). */
export const MARKER_RE = /<!--\s*grok-bot-run:\s*([^\s>]+)\s*-->/i;

function headCommitMessages(event) {
  return [event.head_commit, event.workflow_run?.head_commit, event.check_suite?.head_commit]
    .map((c) => c?.message)
    .filter((m) => typeof m === 'string');
}

function triggeringBodies(event) {
  return [event.comment?.body, event.review?.body].filter((b) => typeof b === 'string');
}

/**
 * @param {unknown} event a GitHub webhook payload
 * @returns {{ skip: true, reason: string } | { skip: false }}
 */
export function loopGuard(event) {
  if (typeof event !== 'object' || event === null) throw new TypeError('event must be an object');
  const e = /** @type {Record<string, any>} */ (event);
  if (headCommitMessages(e).some((m) => TRAILER_RE.test(m))) {
    return { skip: true, reason: 'head commit carries a Grok-Bot-Run trailer' };
  }
  if (e.sender?.login === GROK_CLOUD_AGENT) {
    return { skip: true, reason: `sender is ${GROK_CLOUD_AGENT}` };
  }
  for (const body of triggeringBodies(e)) {
    const m = MARKER_RE.exec(body);
    if (m) return { skip: true, reason: `triggering comment carries the grok-bot-run marker (${m[1]})` };
  }
  return { skip: false };
}

function main() {
  const path = process.argv[2] ?? process.env.GITHUB_EVENT_PATH;
  let verdict;
  try {
    if (!path) throw new Error('no event file: pass a path or set GITHUB_EVENT_PATH');
    verdict = loopGuard(JSON.parse(readFileSync(path, 'utf8')));
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ skip: true, reason: `unreadable event: ${err.message}` })}\n`);
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify(verdict)}\n`);
  process.exit(verdict.skip ? 3 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
