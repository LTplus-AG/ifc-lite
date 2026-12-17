/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `plan` passes for `/queue` commands (C-6) and Grok budgets (G-5). Both
 * run before the queue state machine, so a hold, release, approval or resume
 * takes effect in the same tick: label changes are applied to this tick's
 * copy of the PR (`PlanContext.patchPr`) as well as emitted as `label`
 * actions for GitHub.
 */

import { batchSizeText } from './batching.js';
import { evaluateBudgets, grokRetryAllowed } from './budgets.js';
import { authorize, commandLabel, HOOK_VERDICTS, orderCommands, type QueueCommand } from './commands.js';
import { isQueueLabelled } from './order.js';
import type { PlanContext } from './plan-context.js';
import { activePause, emptyGrokMemory, type Action, type Command, type GrokMemory, type PrState } from './world.js';

function grokMem(ctx: PlanContext): GrokMemory {
  ctx.mem.grok ??= emptyGrokMemory();
  return ctx.mem.grok;
}

/** A reply never contains a line the command parser would read as a command. */
export function safeReply(text: string): string {
  return text
    .split('\n')
    .map((l) => (/^\s*\/queue/i.test(l) ? `> ${l}` : l))
    .join('\n');
}

/** Appends a hidden comment-id tag so crash recovery verifies reply delivery uniquely (#13786). */
export function tagReply(body: string, inReplyTo: number): string {
  return `${body}\n<!-- queue-bot:reply-to=${inReplyTo} -->`;
}

function reply(ctx: PlanContext, cmd: Command, text: string, confirms?: Extract<Action, { kind: 'comment' }>['confirms']): void {
  ctx.emit({ kind: 'comment', target: cmd.target, inReplyTo: cmd.commentId, body: tagReply(safeReply(text), cmd.commentId), confirms });
}

function setHoldLabel(ctx: PlanContext, pr: PrState, on: boolean): void {
  const hold = ctx.policy.labels.hold;
  if (pr.labels.includes(hold) === on) return;
  ctx.mutate({ kind: 'label', pr: pr.number, add: on ? [hold] : [], remove: on ? [] : [hold] });
  ctx.patchPr(pr.number, (p) => ({ ...p, labels: on ? [...p.labels, hold] : p.labels.filter((l) => l !== hold) }));
}

/** Applies every unprocessed command, oldest first. Each gets at most one reply. */
export function applyCommands(ctx: PlanContext): void {
  const lastHoldRange = new Map<number, { from: number; to: number }>();
  for (const cmd of orderCommands(ctx.world.commands)) {
    const auth = authorize(cmd, { policy: ctx.policy, killSwitchOn: !ctx.grokAvailable });
    if (auth.kind === 'ignore') continue;
    if (auth.kind !== 'accept') {
      reply(ctx, cmd, auth.reply);
      continue;
    }
    // A PR read in part may hide the label a command acts on (`/queue release` would answer "not on hold"): its
    // commands wait, unapplied and unseen, until it reads in full. `decide` reads only memory, so it applies now,
    // in time (#13704 review).
    if (auth.command.verb !== 'decide' && typeof cmd.target === 'number' && ctx.readInPart(cmd.target)) {
      ctx.deferred.push(cmd.commentId);
      continue;
    }
    const from = ctx.actions.length;
    let text = run(ctx, cmd, auth.command, auth.grokRun);
    if (!ctx.enabled && auth.command.verb !== 'status') text += '\n\n(Report-only mode: the queue bot is not acting yet.)';
    if (auth.note) text += `\n\n${auth.note}`;
    // The reply reports what this command changed; if a change (or an earlier hold write a no-op depends on) fails, the runtime says so instead.
    const to = ctx.actions.length;
    const isHoldVerb = auth.command.verb === 'hold' || auth.command.verb === 'release';
    let confirms = to > from ? { from, to, command: commandLabel(auth.command) } : undefined;
    const refused = ctx.refused.includes(cmd.commentId);
    if (isHoldVerb && typeof cmd.target === 'number') {
      if (to > from) lastHoldRange.set(cmd.target, { from, to });
      else if (ctx.prs.has(cmd.target) && !cmd.holdLabelUnproven && !refused) {
        const dep = lastHoldRange.get(cmd.target);
        if (dep) confirms = { ...dep, command: commandLabel(auth.command) };
      }
    }
    reply(ctx, cmd, text, confirms);
  }
}

function targetPr(ctx: PlanContext, cmd: Command): PrState | null {
  return typeof cmd.target === 'number' ? (ctx.prs.get(cmd.target) ?? null) : null;
}

/** Runs one accepted command; returns the reply text. */
function run(ctx: PlanContext, cmd: Command, c: QueueCommand, grokRun: string | null): string {
  const { mem, world, policy } = ctx;
  const pr = targetPr(ctx, cmd);
  const label = commandLabel(c);
  switch (c.verb) {
    case 'status':
      return statusText(ctx);
    case 'hold': {
      if (!pr) return `\`${label}\`: this PR is not in the queue.`;
      if (pr.labels.includes(policy.labels.hold)) return `#${pr.number} is already on hold.`;
      setHoldLabel(ctx, pr, true);
      return `#${pr.number} is on hold${c.reason ? ` (${c.reason})` : ''}.`;
    }
    case 'release': {
      if (!pr) return `\`${label}\`: this PR is not in the queue.`;
      const g = grokMem(ctx);
      const key = String(pr.number);
      if (g.budgetHolds[key]) {
        if (grokRun !== null) {
          ctx.refused.push(cmd.commentId);
          return `#${pr.number} is on a Grok Bot budget hold; only a comment without the Grok Bot marker can release it.`;
        }
        delete g.budgetHolds[key];
        g.budgetAcks[key] = world.now;
        if (cmd.holdLabelUnproven) {
          return `#${pr.number} Grok Bot budget hold acknowledged, but the hold label was not removed because GitHub's label history could not verify when it was applied. Remove the hold label directly to release.`;
        }
      }
      if (cmd.holdLabelUnproven) {
        return `No action was taken: could not verify when the hold label was applied from GitHub's label history. Remove the hold label directly to release.`;
      }
      if (!pr.labels.includes(policy.labels.hold)) return `#${pr.number} is not on hold.`;
      setHoldLabel(ctx, pr, false);
      return `#${pr.number} is released from hold.`;
    }
    case 'priority': {
      if (!pr) return `\`${label}\`: this PR is not in the queue.`;
      if (c.level === 'normal') delete mem.priorities[String(pr.number)];
      else mem.priorities[String(pr.number)] = c.level;
      return `#${pr.number} now has priority ${c.level}.`;
    }
    case 'retry':
      return retry(ctx, pr, grokRun);
    case 'decide': {
      const d = mem.decisions.find((x) => x.id === c.decisionId);
      if (!d) return `No pending decision \`${c.decisionId}\`.`;
      const forBatchPr =
        typeof cmd.target === 'number' &&
        mem.batches.some(
          (b) =>
            Object.values(b.failures ?? {}).some((f) => f.decisionId === d.id) &&
            b.entries.some((e) => !e.merged && e.pr === cmd.target),
        );
      if (typeof cmd.target === 'number' && d.subject !== cmd.target && !forBatchPr) {
        return `Decision \`${d.id}\` is not about this PR; answer it on its PR or on the queue control issue.`;
      }
      if (!HOOK_VERDICTS[d.hook].includes(c.verdict)) {
        return `\`${c.verdict}\` is not a valid answer to \`${d.hook}\`; use one of ${HOOK_VERDICTS[d.hook].join(', ')}.`;
      }
      // Judged by when it was written, so a stopped tick does not make it late; a default the plan took is recorded (#13724).
      if (d.answer !== null || (d.deadline !== null && (cmd.updatedAt ?? world.now) >= d.deadline)) {
        return `Decision \`${d.id}\` is already settled; this late answer was logged and ignored.`;
      }
      d.answer = c.verdict;
      return `Decision \`${d.id}\` (${d.hook}): ${c.verdict}${c.reason ? ` (${c.reason})` : ''}.`;
    }
    case 'pause': {
      if (mem.pause.manual) return `The queue is already paused: ${mem.pause.manual.reason}.`;
      const reason = c.reason || `paused by ${cmd.author}`;
      mem.pause.manual = { kind: 'manual', source: grokRun === null ? 'command' : 'grok', reason, since: world.now };
      ctx.mutate({ kind: 'pause', scope: 'manual', reason });
      return `Queue paused: ${reason}. No new batch starts; running batches still merge when green.`;
    }
    case 'resume':
      return c.scope === 'safety' ? resumeSafety(ctx, cmd) : resumeManual(ctx, cmd);
    case 'approve-workflows': {
      if (!pr) return `\`${label}\`: this PR is not in the queue.`;
      if (cmd.updatedAt !== undefined && cmd.updatedAt > cmd.createdAt) {
        return 'Not approved: edited comments cannot approve workflow changes. Post a fresh `/queue approve-workflows` comment.';
      }
      if (!cmd.prHeadSha) return 'Not approved: could not tell which head this comment was made on. Comment again.';
      if (pr.approvalUnread) return 'Not approved: a later comment on this PR could not be read and may be a newer approval. Comment again.';
      if (cmd.prHeadSha !== pr.headSha) {
        return `Not approved: the comment was made at ${cmd.prHeadSha.slice(0, 7)}, the PR is now at ${pr.headSha.slice(0, 7)}. Review the new commits and comment again.`;
      }
      // The PR's approval is its latest approval comment, read with this check (read-world.ts): an older one never replaces it (#13768 review).
      if (pr.workflowApproval?.commentId !== cmd.commentId) return 'Not approved: a newer `/queue approve-workflows` comment on this PR decides, or this one is no longer among the comments the queue reads. Comment again.';
      return `Workflow changes in #${pr.number} approved at ${pr.headSha.slice(0, 7)}. This approval carries forward when the queue can verify that the workflow files are unchanged.`;
    }
    case 'train':
      ctx.mutate({ kind: 'startTrain', train: c.train });
      return `Starting the ${c.train} release train.`;
  }
}

function retry(ctx: PlanContext, pr: PrState | null, grokRun: string | null): string {
  if (!pr || !isQueueLabelled(pr, ctx.policy)) return '`/queue retry`: this PR is not in the queue.';
  const e = ctx.mem.entries[String(pr.number)];
  if (!e || e.ejectedHead !== pr.headSha) return `Nothing to retry: #${pr.number} was not ejected at its current head.`;
  if (grokRun !== null) {
    const g = grokMem(ctx);
    if (!grokRetryAllowed(g, pr.number, pr.headSha, ctx.policy)) {
      return `Not retried: Grok Bot used its ${ctx.policy.grok.maxAttemptsPerFinding} retries at this head. A maintainer can retry.`;
    }
    const prev = g.retries[String(pr.number)];
    g.retries[String(pr.number)] = { headSha: pr.headSha, count: prev?.headSha === pr.headSha ? prev.count + 1 : 1 };
  }
  e.ejectedHead = null;
  return `#${pr.number} goes back into the queue at ${pr.headSha.slice(0, 7)}.`;
}

function resumeManual(ctx: PlanContext, cmd: Command): string {
  const { mem } = ctx;
  const safety = mem.pause.safety
    ? ` A safety pause is still on (${mem.pause.safety.reason}); a maintainer lifts it with a comment without the Grok Bot marker: \`/queue resume safety\`.`
    : '';
  if (!mem.pause.manual) return `The queue is not manually paused.${safety}`;
  mem.pause.manual = null;
  ctx.mutate({ kind: 'resume', scope: 'manual', reason: `resumed by ${cmd.author}` });
  return `Queue resumed.${safety}`;
}

function resumeSafety(ctx: PlanContext, cmd: Command): string {
  const { mem, world } = ctx;
  if (!mem.pause.safety) return 'There is no safety pause to lift.';
  const was = mem.pause.safety.reason;
  mem.pause.safety = null;
  if (mem.baseSha !== world.base.sha) {
    mem.baseSha = world.base.sha;
    mem.baseEquivalent = null;
  }
  for (const b of mem.batches) {
    if (b.entries.some((e) => e.merged)) b.lastMergedAt = world.now;
  }
  ctx.mutate({ kind: 'resume', scope: 'safety', reason: `safety pause lifted by ${cmd.author}` });
  const manual = mem.pause.manual ? ` The manual pause (${mem.pause.manual.reason}) is still on.` : '';
  return `Safety pause lifted (${was}). main is adopted at ${world.base.sha.slice(0, 7)}; batches on an older base are rebuilt.${manual}`;
}

function statusText(ctx: PlanContext): string {
  const { mem } = ctx;
  const pause = activePause(mem);
  const lines = [
    `Queue: ${ctx.enabled ? 'enabled' : 'report-only'}; Grok Bot: ${ctx.grokAvailable ? 'on' : 'stopped (kill switch)'}.`,
    `Pause: ${pause ? `${pause.kind} (${pause.reason})` : 'none'}.`,
    `Batches: ${mem.batches.length === 0 ? 'none' : mem.batches.map((b) => `${b.ref} [${b.entries.map((e) => `#${e.pr}`).join(', ')}] ${b.status}`).join('; ')}.`,
    `Admitted and waiting: ${Object.values(mem.entries).filter((e) => e.admitted).length}.`,
    batchSizeText(mem, ctx.policy),
  ];
  return lines.join('\n');
}

/** Puts PRs over a Grok budget on hold, once with a comment, and keeps the label on while they stay over. */
export function applyBudgets(ctx: PlanContext): void {
  const g = grokMem(ctx);
  const prs = [...ctx.prs.values()];
  const breaches = evaluateBudgets(prs, ctx.policy, g, ctx.world.now);
  for (const pr of prs) {
    const key = String(pr.number);
    const breach = breaches.get(pr.number);
    const held = g.budgetHolds[key];
    if (!breach) {
      // Over budget no more and someone removed the label: the hold is over. A label read in part may hide it (#13704 review).
      if (held && !ctx.readInPart(pr.number) && !pr.labels.includes(ctx.policy.labels.hold)) delete g.budgetHolds[key];
      continue;
    }
    if (!held) {
      g.budgetHolds[key] = { reason: breach.reason, since: ctx.world.now };
      if (ctx.enabled) {
        ctx.emit({
          kind: 'comment',
          target: pr.number,
          inReplyTo: null,
          body: safeReply(
            `On hold: Grok Bot budget exceeded, ${breach.reason}. Grok Bot should stop working on this PR. ` +
              'A maintainer lifts the hold with a `/queue release` comment without the Grok Bot marker.',
          ),
        });
      }
    }
    setHoldLabel(ctx, pr, true);
  }
}
