/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared per-tick state for the `plan` passes. */

import type { QueuePolicy } from './policy.js';
import type { Action, BatchMemory, DoMemory, GrokEvent, MutatingAction, PrState, World } from './world.js';

/** `PlanContext.readInPart`, for the reader too: a pending command waits exactly while the plan would defer it (#13724). */
export function readInPart(p: PrState | undefined, n: number, world: Pick<World, 'prsIncomplete' | 'closedPrs'>): boolean {
  return p ? p.readIncomplete === true : world.prsIncomplete === true && !world.closedPrs?.includes(n);
}

export class PlanContext {
  readonly actions: Action[] = [];
  readonly prs: Map<number, PrState>;
  readonly policy: QueuePolicy;
  readonly enabled: boolean;
  /** Grok relay is usable only when the kill switch reads `off`; `unknown` fails closed. */
  readonly grokAvailable: boolean;
  /** Per-PR note for this tick's `Queue` check (ejections, removals). */
  readonly notes = new Map<number, string>();
  /** Commands left unapplied and unseen, so a later tick reads them again. */
  readonly deferred: number[] = [];
  /** Accepted commands refused at execution time (e.g. Grok release on a budget hold), never superseding pending commands (#13786). */
  readonly refused: number[] = [];
  private readonly deletedRefs = new Set<string>();
  private readonly cancelledRuns = new Set<string>();

  constructor(
    readonly world: World,
    readonly mem: DoMemory,
  ) {
    this.policy = world.policy;
    this.prs = new Map(world.prs.map((p) => [p.number, p]));
    this.enabled = world.switches.queueEnabled;
    this.grokAvailable = world.switches.grokKill === 'off';
  }

  /**
   * Replaces this tick's copy of a PR (a hold label or a workflow approval a
   * command just applied). `world` itself is never mutated.
   */
  patchPr(n: number, fn: (p: PrState) => PrState): void {
    const pr = this.prs.get(n);
    if (pr) this.prs.set(n, fn(pr));
  }

  emit(a: Action): void {
    this.actions.push(a);
  }

  /** Mutating actions run only with QUEUE_ENABLED; otherwise they are reported as `shadow`. */
  mutate(a: MutatingAction): void {
    this.actions.push(this.enabled ? a : { kind: 'shadow', would: a });
  }

  deleteRef(name: string): void {
    if (this.deletedRefs.has(name)) return;
    this.deletedRefs.add(name);
    this.mutate({ kind: 'deleteRef', name });
  }

  /**
   * Cancels the CI of a discarded batch tip. Only a ref under the policy's
   * queue prefix is ever named: runs on any other ref are never cancelled.
   */
  cancelRuns(batchId: string, ref: string, sha: string): void {
    const prefix = this.policy.queueRef.prefix;
    if (!ref.startsWith(prefix) || ref.length === prefix.length) return;
    const key = `${ref}@${sha}`;
    if (this.cancelledRuns.has(key)) return;
    this.cancelledRuns.add(key);
    this.mutate({ kind: 'cancelRuns', batchId, ref, sha });
  }

  /** A PR read in part, or missing from a partial PR list: nothing acts on it this tick (#13700). */
  readInPart(n: number): boolean {
    return readInPart(this.prs.get(n), n, this.world);
  }

  /** A batch with an unmerged member read in part: nothing in it is judged, ejected or merged until a full read (#13704 review). */
  batchFrozen(b: BatchMemory): boolean {
    return b.entries.some((e) => !e.merged && this.readInPart(e.pr));
  }

  /** Relays a Grok event if the kill switch allows it and the policy subscribes to its kind. */
  event(e: GrokEvent): void {
    if (!this.grokAvailable || !this.policy.grok.relayEvents.includes(e.kind)) return;
    this.actions.push({ kind: 'emitEvent', event: e });
  }
}
