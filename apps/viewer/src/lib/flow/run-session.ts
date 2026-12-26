/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Execution lease survives component unmounts and cancellation drain. */
let active: WorkflowRun | null = null;
const modelReadListeners = new Set<() => void>();

export function subscribeWorkflowModelReads(listener: () => void): () => void {
  modelReadListeners.add(listener);
  return () => { modelReadListeners.delete(listener); };
}

function notifyModelReads() {
  for (const listener of modelReadListeners) listener();
}

/** A node asked for a resource this run does not hold. */
export class WorkflowResourceError extends Error {
  constructor(readonly kind: string) { super(`Invalid or expired workflow ${kind} resource`); }
}

export class WorkflowRun {
  /** `flow` runs a flow document; a document edit cancels only those. */
  constructor(readonly kind: 'flow' | 'realign' | 'refresh' = 'flow') {}
  readonly id = crypto.randomUUID();
  readonly controller = new AbortController();
  readonly warnings: string[] = [];
  readonly resources = new Map<string, { kind: string; value: unknown }>();
  readonly files = new Map<string, readonly File[]>();
  readonly text = new Map<File, string>();
  phase = '';
  modelReaders = 0;
  async withModelRead<T>(operation: () => Promise<T>): Promise<T> {
    this.check();
    this.modelReaders++;
    try {
      if (this.modelReaders === 1) notifyModelReads();
      return await operation();
    } finally {
      this.modelReaders--;
      if (this.modelReaders === 0 && active === this) notifyModelReads();
    }
  }
  onProgress?: (phase: string) => void;

  check(): void {
    if (active !== this || this.controller.signal.aborted) throw new DOMException('Workflow cancelled or superseded', 'AbortError');
  }
  progress(phase: string): void { this.check(); this.phase = phase; this.onProgress?.(phase); }
  warn(message: string): void { this.check(); this.warnings.push(message); }
  put(kind: string, value: unknown): string {
    this.check();
    const token = `flow-resource:${this.id}:${crypto.randomUUID()}`;
    this.resources.set(token, { kind, value });
    return token;
  }
  get<T>(token: unknown, kind: string): T {
    this.check();
    const entry = typeof token === 'string' ? this.resources.get(token) : undefined;
    if (!entry || entry.kind !== kind) throw new WorkflowResourceError(kind);
    return entry.value as T;
  }
  cancel(): void { this.controller.abort(); }
  release(): void {
    this.files.clear(); this.text.clear(); this.resources.clear();
    if (active === this) {
      active = null;
      if (this.modelReaders > 0) notifyModelReads();
    }
  }
}
export function startWorkflowRun(kind: WorkflowRun['kind'] = 'flow'): WorkflowRun {
  if (active) throw new WorkflowBusy('A workflow is already running or finishing cancellation');
  active = new WorkflowRun(kind);
  return active;
}
export function cancelWorkflowRun(): void { active?.cancel(); }
/** Cancels a flow run only, never a federation rebuild (realign, refresh) holding the lease; true when one was asked to stop. */
export function cancelFlowRun(): boolean { if (active?.kind !== 'flow') return false; active.cancel(); return true; }
/** The running workflow's abort signal (aborted by every Stop/Cancel and by supersession), or null. */
export function activeWorkflowSignal(): AbortSignal | null { return active?.controller.signal ?? null; }
export function isNativeWorkflowBusy(): boolean { return active !== null; }
/** Whether the open models are being loaded again (realign, refresh): a missing one is not gone for good. */
export function isFederationRebuilding(): boolean { return active !== null && active.kind !== 'flow'; }
/** Refused because a workflow runs. */
export class WorkflowBusy extends Error {}
export function assertWorkflowOwner(owner?: string): void {
  if (active && active.id !== owner) throw new WorkflowBusy('A workflow is running; wait or cancel it first');
  if (active?.controller.signal.aborted) throw new DOMException('Workflow cancelled', 'AbortError');
}

/** Native edits wait while check inputs or PDF inputs are being captured. */
export function areWorkflowModelsReadLocked(): boolean { return (active?.modelReaders ?? 0) > 0; }
