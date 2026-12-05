/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cutover / rollback flows for scripts/queue/handback.mjs. All I/O goes through
 * the injected `io` (see ./handback-plan.mjs for the contract and the safety
 * rules); the pure plans and checks live in ./handback-plan.mjs.
 */

import {
  DEFAULT_QUEUE_LABELS,
  HandbackError,
  QUEUE_VAR,
  assertNotPaused,
  assertTickTimeoutMs,
  assertWorkerRepo,
  cleanActors,
  describeActors,
  findMainRuleset,
  inFlight,
  planCutover,
  planRollback,
  requiredChecks,
  sameActor,
  tickConfirms,
  verifyReadback,
} from './handback-plan.mjs';

export * from './handback-plan.mjs';

const ts = (io) => new Date(io.now()).toISOString();

/** Reads everything the snapshot holds. Never mutates. */
export async function readState(io, opts) {
  const { repo, rulesetId, queueLabels = DEFAULT_QUEUE_LABELS } = opts;
  const repoInfo = await io.gh('GET', `repos/${repo}`);
  const base = repoInfo.default_branch;
  let ruleset;
  // An explicit id must pass the same main-ruleset check as the automatic pick.
  if (rulesetId) ruleset = findMainRuleset([await io.gh('GET', `repos/${repo}/rulesets/${rulesetId}`)]);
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
    for (let page = 1; ; page++) {
      const issues = await io.gh('GET', `repos/${repo}/issues?state=open&per_page=100&page=${page}&labels=${encodeURIComponent(label)}`);
      for (const i of issues) if (i.pull_request) labelled.set(i.number, { pr: i.number, title: i.title, labels: i.labels.map((l) => l.name) });
      if (issues.length < 100) break;
    }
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

async function writeBypass(io, ctx, before, next, label, sentFlag) {
  const { repo, report } = ctx;
  const t0 = io.now();
  await io.gh('PUT', `repos/${repo}/rulesets/${before.id}`, { bypass_actors: cleanActors(next) });
  // Accepted by GitHub: from here a failure leaves the write's outcome to read back.
  if (sentFlag) report[sentFlag] = true;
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
    assertWorkerRepo(last, ctx.repo);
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
  if (opts.tickTimeoutMs !== undefined) assertTickTimeoutMs(opts.tickTimeoutMs);
  const report = { command, repo, apply, startedAt: ts(io), steps: [], inFlight: [], notes: [] };
  const ctx = { ...opts, report };
  const fail = async (err) => {
    report.error = String(err?.message ?? err);
    // Only a fence whose read-back matched the plan proves main has no queue App bypass.
    const fence = report.steps.find((s) => s.step.startsWith('fence'));
    const restored = report.steps.some((s) => s.step.startsWith('restore') && !s.diffs?.length);
    if (fence && fence.diffs?.length) {
      report.fenceVerified = false;
      io.log('the fence read-back did not match the plan: main may STILL list the queue App; read the ruleset back before anything else');
    } else if (fence && report.restoreSent && !restored) {
      report.fenceVerified = true;
      report.restoreUnknown = true;
      io.log('the restore was sent but not confirmed: read the ruleset back before restoring by hand (it may already be in place)');
    } else if (fence && !report.restoreSent) {
      report.fenceVerified = true;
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
  try {
    assertWorkerRepo(state.status, repo);
    // A retained pause would leave cutover "confirmed" with no batch starting.
    if (command === 'cutover' && apply) {
      // The dead-Worker pass is for rollback's fence; cutover must see the Worker's repo before writing.
      if (!state.status) throw new HandbackError(`Worker /status is unreadable (${state.statusError}), so it cannot be confirmed to serve ${repo}; cutover writes nothing`);
      assertNotPaused(state.status);
    }
  } catch (err) {
    return fail(err);
  }

  const listInFlight = async (status, handingBack = false) => {
    if (!status) {
      io.log('  in flight: UNKNOWN (Worker /status was unreadable); reconcile from GitHub and the Worker log, not from this list');
      return null;
    }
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
        assertNotPaused(s);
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
      if (!report.inFlightBefore) report.notes.push('in-flight entries before the fence are unknown: Worker /status was unreadable at the snapshot');
      if (!mergify) report.notes.push(mergifyNote('resume', repo));
      if (!apply) {
        io.log('dry run: nothing changed (pass --apply)');
      } else if (plan.noop) {
        // The ruleset is already handed back; finish the rest of the handback.
        io.log('bypass already holds only the actor to restore; not rewritten');
        if (state.queueEnabled !== 'false') {
          const since = await setQueueEnabled(io, ctx, 'false');
          report.inFlight = await listInFlight(await awaitTick(io, ctx, since, false), true);
        } else if (!state.status) {
          report.inFlight = null;
          report.notes.push(`${QUEUE_VAR} reads false but Worker /status was unreadable: its report-only state is unconfirmed`);
        } else if (!tickConfirms(state.status, 0, false)) {
          // Neither the variable nor a bare queueEnabled proves a healthy report-only tick: wait for one.
          report.inFlight = await listInFlight(await awaitTick(io, ctx, io.now(), false), true);
        } else {
          report.inFlight = await listInFlight(state.status, true);
        }
        if (mergify && state.mergify?.paused !== false) await mergifyPause(io, ctx, false);
        else if (!mergify) io.log(mergifyNote('resume', repo));
      } else {
        const fenced = await writeBypass(io, ctx, before, plan.fence, 'fence: remove the queue App');
        const since = await setQueueEnabled(io, ctx, 'false');
        const s = await awaitTick(io, ctx, since, false);
        io.log('in-flight entries after the fence (reconcile each before restoring service):');
        report.inFlight = await listInFlight(s, true);
        const now = await io.gh('GET', `repos/${repo}/commits/${state.base}`);
        report.mainAfterFence = now.sha;
        io.log(`main is ${now.sha.slice(0, 10)} (was ${state.mainSha.slice(0, 10)} at the snapshot)`);
        await writeBypass(io, ctx, fenced, plan.restore, 'restore the previous actor', 'restoreSent');
        if (mergify) await mergifyPause(io, ctx, false);
        else io.log(mergifyNote('resume', repo));
        const requeue = state.queueLabelled.filter((p) => !(report.inFlight ?? []).some((r) => r.pr === p.pr && r.state !== 'open'));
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
export function previousFromSnapshot(snapshot, queueActor, repo) {
  if (snapshot?.command !== 'cutover' || !snapshot.ruleset) throw new HandbackError('--restore-from must be a cutover snapshot written by this script');
  if (typeof snapshot.repo !== 'string' || snapshot.repo.toLowerCase() !== String(repo ?? '').toLowerCase()) {
    throw new HandbackError(`--restore-from is a snapshot of ${snapshot.repo ?? '(no repo)'}, not ${repo}`);
  }
  const list = cleanActors(snapshot.ruleset.bypass_actors).filter((a) => !sameActor(a, queueActor));
  if (list.length !== cleanActors(snapshot.ruleset.bypass_actors).length) throw new HandbackError('the cutover snapshot already listed the queue App; it is not a pre-cutover state');
  return list;
}
