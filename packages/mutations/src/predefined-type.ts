// SPDX-License-Identifier: MPL-2.0
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { attributeKey, generateMutationId, type Mutation, type AttributeMutation, type EntityTypeMutation } from './types.js';

type Choice = NonNullable<Mutation['predefinedBefore']>;
type Rows = Pick<EntityOverlayStateRefs, 'attributeMutations' | 'typeMutations'>;
type Target = Rows & Pick<EntityOverlayStateRefs, 'setAttributeMutation' | 'deleteAttributeMutation' | 'indexAttributeOverride' | 'markOverlayChanged'>;

export function beforeChoice(ctx: Rows, id: number): Choice {
  const type = ctx.typeMutations.get(id), named = ctx.attributeMutations.get(attributeKey(id, 'PredefinedType'));
  return { type: type ? { ...type } : null, named: named ? { ...named } : null };
}

// A class's own choice uses the retype serializer (including USERDEFINED).
// Once carried to a different class it is a named edit subject to that class's domain.
function nextClass(before: Choice, newType: string, choice: string | null, oldType?: string): Choice {
  const previous = before.type;
  const same = previous?.newType.toUpperCase() === newType.toUpperCase();
  const predefinedType = choice || (same && previous?.predefinedType) || null;
  const named = predefinedType ? null : before.named ?? (previous?.predefinedType
    ? { attribute: 'PredefinedType', value: previous.predefinedType } : null);
  return { type: { newType, oldType: previous?.oldType ?? oldType, predefinedType }, named };
}

export function restoreChoice(ctx: Target, id: number, { type, named }: Choice): void {
  if (type) ctx.typeMutations.set(id, { ...type });
  else ctx.typeMutations.delete(id);
  const key = attributeKey(id, 'PredefinedType');
  if (named) ctx.setAttributeMutation(id, key, { ...named });
  else if (ctx.attributeMutations.has(key)) ctx.deleteAttributeMutation(id, key);
  else {
    ctx.indexAttributeOverride(id);
    ctx.markOverlayChanged(id);
  }
}

/** One journal entry even when the class change supersedes an attribute edit (#15380). */
export function recordClass(ctx: EntityOverlayStateRefs, entityId: number, entityType: string,
  predefinedType: string | null, oldType: string | undefined, skipHistory: boolean): Mutation {
  const before = beforeChoice(ctx, entityId);
  const base = before.type?.oldType ?? oldType ?? ctx.newEntities.get(entityId)?.type;
  restoreChoice(ctx, entityId, nextClass(before, entityType, predefinedType, base));
  const mutation: Mutation = {
    id: generateMutationId(), type: 'UPDATE_ENTITY_TYPE', timestamp: Date.now(), modelId: ctx.modelId,
    entityId, entityType, predefinedType, newValue: entityType, oldValue: before.type?.newType ?? base ?? null,
    predefinedBefore: before,
  };
  if (!skipHistory) ctx.mutationHistory.push(mutation);
  return mutation;
}

export function clearClassChoice(ctx: Rows, id: number): void {
  const type = ctx.typeMutations.get(id);
  if (type?.predefinedType) ctx.typeMutations.set(id, { ...type, predefinedType: null });
}

type SavedAttribute = [number, string, AttributeMutation];
/** Old snapshots kept both independently. Replay only this pair of slots, in journal order.
 * Leave unrelated and unrecorded overlay values alone. */
export function upgradeChoices(journal: Mutation[], attributes: SavedAttribute[], types: Map<number, EntityTypeMutation>): void {
  const choices = new Map<number, Choice>(), lastNamed = new Map<number, string>();
  for (const row of journal) {
    const id = row.entityId;
    const isClass = row.type === 'UPDATE_ENTITY_TYPE' && typeof row.entityType === 'string';
    if (!isClass && !(row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'PredefinedType' && typeof row.newValue === 'string')) continue;
    if (row.undone) continue;
    if (row.predefinedBefore) { choices.delete(id); continue; }
    const before = choices.get(id) ?? { type: null, named: null };
    if (isClass) {
      choices.set(id, nextClass(before, row.entityType!, row.predefinedType ?? null, typeof row.oldValue === 'string' ? row.oldValue : undefined));
    } else {
      lastNamed.set(id, String(row.newValue));
      choices.set(id, { type: before.type && { ...before.type, predefinedType: null },
        named: { attribute: 'PredefinedType', value: String(row.newValue) } });
    }
  }
  if (!choices.size) return;
  const saved = new Map<number, AttributeMutation>();
  for (const [id, name, edit] of attributes) {
    if (name !== 'PredefinedType') continue;
    if (saved.has(id)) throw new Error('Duplicate overlay snapshot target.');
    saved.set(id, edit);
  }
  const drop = new Set<number>();
  for (const [id, { type, named }] of choices) {
    const current = types.get(id);
    if (!type || !current || type.newType !== current.newType || saved.get(id)?.value !== lastNamed.get(id)) continue;
    if (current.predefinedType && current.predefinedType !== type.predefinedType && !named) continue;
    current.predefinedType = type.predefinedType;
    if (!named) drop.add(id);
    else {
      const previous = saved.get(id);
      if (previous) previous.value = named.value;
      else attributes.push([id, 'PredefinedType', named]);
    }
  }
  if (drop.size) {
    let kept = 0;
    for (const row of attributes) if (row[1] !== 'PredefinedType' || !drop.has(row[0])) attributes[kept++] = row;
    attributes.length = kept;
  }
}
