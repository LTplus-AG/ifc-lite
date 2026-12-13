/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure planning and checking for the merge-authority handback (no I/O). The
 * flows that call GitHub, the Worker and Mergify are in ./handback.mjs.
 *
 * Merge-authority handback between the queue bot and the previous `main`
 * writer (Mergify on ifc-lite). See scripts/queue/handback.mjs for the CLI and
 * docs/contributing/queue-cutover-rollback-rehearsal.md for the runbook.
 *
 * Everything that talks to GitHub, the Worker or Mergify goes through the
 * injected `io`, so the flows below run against fakes in the tests:
 *
 *   io.gh(method, path, body?)  -> parsed JSON (GitHub REST through `gh api`)
 *   io.status()                 -> the Worker's GET /status JSON, or throws
 *   io.poke?()                  -> asks the Worker for a tick (optional)
 *   io.mergify?(method, path, body?) -> Mergify API JSON (only with --mergify)
 *   io.writeJson(name, value)   -> path of the written file
 *   io.log(line), io.now(), io.sleep(ms)
 *
 * Safety rules enforced here (not left to the operator):
 * - A snapshot of the ruleset, switches and queue state is written before the
 *   first change, in dry runs too.
 * - Every bypass list the flows write holds at most one actor, and never the
 *   queue App together with another one ("never simultaneous merge authority").
 * - Cutover swaps the bypass actor in ONE ruleset update. Rollback first
 *   removes the queue App (the fence), confirms report-only, then restores the
 *   previous actor in a second update.
 * - Every ruleset write is read back: the rules, conditions and enforcement
 *   must be unchanged and the bypass list must equal the planned one.
 * - Only Integration (GitHub App) actors may be written; users, teams, roles,
 *   organisation admins, deploy keys and denied Apps are refused.
 */

export const QUEUE_VAR = 'QUEUE_ENABLED';
// Inventory both sides of a handback. Mergify can still see trial-only PRs on rollback.
export const DEFAULT_QUEUE_LABELS = ['queue', 'mergify-trial'];

export class HandbackError extends Error {}

/** `Integration:6010683[:always|exempt]` -> bypass actor. `none` -> null. */
export function parseActor(spec, defaultMode = 'always') {
  if (spec === 'none') return null;
  const m = /^Integration:(\d+)(?::(always|exempt|pull_request))?$/.exec(String(spec ?? ''));
  if (!m) throw new HandbackError(`bad actor "${spec}": expected Integration:<app id>[:always|exempt] or none`);
  return { actor_id: Number(m[1]), actor_type: 'Integration', bypass_mode: m[2] ?? defaultMode };
}

export const actorKey = (a) => `${a.actor_type}:${a.actor_id ?? 'null'}`;
export const sameActor = (a, b) => actorKey(a) === actorKey(b);
/** Same actor and same bypass mode (a no-op write). */
export const sameGrant = (a, b) => sameActor(a, b) && a.bypass_mode === b.bypass_mode;
export const describeActors = (list) => (list.length ? list.map((a) => `${actorKey(a)}(${a.bypass_mode})`).join(', ') : 'none');

/** Normalises bypass actors to the three fields the API takes. */
export function cleanActors(list) {
  return (list ?? []).map((a) => ({ actor_id: a.actor_id ?? null, actor_type: a.actor_type, bypass_mode: a.bypass_mode }));
}

/**
 * Refuses a bypass list that grants anything but one GitHub App.
 * @param {Array} list planned bypass actors
 * @param {{ deniedAppIds?: number[] }} ctx
 */
export function assertSafeBypass(list, { deniedAppIds = [] } = {}) {
  if (list.length > 1) {
    throw new HandbackError(`refusing a bypass list with ${list.length} actors (${describeActors(list)}): never simultaneous merge authority`);
  }
  for (const a of list) {
    if (a.actor_type !== 'Integration') throw new HandbackError(`refusing bypass actor ${actorKey(a)}: only GitHub Apps (Integration) may bypass main`);
    if (deniedAppIds.includes(a.actor_id)) throw new HandbackError(`refusing bypass actor ${actorKey(a)}: App is on the deny list`);
  }
}

/** The repository ruleset that protects the default branch (included and not excluded). */
export function findMainRuleset(rulesets) {
  // Pathname fnmatch as GitHub rulesets use it: only a whole-segment ** crosses '/'.
  const star = (m, i, s) => {
    if (m === '?') return '[^/]';
    const whole = m === '**' && (i === 0 || s[i - 1] === '/') && (i + 2 === s.length || s[i + 2] === '/');
    return whole ? '.*' : '[^/]*';
  };
  const glob = (p) => new RegExp(`^${p.replace(/\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m, i, s) => (/^[*?]/.test(m) ? star(m, i, s) : `\\${m}`))}$`);
  const onMain = (list) => list.some((p) => p === '~DEFAULT_BRANCH' || p === '~ALL' || glob(p).test('refs/heads/main'));
  const hits = rulesets.filter((r) => {
    if (r.target !== 'branch' || r.enforcement !== 'active' || r.source_type !== 'Repository') return false;
    return onMain(r.conditions?.ref_name?.include ?? []) && !onMain(r.conditions?.ref_name?.exclude ?? []);
  });
  if (hits.length !== 1) {
    throw new HandbackError(`expected exactly one active repository ruleset on main, found ${hits.length}${hits.length ? ` (${hits.map((r) => r.id).join(', ')})` : ''}; pass --ruleset-id`);
  }
  return hits[0];
}

const stripNulls = (v) => {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== null && v[k] !== undefined) out[k] = stripNulls(v[k]);
    return out;
  }
  return v;
};
const canon = (v) => JSON.stringify(stripNulls(v));
const rulesKey = (rules) => canon([...(rules ?? [])].sort((a, b) => a.type.localeCompare(b.type)));

/**
 * Compares a read-back ruleset with the one before the write. Returns the list
 * of differences (empty = as planned).
 */
export function verifyReadback(before, after, expectedBypass) {
  const diffs = [];
  if (rulesKey(before.rules) !== rulesKey(after.rules)) diffs.push('rules changed');
  if (canon(before.conditions) !== canon(after.conditions)) diffs.push('conditions changed');
  if (before.enforcement !== after.enforcement) diffs.push(`enforcement ${before.enforcement} -> ${after.enforcement}`);
  if (before.target !== after.target) diffs.push('target changed');
  const want = cleanActors(expectedBypass).map(canon).sort();
  const got = cleanActors(after.bypass_actors).map(canon).sort();
  if (canon(want) !== canon(got)) diffs.push(`bypass is ${describeActors(cleanActors(after.bypass_actors))}, expected ${describeActors(cleanActors(expectedBypass))}`);
  return diffs;
}

/** Required status-check contexts of a ruleset, for the report. */
export function requiredChecks(ruleset) {
  const r = (ruleset.rules ?? []).find((x) => x.type === 'required_status_checks');
  return (r?.parameters?.required_status_checks ?? []).map((c) => c.context);
}

/**
 * Cutover plan: one update that replaces the previous actor with the queue App.
 * Returns { noop, next } or throws.
 */
export function planCutover(current, queueActor, ctx = {}) {
  const cur = cleanActors(current);
  if (cur.length === 1 && sameGrant(cur[0], queueActor)) return { noop: true, previous: [], next: cur };
  // The queue App alone with another bypass mode: rewrite the mode, no other writer involved.
  if (cur.length === 1 && sameActor(cur[0], queueActor)) {
    assertSafeBypass([queueActor], ctx);
    return { noop: false, previous: [], next: [queueActor] };
  }
  if (cur.some((a) => sameActor(a, queueActor))) {
    throw new HandbackError(`main already lists the queue App next to ${describeActors(cur.filter((a) => !sameActor(a, queueActor)))}: fix by hand, then rerun`);
  }
  if (cur.length > 1) throw new HandbackError(`main has ${cur.length} bypass actors (${describeActors(cur)}); expected at most one previous writer`);
  const next = [queueActor];
  assertSafeBypass(next, { queueActor, ...ctx });
  return { noop: false, previous: cur, next };
}

/**
 * Rollback plan: fence first (queue App removed, nothing else added), then the
 * previous actor. Throws when the previous actor is the queue App, or when the
 * current list already holds the queue App together with another actor.
 */
export function planRollback(current, queueActor, previous, ctx = {}) {
  const cur = cleanActors(current);
  const prev = cleanActors(previous);
  if (prev.some((a) => sameActor(a, queueActor))) throw new HandbackError('the actor to restore is the queue App itself');
  const others = cur.filter((a) => !sameActor(a, queueActor));
  const hasQueue = others.length !== cur.length;
  if (hasQueue && others.length) {
    throw new HandbackError(`main lists the queue App together with ${describeActors(others)}: simultaneous merge authority, fix by hand`);
  }
  if (!hasQueue && others.length && prev.length && others.every((a) => prev.some((p) => sameGrant(a, p)))) {
    return { noop: true, fence: cur, restore: cur };
  }
  if (!hasQueue && !others.length && !prev.length) return { noop: true, fence: [], restore: [] };
  // The actor to restore already holds the bypass with another mode: fence and restore rewrite it.
  if (!hasQueue && others.length && !others.every((a) => prev.some((p) => sameActor(a, p)))) {
    throw new HandbackError(`main's bypass is ${describeActors(others)}, neither the queue App nor the actor to restore; fix by hand`);
  }
  assertSafeBypass(prev, { queueActor, ...ctx });
  return { noop: false, fence: [], restore: prev };
}

/** Bounds for --tick-timeout, in seconds. The idle alarm ticks every 60 s. */
export const TICK_TIMEOUT_BOUNDS_S = Object.freeze({ min: 30, max: 3600 });

/** Refuses a tick timeout that is not a whole number of seconds within the bounds. */
export function assertTickTimeoutMs(ms) {
  const s = ms / 1000;
  if (!Number.isInteger(s) || s < TICK_TIMEOUT_BOUNDS_S.min || s > TICK_TIMEOUT_BOUNDS_S.max) {
    throw new HandbackError(`tick timeout must be whole seconds from ${TICK_TIMEOUT_BOUNDS_S.min} to ${TICK_TIMEOUT_BOUNDS_S.max}, got ${s}`);
  }
}

/**
 * Refuses a Worker /status that serves another repository (a wrong
 * --worker-url, such as the sandbox Worker). An unreadable status passes:
 * callers treat that as unknown, and a rollback must still fence a dead Worker.
 */
export function assertWorkerRepo(status, repo) {
  if (!status || status.error) return;
  if (typeof status.repo !== 'string' || !status.repo) throw new HandbackError(`Worker /status does not name its repository, so it cannot be confirmed to serve ${repo}`);
  if (status.repo.toLowerCase() !== repo.toLowerCase()) throw new HandbackError(`Worker /status serves ${status.repo}, not ${repo}; check --worker-url`);
}

/** Refuses a Worker /status that has a manual or safety pause set: no batch would start after cutover. */
export function assertNotPaused(status) {
  const p = status?.pause ?? {};
  const set = ['manual', 'safety'].filter((k) => p[k]);
  if (!set.length) return;
  const how = [];
  if (p.manual) how.push('a manual pause clears with /control {"command":"resume"}');
  if (p.safety) how.push('a safety pause needs human review, then /control {"command":"resume","scope":"safety"}, which adopts the current main');
  throw new HandbackError(`the Worker has a ${set.join(' and ')} pause set (${set.map((k) => JSON.stringify(p[k])).join(', ')}), so no batch would start; ${how.join('; ')}; then rerun cutover`);
}

/** True when `status` shows a successful tick after `sinceMs` that read QUEUE_ENABLED as `expected`. */
export function tickConfirms(status, sinceMs, expected) {
  const t = status?.lastTick;
  return Boolean(t && t.ok && t.at > sinceMs && status.queueEnabled === expected);
}

/**
 * In-flight queue entries: every PR in a Worker batch plus the PRs the Worker
 * reports as queued or testing, joined with GitHub's PR state.
 * @param {object|null} status Worker /status
 * @param {Map<number, object>} prs GitHub PR objects by number
 * @param {string} mainSha
 * @param {{ handingBack?: boolean }} [opts] true once the queue bot is fenced (rollback)
 */
export function inFlight(status, prs, mainSha, { handingBack = false } = {}) {
  // One row per (PR, batch): a PR in a testing batch and in a later rebuilt
  // batch is two entries to reconcile, not one.
  const rows = new Map();
  const inBatch = new Set();
  for (const b of status?.batches ?? []) {
    for (const pr of b.prs) {
      rows.set(`${pr}:${b.id}`, { pr, batch: b.id, batchStatus: b.status, ref: b.ref });
      inBatch.add(pr);
    }
  }
  for (const p of status?.prs ?? []) {
    if (/^(queued|testing|merging|building)/i.test(p.status) && !inBatch.has(p.pr)) rows.set(`${p.pr}:`, { pr: p.pr, batch: null, batchStatus: p.status, ref: null });
  }
  return [...rows.values()]
    .sort((a, b) => a.pr - b.pr || String(a.batch).localeCompare(String(b.batch)))
    .map((r) => {
      const g = prs.get(r.pr);
      let state = 'unknown';
      let action = 'read the PR on GitHub';
      if (g) {
        if (g.merged_at) {
          state = 'merged';
          action = `landed as ${String(g.merge_commit_sha).slice(0, 10)}; check it is in main (${String(mainSha).slice(0, 10)}) and not merged twice`;
        } else if (g.state === 'open') {
          state = 'open';
          action = handingBack ? 'not merged: requeue it with the restored writer (admission label / requeue command)' : 'not merged: still in the queue bot\'s queue';
        } else {
          state = 'closed';
          action = 'closed unmerged: nothing to requeue';
        }
      }
      return { ...r, state, action, title: g?.title ?? null, head: g?.head?.sha ?? null };
    });
}
