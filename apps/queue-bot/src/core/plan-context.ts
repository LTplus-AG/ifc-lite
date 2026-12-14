/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared per-tick state for the `plan` passes. */

import type { QueuePolicy } from './policy.js';
import type { Action, DecisionMemory, DoMemory, GrokEvent, MutatingAction, PrState, Verdict, World } from './world.js';

export class PlanContext {
  readonly actions: Action[] = [];
  readonly prs: Map<number, PrState>;
  readonly policy: QueuePolicy;
  readonly enabled: boolean;
  /** Grok relay is usable only when the kill switch reads `off`; `unknown` fails closed. */
  readonly grokAvailable: boolean;
  /** Per-PR note for this tick's `Queue` check (ejections, removals). */
  readonly notes = new Map<number, string>();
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

  /**
   * The default of a decision past its deadline, recorded as its answer so a comment read later is late; null while it
   * is open. It does not settle while a comment that may answer it is unread: on the control issue or a PR of the batch
   * that asked (admission never runs for a PR read in part), since the default must not overtake an unread `/queue decide` (#13704 review).
   */
  dueDefault(d: DecisionMemory): Verdict | null {
    if (d.deadline === null || this.world.now < d.deadline) return null;
    const asking = this.mem.batches.filter((b) => Object.values(b.failures ?? {}).some((f) => f.decisionId === d.id));
    const prs = asking.flatMap((b) => b.entries.filter((e) => !e.merged).map((e) => e.pr));
    const unread = (n: number) => { const p = this.prs.get(n); return p ? p.readIncomplete === true : this.world.prsIncomplete === true; };
    if (this.world.controlIncomplete || prs.some(unread)) return null;
    d.answer = d.default;
    return d.default;
  }

  /** Relays a Grok event if the kill switch allows it and the policy subscribes to its kind. */
  event(e: GrokEvent): void {
    if (!this.grokAvailable || !this.policy.grok.relayEvents.includes(e.kind)) return;
    this.actions.push({ kind: 'emitEvent', event: e });
  }
}
