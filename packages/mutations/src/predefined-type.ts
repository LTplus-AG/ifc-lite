// SPDX-License-Identifier: MPL-2.0
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { historyForEntity } from './indexed-mutation-history.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import {
  attributeKey,
  generateMutationId,
  type AttributeMutation,
  type EntityTypeMutation,
  type IfcAttributeValue,
  type Mutation,
} from './types.js';

type Choice = NonNullable<Mutation['predefinedBefore']>;
type Rows = Pick<EntityOverlayStateRefs, 'attributeMutations' | 'typeMutations' | 'positionalAttrMutations'>;
/** Attribute names of the class now, or of a named class. `null` names the class without a class change. */
type LayoutOf = (entityId: number, type?: string | null) => readonly string[] | undefined;
type Target = Rows & Pick<
  EntityOverlayStateRefs,
  'setAttributeMutation' | 'deleteAttributeMutation' | 'indexAttributeOverride' | 'markOverlayChanged'
>;

export function beforeChoice(ctx: Rows, id: number, positionalSlot?: number): Choice {
  const type = ctx.typeMutations.get(id);
  const named = ctx.attributeMutations.get(attributeKey(id, 'PredefinedType'));
  const posMap = positionalSlot !== undefined ? ctx.positionalAttrMutations.get(id) : undefined;
  const positional = positionalSlot !== undefined && posMap?.has(positionalSlot)
    ? { index: positionalSlot, value: snapshotAttributeValue(posMap.get(positionalSlot)!) }
    : undefined;
  return {
    type: type ? { ...type } : null,
    named: named ? { ...named } : null,
    ...(positional !== undefined ? { positional } : {}),
  };
}

/** The slot a class change takes the PredefinedType out of: always with a choice of its own (`next` null),
 * else only when the next class keeps the attribute elsewhere or lacks it. An unknown class moves nothing. */
export function supersededSlot(names: readonly string[] | undefined, next: readonly string[] | undefined | null): number | undefined {
  const slot = names?.indexOf('PredefinedType') ?? -1;
  return slot < 0 || next === undefined || (next !== null && next.indexOf('PredefinedType') === slot) ? undefined : slot;
}

/** A value from a slot as the text of a named edit. */
function slotText(value: IfcAttributeValue): string {
  if (value === null) return '';
  if (typeof value !== 'string') return JSON.stringify(value);
  const text = value.trim();
  return text === '$' || text === '*' ? '' : text.replace(/^\.(.*)\.$/, '$1');
}

// A class's own choice uses the retype serializer (including USERDEFINED).
// Once carried to a different class it is a named edit subject to that class's domain.
// So is a value from a slot that is another attribute in the next class (`moves`).
function nextClass(before: Choice, newType: string, choice: string | null, oldType?: string, moves = false): Choice {
  const previous = before.type;
  const same = previous?.newType.toUpperCase() === newType.toUpperCase();
  const predefinedType = choice || (same && previous?.predefinedType) || null;
  const moved = !choice && moves ? before.positional : undefined;
  const carried = moved ? slotText(moved.value) : previous?.predefinedType;
  const named = predefinedType ? null : moved || !before.named
    ? (carried !== undefined && carried !== null ? { attribute: 'PredefinedType', value: carried } : null) : before.named;
  return {
    type: { newType, oldType: previous?.oldType ?? oldType, predefinedType },
    named,
    ...(!choice && !moved && before.positional !== undefined ? { positional: before.positional } : {}),
  };
}

function restoreChoice(ctx: Target, id: number, { type, named, positional }: Choice): void {
  if (type) ctx.typeMutations.set(id, { ...type });
  else ctx.typeMutations.delete(id);
  const key = attributeKey(id, 'PredefinedType');
  if (named) ctx.setAttributeMutation(id, key, { ...named });
  else if (ctx.attributeMutations.has(key)) ctx.deleteAttributeMutation(id, key);
  if (positional !== undefined) {
    const entityMap = ctx.positionalAttrMutations.get(id) ?? new Map<number, IfcAttributeValue>();
    ctx.positionalAttrMutations.set(id, entityMap);
    entityMap.set(positional.index, snapshotAttributeValue(positional.value));
  }
  ctx.indexAttributeOverride(id);
  ctx.markOverlayChanged(id);
}

/** One journal entry even when the class change supersedes an attribute or positional edit (#15380). */
export function recordClass(
  ctx: EntityOverlayStateRefs,
  entityId: number,
  entityType: string,
  predefinedType: string | null,
  oldType: string | undefined,
  skipHistory: boolean,
  /** The bound slot this change empties, from `supersededSlot`. */
  positionalSlot?: number,
): Mutation {
  const before = beforeChoice(ctx, entityId, positionalSlot);
  if (before.positional !== undefined) {
    const entityMap = ctx.positionalAttrMutations.get(entityId);
    if (entityMap) {
      entityMap.delete(before.positional.index);
      if (entityMap.size === 0) ctx.positionalAttrMutations.delete(entityId);
    }
  }
  const base = before.type?.oldType ?? oldType ?? ctx.newEntities.get(entityId)?.type;
  restoreChoice(ctx, entityId, nextClass(before, entityType, predefinedType, base, true));
  const mutation: Mutation = {
    id: generateMutationId(), type: 'UPDATE_ENTITY_TYPE', timestamp: Date.now(), modelId: ctx.modelId,
    entityId, entityType, predefinedType, newValue: entityType, oldValue: before.type?.newType ?? base ?? null,
    predefinedBefore: before,
  };
  if (!skipHistory) ctx.mutationHistory.push(mutation);
  return mutation;
}

export function clearClassChoice(ctx: Pick<EntityOverlayStateRefs, 'typeMutations'>, id: number): void {
  const type = ctx.typeMutations.get(id);
  if (type?.predefinedType) ctx.typeMutations.set(id, { ...type, predefinedType: null });
}

function slotIndex(row: Mutation): number | undefined {
  if (row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || !row.attributeName?.startsWith('@')) return undefined;
  const index = Number(row.attributeName.slice(1));
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

/** Whether `row` wrote the PredefinedType slot of a class with the attributes `names`. Without them the row may say so. */
function writesChoiceSlot(row: Mutation, index: number, names: readonly string[] | undefined): boolean {
  if (names) return names[index] === 'PredefinedType';
  return row.predefinedBefore !== undefined
    || Boolean(row.displacedAttribute && 'name' in row.displacedAttribute && row.displacedAttribute.name === 'PredefinedType');
}

type Slots = ReadonlyMap<number, IfcAttributeValue>;
/** A choice, and the edits of slots that are other attributes in the class. */
interface Replayed extends Choice { slots: Slots }

/** What is in effect once `row` is applied to `state`. */
function afterRow(state: Replayed, row: Mutation, layoutOf: (type: string | null) => readonly string[] | undefined): Replayed {
  const names = layoutOf(state.type?.newType ?? null);
  const slots = new Map(state.slots);
  if (row.type === 'UPDATE_ENTITY_TYPE') {
    if (typeof row.entityType !== 'string') return state;
    const next = layoutOf(row.entityType);
    const moves = state.positional !== undefined && supersededSlot(names, next) === state.positional.index;
    const choice = nextClass(state, row.entityType, row.predefinedType || null, typeof row.oldValue === 'string' ? row.oldValue : undefined, moves);
    // An edit of a slot that is PredefinedType only from this class on.
    const index = next?.indexOf('PredefinedType') ?? -1, value = slots.get(index);
    if (value === undefined || choice.positional) return { ...choice, slots };
    slots.delete(index);
    return { ...choice, positional: { index, value }, slots };
  }
  if (row.type === 'UPDATE_ATTRIBUTE') {
    if (row.attributeName !== 'PredefinedType') {
      return slots.delete(names?.indexOf(row.attributeName ?? '') ?? -1) ? { ...state, slots } : state;
    }
    if (typeof row.newValue !== 'string') return state;
    // The overlay keeps the value of the file, the row the value right before it.
    const base = state.named ? state.named.oldValue : state.type?.predefinedType ? undefined : row.oldValue;
    return {
      type: state.type && { ...state.type, predefinedType: null }, slots,
      named: { attribute: 'PredefinedType', value: row.newValue, ...(typeof base === 'string' ? { oldValue: base } : {}) },
    };
  }
  const index = slotIndex(row);
  if (index === undefined) return state;
  const value = snapshotAttributeValue((row.newValue ?? null) as IfcAttributeValue);
  if (!writesChoiceSlot(row, index, names)) return { ...state, slots: slots.set(index, value) };
  slots.delete(index);
  return { type: state.type && { ...state.type, predefinedType: null }, named: null, positional: { index, value }, slots };
}

/** What `row` says was in effect before it. A part it does not mention is undefined. */
function statedBefore({ type, predefinedBefore: before, displacedAttribute: displaced }: Mutation): Partial<Choice> {
  if (type === 'UPDATE_ATTRIBUTE' && displaced && 'index' in displaced) return { ...before, positional: displaced };
  if (type === 'UPDATE_POSITIONAL_ATTRIBUTE' && displaced && 'name' in displaced && displaced.name === 'PredefinedType') {
    return { ...before, named: { attribute: 'PredefinedType', value: displaced.value, ...(displaced.oldValue !== undefined ? { oldValue: displaced.oldValue } : {}) } };
  }
  return before ?? {};
}

type Part = 'type' | 'named' | 'positional';
const PARTS: readonly Part[] = ['type', 'named', 'positional'];

/** The tokens a part is made of: its class (or slot) and its value. */
function tokensOf(state: Partial<Choice>, part: Part): string[] {
  if (part === 'type') {
    const { type } = state;
    return type ? [`class:${type.newType.toUpperCase()}`, ...(type.predefinedType ? [`value:${type.predefinedType}`] : [])] : [];
  }
  if (part === 'named') return state.named ? [`value:${state.named.value}`] : [];
  return state.positional ? [`slot:${state.positional.index}`, `value:${JSON.stringify(state.positional.value)}`] : [];
}

/** The value a caller said a named edit replaces, where the overlay had none (#15337). */
function callerBaseline({ type, attributeName, oldValue, displacedAttribute, predefinedBefore: before }: Mutation): string | undefined {
  return type === 'UPDATE_ATTRIBUTE' && attributeName === 'PredefinedType' && typeof oldValue === 'string'
    && !displacedAttribute && before && !before.named && !before.type?.predefinedType ? oldValue : undefined;
}

type History = Pick<EntityOverlayStateRefs, 'mutationHistory'> & { attributeLayout: LayoutOf };

/** The live rows of the whole history, applied in order. A row also stores what was
 * in effect before it. That can come from an edit undone since, which must not
 * return, or from a write that no row records, which must stay. Only a value
 * that no earlier row wrote is the latter: its part is listed as `unrecorded`.
 * `written` has the last value the live rows wrote to each slot. `held` are named values
 * the element shows: one that the caller of an undone edit said it replaced is still in effect. */
function choiceFromHistory(ctx: History, entityId: number, held: readonly (string | undefined)[] = []): { live: Replayed; unrecorded: ReadonlySet<Part>; written: Slots } {
  let live: Replayed = { type: null, named: null, slots: new Map() };
  let recorded = live; // as if nothing had been undone
  const tokensWritten = new Set<string>();
  const unrecorded = new Set<Part>();
  const written = new Map<number, IfcAttributeValue>();
  const layoutOf = (type: string | null) => ctx.attributeLayout(entityId, type);
  for (const row of historyForEntity(ctx.mutationHistory, entityId)) {
    if (row.type !== 'UPDATE_ENTITY_TYPE' && row.type !== 'UPDATE_ATTRIBUTE' && row.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') continue;
    const before = row.type === 'UPDATE_ATTRIBUTE' && row.attributeName !== 'PredefinedType' ? {} : statedBefore(row);
    for (const part of PARTS) {
      if (before[part] === undefined) continue;
      const tokens = tokensOf(before, part);
      if (tokens.join() === tokensOf(recorded, part).join()) continue;
      const stated = { [part]: snapshotAttributeValue(before[part]) };
      if (tokens.some(token => !tokensWritten.has(token))) {
        live = { ...live, ...stated };
        unrecorded.add(part);
      } else if (!tokens.length && unrecorded.delete(part)) {
        live = { ...live, ...stated };
      }
      recorded = { ...recorded, ...stated };
      for (const token of tokens) tokensWritten.add(token);
    }
    recorded = afterRow(recorded, row, layoutOf);
    for (const part of PARTS) for (const token of tokensOf(recorded, part)) tokensWritten.add(token);
    const index = slotIndex(row), value = (row.newValue ?? null) as IfcAttributeValue;
    // A slot of another attribute then can be PredefinedType once a class change is undone.
    if (index !== undefined) for (const token of tokensOf({ positional: { index, value } }, 'positional')) tokensWritten.add(token);
    if (row.undone) {
      const old = callerBaseline(row);
      if (old !== undefined && held.includes(old) && !live.named && !live.positional && !live.type?.predefinedType) {
        live = { ...live, named: { attribute: 'PredefinedType', value: old } };
        unrecorded.add('named');
      }
      continue;
    }
    if (index !== undefined) written.set(index, value);
    const next = afterRow(live, row, layoutOf);
    for (const part of PARTS) if (tokensOf(next, part).join() !== tokensOf(live, part).join()) unrecorded.delete(part);
    live = next;
  }
  return { live, unrecorded, written };
}

/** Whether undoing or redoing `row` can bring back a choice that it replaced (#15380). */
export function replacedChoice({ predefinedBefore, displacedAttribute: displaced }: Mutation): boolean {
  return predefinedBefore !== undefined || (displaced !== undefined && 'name' in displaced && displaced.name === 'PredefinedType');
}

/** The value of the named PredefinedType edit in the overlay. */
export function namedChoice(ctx: Pick<EntityOverlayStateRefs, 'attributeMutations'>, entityId: number): string | undefined {
  return ctx.attributeMutations.get(attributeKey(entityId, 'PredefinedType'))?.value;
}

/** Recompute the class, the named PredefinedType and the slot edits after an unrecorded removal or an undo (#15380).
 * `shown` is the named value before a write that may have passed through other states. */
export function reconcilePredefinedRemoval(ctx: Target & History, entityId: number, shown?: string): void {
  const { live, written } = choiceFromHistory(ctx, entityId, [namedChoice(ctx, entityId), shown]);
  restoreChoice(ctx, entityId, live);
  // Without the class change that moved or replaced it, a slot edit is back in its slot, or out of it.
  const now = new Map(ctx.positionalAttrMutations.get(entityId));
  const names = ctx.attributeLayout(entityId);
  for (const [index, value] of written) {
    const name = names?.[index];
    if (live.slots.has(index)) {
      if (!now.has(index) && !(name !== undefined && ctx.attributeMutations.has(attributeKey(entityId, name)))) now.set(index, snapshotAttributeValue(value));
    } else if (live.positional?.index !== index && JSON.stringify(now.get(index)) === JSON.stringify(value)) now.delete(index);
  }
  if (now.size) ctx.positionalAttrMutations.set(entityId, now);
  else ctx.positionalAttrMutations.delete(entityId);
  ctx.indexAttributeOverride(entityId);
}

/** After the removal of a named PredefinedType that no live row wrote: a choice that a live class change
 * carried is still in effect and shows again. A value that no row records is gone (#15380). */
export function restoreCarriedChoice(ctx: Target & History, entityId: number): void {
  const { live: { type, named }, unrecorded } = choiceFromHistory(ctx, entityId);
  const current = ctx.typeMutations.get(entityId);
  if (!named || unrecorded.has('named') || type?.newType !== current?.newType || current?.predefinedType) return;
  ctx.setAttributeMutation(entityId, attributeKey(entityId, 'PredefinedType'), { ...named });
}

/** Rows as the class now reads them. A slot edit whose value a live class change carried on by name is
 * an edit of PredefinedType; its slot is another attribute since (#15380). */
export function carriedByName(rows: Iterable<Mutation>): (row: Mutation) => Mutation {
  const carried = new Set<string>();
  let slots: Mutation[] = [];
  for (const row of rows) {
    if (slotIndex(row) !== undefined) slots.push(row);
    const moved = row.type === 'UPDATE_ENTITY_TYPE' && !row.undone && !row.predefinedType ? row.predefinedBefore?.positional : undefined;
    if (!moved) continue;
    for (const edit of slots) if (slotIndex(edit) === moved.index) carried.add(edit.id);
    slots = [];
  }
  return row => !carried.has(row.id) ? row : {
    ...row, type: 'UPDATE_ATTRIBUTE', attributeName: 'PredefinedType',
    oldValue: row.oldValue === null || row.oldValue === undefined ? null : slotText(row.oldValue as IfcAttributeValue),
    newValue: slotText((row.newValue ?? null) as IfcAttributeValue),
  };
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
    const before = row.predefinedBefore ?? choices.get(id) ?? { type: null, named: null };
    if (row.predefinedBefore) legacy.delete(id);
    else legacy.add(id);
    if (isClass) {
      const after = nextClass(before, row.entityType!, row.predefinedType ?? null, typeof row.oldValue === 'string' ? row.oldValue : undefined, true);
      choices.set(id, after);
      if (row.predefinedBefore) {
        const shown = after.type?.predefinedType ?? after.named?.value;
        if (shown === undefined) lastNamed.delete(id);
        else lastNamed.set(id, shown);
      } else if (before.type?.predefinedType && before.type.predefinedType === saved.get(id)?.value) {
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
