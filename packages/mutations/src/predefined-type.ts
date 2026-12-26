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
  if (!types.size) return;
  const saved = new Map<number, AttributeMutation>();
  for (const [id, name, edit] of attributes) {
    if (name !== 'PredefinedType') continue;
    if (saved.has(id)) throw new Error('Duplicate overlay snapshot target.');
    saved.set(id, edit);
  }
  const choices = new Map<number, Choice>(), lastNamed = new Map<number, string>();
  const legacy = new Set<number>();
  for (const row of journal) {
    const id = row.entityId;
    if (!types.has(id) || row.undone) continue;
    const isClass = row.type === 'UPDATE_ENTITY_TYPE' && typeof row.entityType === 'string';
    if (!isClass && !(row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'PredefinedType' && typeof row.newValue === 'string')) continue;
    // An old writer can append to a new journal. Start its replay at the
    // actual preceding choice, including the attribute that writer saw.
    const before = row.predefinedBefore ?? choices.get(id) ?? { type: null, named: null };
    if (row.predefinedBefore) legacy.delete(id);
    else legacy.add(id);
    if (isClass) {
      const after = nextClass(before, row.entityType!, row.predefinedType ?? null, typeof row.oldValue === 'string' ? row.oldValue : undefined);
      choices.set(id, after);
      if (row.predefinedBefore) {
        const shown = after.type?.predefinedType ?? after.named?.value;
        if (shown === undefined) lastNamed.delete(id);
        else lastNamed.set(id, shown);
      } else if (before.type?.predefinedType && before.type.predefinedType === saved.get(id)?.value) {
        // A newer reader may have re-saved between two old class edits.
        lastNamed.set(id, before.type.predefinedType);
      }
    } else {
      lastNamed.set(id, String(row.newValue));
      choices.set(id, { type: before.type && { ...before.type, predefinedType: null },
        named: { attribute: 'PredefinedType', value: String(row.newValue) } });
    }
  }
  const drop = new Set<number>();
  for (const [id, current] of types) {
    const previous = saved.get(id);
    // The projection also exists for edits made without recording history.
    // A subsequent real named edit wins even if it chose the very same value.
    if (current.predefinedType && current.predefinedType === previous?.value) drop.add(id);
    if (!legacy.has(id)) continue;
    const { type, named } = choices.get(id)!;
    if (type && type.newType !== current.newType) continue;
    if (previous?.value !== lastNamed.get(id)) continue;
    if (!named && current.predefinedType && current.predefinedType !== type?.predefinedType) continue;
    current.predefinedType = type?.predefinedType ?? null;
    if (!named) drop.add(id);
    else {
      drop.delete(id);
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
