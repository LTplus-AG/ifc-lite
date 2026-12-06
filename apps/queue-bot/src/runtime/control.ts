/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `/control`: the maintainer CLI's door (build plan §4.4, minus anything that
 * merges). Body: JSON `{ "command": "<verb>", ...args }`. There is no merge,
 * force, skip or bypass verb, and none can be added through this module: the
 * verb list is closed and an unknown verb is a 400 that lists the valid ones.
 *
 * `resume` lifts the manual pause; `{ "command": "resume", "scope": "safety" }`
 * is the explicit human lift of a safety pause (tree mismatch, main moved,
 * breaker, unknown merge) and adopts `main` as it is now.
 *
 * Grok Bot (a token whose name starts with `grok`) may only hold, release,
 * set priority, answer decisions and read status, and only while
 * `grokManagerEnabled` is true. Pausing, resuming and the Grok switch are
 * maintainer verbs.
 */

import { answerDecision, pauseQueue, resumeQueue, setPriority } from '../core/memory.js';
import type { DoMemory, Millis, Priority, Verdict } from '../core/world.js';
import type { GitHubClient } from '../github/client.js';
import type { RepoRef } from '../github/commit-message.js';
import { GitHubApiError } from '../github/errors.js';
import type { ControlIdentity } from './auth.js';
import type { Overrides } from './state.js';

export type ControlCommand =
  | { verb: 'status' }
  | { verb: 'tick' }
  | { verb: 'hold'; pr: number; reason: string }
  | { verb: 'release'; pr: number }
  | { verb: 'priority'; pr: number; level: Priority }
  | { verb: 'decide'; id: string; verdict: Verdict; reason: string }
  | { verb: 'pause'; reason: string }
  | { verb: 'resume'; scope: 'manual' | 'safety' }
  | { verb: 'grok-halt'; reason: string }
  | { verb: 'grok-enable' };

export const CONTROL_VERBS = ['status', 'tick', 'hold', 'release', 'priority', 'decide', 'pause', 'resume', 'grok-halt', 'grok-enable'] as const;
/** §4.4 verbs that need core support first (C-5 retry, C-9 trains). */
const NOT_YET = new Set(['retry', 'train']);
const GROK_VERBS = new Set(['status', 'hold', 'release', 'priority', 'decide']);
const LEVELS = new Set<Priority>(['hotfix', 'high', 'normal']);
const VERDICTS = new Set<Verdict>(['admit', 'hold', 'pr', 'flake', 'infra', 'keep_retrying', 'go', 'no_go', 'open', 'skip']);

export type ParseResult = { ok: true; command: ControlCommand } | { ok: false; status: number; error: string };

function prOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
}

function text(v: unknown, max = 500): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

export function parseControl(body: unknown): ParseResult {
  const bad = (error: string, status = 400): ParseResult => ({ ok: false, status, error });
  if (typeof body !== 'object' || body === null) return bad('body must be a JSON object');
  const b = body as Record<string, unknown>;
  const verb = typeof b.command === 'string' ? b.command : '';
  if (NOT_YET.has(verb)) return bad(`"${verb}" needs core support that is not built yet`, 501);
  switch (verb) {
    case 'status':
    case 'tick':
    case 'grok-enable':
      return { ok: true, command: { verb } };
    case 'resume': {
      const scope = b.scope ?? 'manual';
      if (scope !== 'manual' && scope !== 'safety') return bad('"resume" takes "scope": manual (default) or safety');
      return { ok: true, command: { verb, scope } };
    }
    case 'pause':
    case 'grok-halt':
      return { ok: true, command: { verb, reason: text(b.reason) || 'no reason given' } };
    case 'hold':
    case 'release':
    case 'priority': {
      const pr = prOf(b.pr);
      if (pr === null) return bad(`"${verb}" needs a positive integer "pr"`);
      if (verb === 'hold') return { ok: true, command: { verb, pr, reason: text(b.reason) } };
      if (verb === 'release') return { ok: true, command: { verb, pr } };
      const level = b.level as Priority;
      if (!LEVELS.has(level)) return bad('"priority" needs "level": hotfix, high or normal');
      return { ok: true, command: { verb, pr, level } };
    }
    case 'decide': {
      const id = text(b.id, 32);
      const verdict = b.verdict as Verdict;
      if (!/^d-\d{4,}$/.test(id)) return bad('"decide" needs "id" like d-0001');
      if (!VERDICTS.has(verdict)) return bad(`"decide" needs "verdict": ${[...VERDICTS].join(', ')}`);
      return { ok: true, command: { verb, id, verdict, reason: text(b.reason) } };
    }
    default:
      return bad(`unknown command "${verb.slice(0, 40)}". Valid: ${CONTROL_VERBS.join(', ')}. There is no merge verb.`);
  }
}

export interface ControlDeps {
  identity: ControlIdentity;
  grokManagerEnabled: boolean;
  /** `GROK_MANAGER_ENABLED` from the environment. */
  envGrokEnabled: boolean;
  memory: DoMemory;
  overrides: Overrides;
  client: GitHubClient | null;
  repo: RepoRef;
  holdLabel: string;
  now: Millis;
}

export interface ControlResult {
  status: number;
  body: Record<string, unknown>;
  memory?: DoMemory;
  overrides?: Overrides;
  /** Run a tick soon (state changed). */
  poke?: boolean;
  /** What changed, for the audit row in the decision log. */
  effect?: string;
}

export async function executeControl(cmd: ControlCommand, d: ControlDeps): Promise<ControlResult> {
  const by = d.identity.name;
  if (d.identity.isGrok) {
    if (!GROK_VERBS.has(cmd.verb)) return { status: 403, body: { error: `"${cmd.verb}" is a maintainer command` } };
    if (!d.grokManagerEnabled && cmd.verb !== 'status') return { status: 403, body: { error: 'Grok manager is halted (kill switch); command dropped' } };
  }
  const api = `/repos/${d.repo.owner}/${d.repo.repo}`;
  const needClient = (): GitHubClient => {
    if (!d.client) throw new Error('GitHub App is not configured');
    return d.client;
  };
  switch (cmd.verb) {
    case 'status':
    case 'tick':
      return { status: 200, body: { ok: true }, poke: cmd.verb === 'tick' };
    case 'hold':
      await needClient().post(`${api}/issues/${cmd.pr}/labels`, { labels: [d.holdLabel] });
      return { status: 200, body: { ok: true, pr: cmd.pr, label: d.holdLabel, by }, poke: true };
    case 'release':
      try {
        await needClient().delete(`${api}/issues/${cmd.pr}/labels/${encodeURIComponent(d.holdLabel)}`);
      } catch (error) {
        // The label was not there: releasing is already done.
        if (!(error instanceof GitHubApiError && error.status === 404)) throw error;
      }
      return { status: 200, body: { ok: true, pr: cmd.pr, by }, poke: true };
    case 'priority':
      return { status: 200, body: { ok: true, pr: cmd.pr, level: cmd.level, by }, memory: setPriority(d.memory, cmd.pr, cmd.level), poke: true };
    case 'decide': {
      const r = answerDecision(d.memory, cmd.id, cmd.verdict, d.now);
      if (!r.accepted) return { status: 409, body: { ok: false, error: `decision ${cmd.id} is closed or unknown; answer ignored` } };
      return { status: 200, body: { ok: true, id: cmd.id, verdict: cmd.verdict, by }, memory: r.memory, poke: true };
    }
    case 'pause': {
      // Written before the response; the Durable Object then ticks at once.
      const memory = pauseQueue(d.memory, { kind: 'manual', source: 'command', reason: `paused by ${by}: ${cmd.reason}` }, d.now);
      const already = d.memory.pause.manual !== null;
      return {
        status: 200,
        body: { ok: true, by, paused: memory.pause.manual, ...(already ? { note: 'queue was already manually paused' } : {}), safety: memory.pause.safety },
        memory,
        poke: true,
        effect: already ? 'already paused' : `manual pause set: ${cmd.reason}`,
      };
    }
    case 'resume': {
      if (cmd.scope === 'manual') {
        if (!d.memory.pause.manual) return { status: 200, body: { ok: true, note: 'queue was not manually paused', safety: d.memory.pause.safety }, effect: 'no manual pause to lift' };
        return { status: 200, body: { ok: true, by, safety: d.memory.pause.safety }, memory: resumeQueue(d.memory, { scope: 'manual' }), poke: true, effect: 'manual pause lifted' };
      }
      if (!d.memory.pause.safety) return { status: 200, body: { ok: true, note: 'there is no safety pause' }, effect: 'no safety pause to lift' };
      // The explicit human lift of a safety pause: adopt main as it is now.
      const ref = await needClient().get<{ object: { sha: string } }>(`${api}/git/ref/heads/main`, { cache: false });
      const baseSha = ref.data.object.sha;
      return { status: 200, body: { ok: true, adopted: baseSha, by }, memory: resumeQueue(d.memory, { scope: 'safety', baseSha }, d.now), poke: true, effect: `safety pause lifted; main adopted at ${baseSha.slice(0, 7)}` };
    }
    case 'grok-halt':
      return { status: 200, body: { ok: true, grokManagerEnabled: false, by }, overrides: { ...d.overrides, grokHalted: true } };
    case 'grok-enable':
      if (!d.envGrokEnabled) return { status: 409, body: { ok: false, error: 'GROK_MANAGER_ENABLED is not "true" in the Worker environment' } };
      return { status: 200, body: { ok: true, by }, overrides: { ...d.overrides, grokHalted: false }, poke: true };
  }
}
