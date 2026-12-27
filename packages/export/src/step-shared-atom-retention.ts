/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Keep source property atoms only when an emitted effective container needs them. */
import { resolveEffectiveEntityRecord, type IfcAttributeValue } from '@ifc-lite/parser';
import { authoredEntityRefs, type EffectiveEntityIndex } from './effective-index.js';
import { outputRecordId } from './schema-converter-unrooted-upgrade.js';
import { stepRecordHead } from './step-record-frame.js';
import { forEachExpressRef } from './step-ref-scan.js';
import type { ExportPass } from './step-export-types.js';
import { getPropertyIdsInSet, type PropertySetContext } from './step-property-set-readers.js';

const MEMBER_ATTRIBUTE = new Map([
  ['IFCPROPERTYSET', { name: 'HasProperties', slot: 4 }],
  ['IFCELEMENTQUANTITY', { name: 'Quantities', slot: 5 }],
]);

function memberIds(
  ctx: PropertySetContext,
  effective: EffectiveEntityIndex,
  id: number,
  type: string,
): number[] {
  const member = MEMBER_ATTRIBUTE.get(type);
  if (!member) return [];
  const view = ctx.mutationView;
  if (effective.isOverlayCreated(id)) {
    const created = view?.readNewEntity?.(id) ?? view?.getNewEntity?.(id);
    if (!created) return [];
    const record = resolveEffectiveEntityRecord(
      { type: created.type, attributes: created.attributes },
      {
        retype: view?.getTypeMutations?.().get(id)?.newType,
        named: (view?.getAttributeMutationsForEntity?.(id) ?? []).map(({ name, value }) => [name, value] as const),
        positional: view?.getPositionalMutationsForEntity?.(id) ?? [],
      },
      ctx.dataStore.schemaVersion,
    );
    const slot = record.names.indexOf(member.name);
    return slot < 0 ? [] : authoredEntityRefs(record.attributes[slot] as IfcAttributeValue | undefined);
  }

  // Positional edits win over named edits in the STEP line. A clear (`null`)
  // is an answer, so use Map.has rather than falling back to source bytes.
  const positional = view?.getPositionalMutationsForEntity?.(id);
  if (positional?.has(member.slot)) return authoredEntityRefs(positional.get(member.slot));
  const named = view?.getAttributeMutationsForEntity?.(id) ?? [];
  for (let i = named.length - 1; i >= 0; i--) {
    if (named[i].name === member.name) return authoredEntityRefs(named[i].value);
  }

  // `getPropertyIdsInSet` reads source bytes. A retype into this class has no
  // source member list in this layout; a retype away is absent from byType.
  if (effective.get(id)?.type.toUpperCase() !== type) return [];
  return getPropertyIdsInSet(ctx, id);
}

/** Undo atom skips only for containers that will actually be emitted. */
export function* retainSharedAtoms(
  skipIds: Set<number>,
  allowedEntityIds: Set<number> | null,
  effective: EffectiveEntityIndex,
  ctx: PropertySetContext,
): Generator<void, void> {
  let processed = 0;
  if (skipIds.size === 0) return;
  for (const type of MEMBER_ATTRIBUTE.keys()) {
    for (const containerId of effective.byType.get(type) ?? []) {
      if ((++processed & 127) === 0) yield;
      if (skipIds.has(containerId)) continue;
      if (allowedEntityIds !== null && !allowedEntityIds.has(containerId)) continue;
      for (const atomId of memberIds(ctx, effective, containerId, type)) skipIds.delete(atomId);
    }
  }
}

/** Track source members rescued by a regenerated set that visibility excludes. */
export function retainReusedMember(pass: ExportPass, entityId: number, memberId: number): void {
  const restored = pass.skipPropertySetIds.delete(memberId);
  if (
    restored && pass.sourceMembersOfWithheldSets.has(memberId) && !pass.willBeEmitted(entityId) &&
    !pass.effective.hasSourceMutation?.(memberId)
  ) {
    pass.membersRetainedForOmittedOwners.add(memberId);
  }
}

/** Keep candidate members reachable from a record the export will write. */
export function pruneUnusedMembersForOmittedOwners(pass: ExportPass): void {
  const candidates = pass.membersRetainedForOmittedOwners;
  if (candidates.size === 0) return;
  const { entities } = pass;
  const candidateLines = new Map<number, string>();
  const pending: number[] = [];
  const reachable = new Set<number>();
  const keepReferences = (line: string) => {
    const head = stepRecordHead(line);
    // Scan past the declaration when it can be read. Otherwise preserve
    // references conservatively.
    forEachExpressRef(head ? line.slice(head.open + 1) : line, id => {
      if (candidates.has(id) && !reachable.has(id)) {
        reachable.add(id);
        pending.push(id);
      }
      return reachable.size === candidates.size;
    });
  };
  for (const line of entities) {
    const id = outputRecordId(line);
    if (candidates.has(id)) candidateLines.set(id, line);
    else keepReferences(line);
    if (reachable.size === candidates.size) return;
  }
  for (let read = 0; read < pending.length; read++) {
    const line = candidateLines.get(pending[read]);
    if (line !== undefined) keepReferences(line);
    if (reachable.size === candidates.size) return;
  }
  let write = 0;
  for (const line of entities) {
    const id = outputRecordId(line);
    if (!candidates.has(id) || reachable.has(id)) entities[write++] = line;
  }
  entities.length = write;
}
