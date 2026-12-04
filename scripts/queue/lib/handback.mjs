/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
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
export const describeActors = (list) => (list.length ? list.map((a) => `${actorKey(a)}(${a.bypass_mode})`).join(', ') : 'none');

/** Normalises bypass actors to the three fields the API takes. */
export function cleanActors(list) {
  return (list ?? []).map((a) => ({ actor_id: a.actor_id ?? null, actor_type: a.actor_type, bypass_mode: a.bypass_mode }));
}

/**
 * Refuses a bypass list that grants anything but one GitHub App.
 * @param {Array} list planned bypass actors
 * @param {{ queueActor: object, deniedAppIds?: number[] }} ctx
 */
export function assertSafeBypass(list, { queueActor, deniedAppIds = [] }) {
  if (list.length > 1) {
    throw new HandbackError(`refusing a bypass list with ${list.length} actors (${describeActors(list)}): never simultaneous merge authority`);
  }
  for (const a of list) {
    if (a.actor_type !== 'Integration') throw new HandbackError(`refusing bypass actor ${actorKey(a)}: only GitHub Apps (Integration) may bypass main`);
    if (deniedAppIds.includes(a.actor_id)) throw new HandbackError(`refusing bypass actor ${actorKey(a)}: App is on the deny list`);
  }
  if (list.some((a) => sameActor(a, queueActor)) && list.length > 1) {
    throw new HandbackError('refusing a bypass list with the queue App next to another actor');
  }
}

/** The repository ruleset that protects the default branch. */
export function findMainRuleset(rulesets) {
  const hits = rulesets.filter((r) => {
    if (r.target !== 'branch' || r.enforcement !== 'active' || r.source_type !== 'Repository') return false;
    const inc = r.conditions?.ref_name?.include ?? [];
    return inc.includes('~DEFAULT_BRANCH') || inc.includes('refs/heads/main');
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
  if (cur.length === 1 && sameActor(cur[0], queueActor)) return { noop: true, previous: [], next: cur };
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
  if (!hasQueue && others.length && prev.length && others.every((a) => prev.some((p) => sameActor(a, p)))) {
    return { noop: true, fence: cur, restore: cur };
  }
  if (!hasQueue && !others.length && !prev.length) return { noop: true, fence: [], restore: [] };
  if (!hasQueue && others.length) {
    throw new HandbackError(`main's bypass is ${describeActors(others)}, neither the queue App nor the actor to restore; fix by hand`);
  }
  assertSafeBypass(prev, { queueActor, ...ctx });
  return { noop: false, fence: [], restore: prev };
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
  const rows = new Map();
  for (const b of status?.batches ?? []) {
    for (const pr of b.prs) rows.set(pr, { pr, batch: b.id, batchStatus: b.status, ref: b.ref });
  }
  for (const p of status?.prs ?? []) {
    if (/^(queued|testing|merging|building)/i.test(p.status) && !rows.has(p.pr)) rows.set(p.pr, { pr: p.pr, batch: null, batchStatus: p.status, ref: null });
  }
  return [...rows.values()]
    .sort((a, b) => a.pr - b.pr)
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

const ts = (io) => new Date(io.now()).toISOString();

/** Reads everything the snapshot holds. Never mutates. */
export async function readState(io, opts) {
  const { repo, rulesetId, queueLabels = DEFAULT_QUEUE_LABELS } = opts;
  const repoInfo = await io.gh('GET', `repos/${repo}`);
  const base = repoInfo.default_branch;
  let ruleset;
  if (rulesetId) ruleset = await io.gh('GET', `repos/${repo}/rulesets/${rulesetId}`);
  else {
    const list = await io.gh('GET', `repos/${repo}/rulesets?includes_parents=false&per_page=100`);
    const full = [];
    for (const r of list) if (r.target === 'branch') full.push(await io.gh('GET', `repos/${repo}/rulesets/${r.id}`));
    ruleset = findMainRuleset(full);
  }
  let queueEnabled = null;
  try {
    queueEnabled = (await io.gh('GET', `repos/${repo}/actions/variables/${QUEUE_VAR}`)).value;
  } catch (err) {
    if (!/404|Not Found/.test(String(err?.message ?? err))) throw err;
  }
  const mainSha = (await io.gh('GET', `repos/${repo}/commits/${base}`)).sha;
  const labelled = new Map();
  for (const label of queueLabels) {
    const issues = await io.gh('GET', `repos/${repo}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`);
    for (const i of issues) if (i.pull_request) labelled.set(i.number, { pr: i.number, title: i.title, labels: i.labels.map((l) => l.name) });
  }
  let status = null;
  let statusError = null;
  try {
    status = await io.status();
  } catch (err) {
    statusError = String(err?.message ?? err);
  }
  let mergify = null;
  if (io.mergify) {
    try {
      mergify = await io.mergify('GET', `repos/${repo}/merge-queue/pause`);
    } catch (err) {
      mergify = { error: String(err?.message ?? err) };
    }
  }
  return { at: ts(io), repo, base, mainSha, ruleset, queueEnabled, queueLabelled: [...labelled.values()].sort((a, b) => a.pr - b.pr), status, statusError, mergify };
}

async function prMap(io, repo, numbers) {
  const m = new Map();
  for (const n of numbers) m.set(n, await io.gh('GET', `repos/${repo}/pulls/${n}`));
  return m;
}

async function writeBypass(io, ctx, before, next, label) {
  const { repo, report } = ctx;
  const t0 = io.now();
  await io.gh('PUT', `repos/${repo}/rulesets/${before.id}`, { bypass_actors: cleanActors(next) });
  const after = await io.gh('GET', `repos/${repo}/rulesets/${before.id}`);
  const diffs = verifyReadback(before, after, next);
  const step = {
    step: label,
    at: new Date(t0).toISOString(),
    ms: io.now() - t0,
    readback: { bypass: cleanActors(after.bypass_actors), requiredChecks: requiredChecks(after), rules: (after.rules ?? []).map((r) => r.type), updated_at: after.updated_at },
    diffs,
  };
  report.steps.push(step);
  io.log(`${ts(io)} ${label}: bypass now ${describeActors(cleanActors(after.bypass_actors))}; required checks [${requiredChecks(after).join(', ')}] (${step.ms} ms)`);
  if (diffs.length) throw new HandbackError(`${label}: read-back differs: ${diffs.join('; ')}`);
  return after;
}

async function setQueueEnabled(io, ctx, value) {
  const { repo, report } = ctx;
  const t0 = io.now();
  try {
    await io.gh('PATCH', `repos/${repo}/actions/variables/${QUEUE_VAR}`, { name: QUEUE_VAR, value });
  } catch (err) {
    if (!/404|Not Found/.test(String(err?.message ?? err))) throw err;
    await io.gh('POST', `repos/${repo}/actions/variables`, { name: QUEUE_VAR, value });
  }
  const back = (await io.gh('GET', `repos/${repo}/actions/variables/${QUEUE_VAR}`)).value;
  report.steps.push({ step: `set ${QUEUE_VAR}=${value}`, at: new Date(t0).toISOString(), ms: io.now() - t0, readback: back });
  io.log(`${ts(io)} ${QUEUE_VAR} read back as "${back}"`);
  if (back !== value) throw new HandbackError(`${QUEUE_VAR} reads "${back}" after setting "${value}"`);
  return t0;
}

async function awaitTick(io, ctx, sinceMs, expected) {
  const { report, tickTimeoutMs = 180_000, pollMs = 5_000 } = ctx;
  const t0 = io.now();
  if (io.poke) {
    try {
      await io.poke();
    } catch (err) {
      io.log(`${ts(io)} poke failed (${String(err?.message ?? err).slice(0, 120)}); waiting for the alarm tick`);
    }
  }
  let last = null;
  while (io.now() - t0 <= tickTimeoutMs) {
    try {
      last = await io.status();
    } catch (err) {
      last = { error: String(err?.message ?? err) };
    }
    if (tickConfirms(last, sinceMs, expected)) {
      const step = { step: `tick reads ${QUEUE_VAR}=${expected}`, at: new Date(t0).toISOString(), ms: io.now() - t0, readback: { lastTick: last.lastTick, queueEnabled: last.queueEnabled, pause: last.pause, batches: last.batches } };
      report.steps.push(step);
      io.log(`${ts(io)} Worker tick at ${new Date(last.lastTick.at).toISOString()} read ${QUEUE_VAR}=${expected} (${expected ? 'active' : 'report-only'}), ${step.ms} ms after the switch`);
      return last;
    }
    await io.sleep(pollMs);
  }
  report.steps.push({ step: `tick reads ${QUEUE_VAR}=${expected}`, at: new Date(t0).toISOString(), ms: io.now() - t0, timeout: true, readback: last });
  throw new HandbackError(`no healthy Worker tick read ${QUEUE_VAR}=${expected} within ${Math.round(tickTimeoutMs / 1000)} s`);
}

function mergifyNote(action, repo) {
  return action === 'pause'
    ? `Mergify: pause it before the swap (dashboard, \`mergify queue pause --reason ...\`, or PUT https://api.mergify.com/v1/repos/${repo}/merge-queue/pause) and confirm it stopped merging. Rerun with --mergify to do it here.`
    : `Mergify: resume it (dashboard, \`mergify queue unpause\`, or DELETE https://api.mergify.com/v1/repos/${repo}/merge-queue/pause) and confirm it owns the queue. Rerun with --mergify to do it here.`;
}

async function mergifyPause(io, ctx, pause) {
  const { repo, report } = ctx;
  const t0 = io.now();
  if (pause) await io.mergify('PUT', `repos/${repo}/merge-queue/pause`, { reason: 'queue bot cutover (scripts/queue/handback.mjs)' });
  else await io.mergify('DELETE', `repos/${repo}/merge-queue/pause`);
  const back = await io.mergify('GET', `repos/${repo}/merge-queue/pause`);
  report.steps.push({ step: pause ? 'pause Mergify' : 'resume Mergify', at: new Date(t0).toISOString(), ms: io.now() - t0, readback: back });
  io.log(`${ts(io)} Mergify paused=${back?.paused}`);
  if (Boolean(back?.paused) !== pause) throw new HandbackError(`Mergify reads paused=${back?.paused}`);
}

/**
 * Runs `cutover` or `rollback`. Dry run unless `opts.apply`.
 * @returns {Promise<object>} the report (also written through io.writeJson)
 */
export async function runHandback(io, opts) {
  const { command, repo, queueActor, apply = false, mergify = false, deniedAppIds = [] } = opts;
  if (command !== 'cutover' && command !== 'rollback' && command !== 'status') throw new HandbackError(`unknown command ${command}`);
  const report = { command, repo, apply, startedAt: ts(io), steps: [], inFlight: [], notes: [] };
  const ctx = { ...opts, report };
  const fail = async (err) => {
    report.error = String(err?.message ?? err);
    if (report.steps.some((s) => s.step.startsWith('fence')) && !report.steps.some((s) => s.step.startsWith('restore'))) {
      report.leftFenced = true;
      io.log('stopped after the fence: main has no queue App bypass and the previous actor is NOT restored; fix the cause and rerun rollback (it resumes from the fenced state), or restore by hand');
    }
    report.finishedAt = ts(io);
    report.reportFile = await io.writeJson(`${command}-report`, report);
    throw err;
  };

  let state;
  try {
    state = await readState(io, opts);
  } catch (err) {
    return fail(err);
  }
  report.snapshotFile = await io.writeJson(`${command}-snapshot`, { ...state, apply, command });
  const before = state.ruleset;
  const current = cleanActors(before.bypass_actors);
  io.log(`${state.at} ${repo}: ruleset ${before.id} "${before.name}", bypass ${describeActors(current)}, ${QUEUE_VAR}=${state.queueEnabled ?? '(unset)'}, main ${state.mainSha.slice(0, 10)}`);
  io.log(`snapshot: ${report.snapshotFile}`);
  if (state.statusError) io.log(`Worker /status unreachable: ${state.statusError}`);

  const listInFlight = async (status, handingBack = false) => {
    const nums = new Set([...(status?.batches ?? []).flatMap((b) => b.prs), ...(status?.prs ?? []).filter((p) => /^(queued|testing|merging|building)/i.test(p.status)).map((p) => p.pr)]);
    const rows = inFlight(status, await prMap(io, repo, [...nums]), state.mainSha, { handingBack });
    for (const r of rows) io.log(`  in flight: #${r.pr} batch=${r.batch ?? '-'} ${r.batchStatus} github=${r.state}: ${r.action}`);
    if (!rows.length) io.log('  in flight: none');
    return rows;
  };

  try {
    if (command === 'status') {
      report.inFlight = await listInFlight(state.status);
    } else if (command === 'cutover') {
      const plan = planCutover(current, queueActor, { deniedAppIds });
      report.plan = { previous: plan.previous, next: plan.next, noop: plan.noop };
      io.log(`plan: bypass ${describeActors(current)} -> ${describeActors(plan.next)} in one update; then ${QUEUE_VAR}=true`);
      if (!mergify) report.notes.push(mergifyNote('pause', repo));
      if (!apply) {
        io.log('dry run: nothing changed (pass --apply)');
      } else {
        if (mergify) await mergifyPause(io, ctx, true);
        else io.log(mergifyNote('pause', repo));
        if (!plan.noop) await writeBypass(io, ctx, before, plan.next, 'swap bypass to the queue App');
        else io.log('bypass already lists only the queue App; not rewritten');
        const since = await setQueueEnabled(io, ctx, 'true');
        const s = await awaitTick(io, ctx, since, true);
        report.inFlight = await listInFlight(s);
      }
    } else {
      let previous = opts.previous;
      if (previous === undefined) throw new HandbackError('rollback needs --restore-from <cutover snapshot> or --previous-actor');
      const plan = planRollback(current, queueActor, previous, { deniedAppIds });
      report.plan = { fence: plan.fence, restore: plan.restore, noop: plan.noop };
      io.log(`plan: bypass ${describeActors(current)} -> ${describeActors(plan.fence)} (fence), ${QUEUE_VAR}=false, report-only tick, then -> ${describeActors(plan.restore)}`);
      io.log('in-flight entries before the fence:');
      report.inFlightBefore = await listInFlight(state.status, true);
      if (!mergify) report.notes.push(mergifyNote('resume', repo));
      if (!apply) {
        io.log('dry run: nothing changed (pass --apply)');
      } else if (plan.noop) {
        io.log('bypass already holds only the actor to restore; nothing to do');
      } else {
        const fenced = await writeBypass(io, ctx, before, plan.fence, 'fence: remove the queue App');
        const since = await setQueueEnabled(io, ctx, 'false');
        const s = await awaitTick(io, ctx, since, false);
        io.log('in-flight entries after the fence (reconcile each before restoring service):');
        report.inFlight = await listInFlight(s, true);
        const now = await io.gh('GET', `repos/${repo}/commits/${state.base}`);
        report.mainAfterFence = now.sha;
        io.log(`main is ${now.sha.slice(0, 10)} (was ${state.mainSha.slice(0, 10)} at the snapshot)`);
        await writeBypass(io, ctx, fenced, plan.restore, 'restore the previous actor');
        if (mergify) await mergifyPause(io, ctx, false);
        else io.log(mergifyNote('resume', repo));
        const requeue = state.queueLabelled.filter((p) => !report.inFlight.some((r) => r.pr === p.pr && r.state !== 'open'));
        report.requeue = requeue;
        if (requeue.length) io.log(`queue-labelled open PRs to check in the restored queue: ${requeue.map((p) => `#${p.pr}`).join(', ')}`);
      }
    }
  } catch (err) {
    return fail(err);
  }
  report.finishedAt = ts(io);
  report.reportFile = await io.writeJson(`${command}-report`, report);
  io.log(`report: ${report.reportFile}`);
  return report;
}

/** The bypass list to restore, from a cutover snapshot written by this script. */
export function previousFromSnapshot(snapshot, queueActor) {
  if (snapshot?.command !== 'cutover' || !snapshot.ruleset) throw new HandbackError('--restore-from must be a cutover snapshot written by this script');
  const list = cleanActors(snapshot.ruleset.bypass_actors).filter((a) => !sameActor(a, queueActor));
  if (list.length !== cleanActors(snapshot.ruleset.bypass_actors).length) throw new HandbackError('the cutover snapshot already listed the queue App; it is not a pre-cutover state');
  return list;
}
