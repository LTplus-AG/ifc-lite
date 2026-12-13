/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, PropertyPath } from './types.js';

/** A rename's history is a source removal and a destination write per owner,
 * all tagged with one `renamedPath.operation`. Replaying them separately would
 * write a fresh member and lose the source record's Unit, subtype and
 * references, so the operation repeats as one rename across its owners. */
interface RenameReplay { path: NonNullable<Mutation['renamedPath']>; writes: Mutation[]; removals: Mutation[] }

function renameOperations(mutations: readonly Mutation[]): Map<string, RenameReplay> {
  const operations = new Map<string, RenameReplay>();
  for (const mutation of mutations) {
    const path = mutation.renamedPath;
    if (!path?.operation) continue;
    let operation = operations.get(path.operation);
    if (!operation) operations.set(path.operation, operation = { path, writes: [], removals: [] });
    const removal = mutation.type === 'DELETE_PROPERTY' || mutation.type === 'DELETE_PROPERTY_SET';
    (removal ? operation.removals : operation.writes).push(mutation);
  }
  // Only complete operations replay as renames: one write and one removal per owner.
  for (const [key, { writes, removals }] of operations) {
    const owners = (list: Mutation[]) => list.map(m => m.entityId).sort((a, b) => a - b).join();
    if (!writes.length || owners(writes) !== owners(removals) || new Set(writes.map(m => m.entityId)).size !== writes.length) {
      operations.delete(key);
    }
  }
  return operations;
}

type Step = Mutation | RenameReplay;

// Each owner imposes a sequence of steps. Delay a grouped rename until all
// preceding edits have run, and only delay later steps that depend on it.
export function replayOrder(mutations: Mutation[]): Step[] {
  const renames = renameOperations(mutations);
  while (renames.size) {
    const ordered = orderSteps(mutations, renames);
    if (ordered) return ordered;
    // A cycle was broken by demoting its renames to individual records.
    // Rebuild the owner sequences with those records in their original slots.
  }
  return mutations;
}

function orderSteps(mutations: Mutation[], renames: Map<string, RenameReplay>): Step[] | undefined {
  const previous = new Map<number, Step>();
  const dependencies = new Map<Step, Step[]>();
  const position = new Map<Step, number>();
  for (const [index, mutation] of mutations.entries()) {
    const step = (mutation.renamedPath && renames.get(mutation.renamedPath.operation)) ?? mutation;
    const prior = previous.get(mutation.entityId);
    if (prior === step) continue; // The second half of this owner's rename.
    if (!dependencies.has(step)) {
      dependencies.set(step, []);
      position.set(step, index);
    }
    if (prior) dependencies.get(step)!.push(prior);
    previous.set(mutation.entityId, step);
  }

  // Iterative postorder keeps long journals off the call stack. Equal
  // positions retain dependency order in the stable sort below.
  const ordered: Step[] = [];
  const visiting = new Set<Step>();
  const count = renames.size;
  for (const step of dependencies.keys()) {
    const stack = [step];
    while (stack.length) {
      const current = stack[stack.length - 1];
      visiting.add(current);
      const prior = dependencies.get(current)!.at(-1);
      if (!prior) {
        ordered.push(current);
        visiting.delete(current);
        dependencies.delete(current);
        stack.pop();
      } else if (visiting.has(prior)) {
        for (const item of stack.slice(stack.lastIndexOf(prior))) {
          if (!('type' in item)) renames.delete(item.path.operation);
        }
        dependencies.get(current)!.pop();
      } else if (dependencies.has(prior)) {
        stack.push(prior);
      } else {
        position.set(current, Math.max(position.get(current)!, position.get(prior)!));
        dependencies.get(current)!.pop();
      }
    }
  }
  if (renames.size !== count) return undefined;
  return ordered.sort((a, b) => position.get(a)! - position.get(b)!);
}

/** A failed group leaves no destination for later edits. Protect the same
 * path on every owner, including the output of a dependent rename. */
export class SkippedRenames {
  private readonly paths = new Map<number, Map<string, Set<string | undefined>>>();

  add(owners: number[], to: PropertyPath): void {
    for (const id of owners) {
      let sets = this.paths.get(id);
      if (!sets) this.paths.set(id, sets = new Map());
      let members = sets.get(to.psetName);
      if (!members) sets.set(to.psetName, members = new Set());
      members.add(to.propName);
    }
  }

  overlaps(id: number, { psetName, propName }: PropertyPath): boolean {
    const members = this.paths.get(id)?.get(psetName);
    return !!members && (propName === undefined || members.has(undefined) || members.has(propName));
  }
}
