/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What bringing the relations of one set together for IFC2X3 can cost, said in
 * the export's warnings (#14635): two sets of an element that have the same name
 * change places (a reader takes the sets in the order of their relations, and an
 * edit by name reaches the first one), or a relation goes that the session edited.
 */

import { warningDetail, type ExportWarningDetail } from './export-warning-details.js';
import { getElementQuantityName, getPropertySetName, type PropertySetContext } from './step-property-set-readers.js';
import { attributeEdit, literalText } from './step-native-set-record.js';
import { homesInOrder } from './step-relation-homes.js';
import type { DefinedRelation } from './step-relation-splits.js';

/** A relation in the order it is written, with what it named before the merge. */
export interface MergedRelation {
  readonly relId: number;
  readonly groups: readonly DefinedRelation[];
}

/** Set → the relation that names it after the merge: with its own line (`part` 0) or one written beside it. */
export type SetHomes = ReadonlyMap<number, { readonly relId: number; readonly part: number }>;

/** Two sets of an element with one name: it reads `first` before `second`, and after the merge the other way round. */
interface Swap {
  readonly element: number;
  readonly name: string;
  readonly first: number;
}

/** The warning for a name two sets share, and all elements it is about. */
interface SwapWarning { readonly detail: ExportWarningDetail; readonly elements: readonly number[] }

const NAMED_ELEMENTS = 10;

/**
 * The homes `settle` gives the sets, without swaps where the relations of the
 * file allow it (#14834), and one warning for each name that two swapped sets of
 * an element share, with all elements it is about. `settle` takes the relation
 * some of the sets have to go to, none at first. Without a swap its first answer
 * stands. `merged` are the relations that take part; a set that is in none of
 * them stays where it is. `all` is only called when a set has moved, and gives
 * every relation written, in file order.
 */
export function settleSetOrder<T extends { readonly home: SetHomes }>(
  ctx: PropertySetContext,
  merged: readonly MergedRelation[],
  all: () => Iterable<MergedRelation>,
  settle: (wanted: ReadonlyMap<number, number>) => T,
): { readonly settled: T; readonly warnings: SwapWarning[] } {
  return settleSetOrderByName(setNames(ctx), merged, all, settle);
}

/** {@link settleSetOrder} with a caller-supplied set-name reader (used by the merged exporter), which returns what {@link setNames} does. */
export function settleSetOrderByName<T extends { readonly home: SetHomes }>(
  nameOf: (setId: number) => string | null,
  merged: readonly MergedRelation[],
  all: () => Iterable<MergedRelation>,
  settle: (wanted: ReadonlyMap<number, number>) => T,
): { readonly settled: T; readonly warnings: SwapWarning[] } {
  let settled = settle(new Map());
  let relations: readonly MergedRelation[] | undefined;
  const swapsOf = ({ home }: T): Swap[] => {
    const affected = movedElements(merged, home);
    return affected.size === 0 ? [] : swappedSets(merged, home, relations ??= [...all()], affected, nameOf);
  };
  let swaps = swapsOf(settled);
  const wanted = new Map<number, number>();
  // Moving some sets can take the relation of others, which then need one of their own.
  for (let open = swaps; open.length > 0;) {
    const known = wanted.size;
    for (const [setId, relId] of homesInOrder(open, merged, relations ?? [], nameOf)) wanted.set(setId, relId);
    if (wanted.size === known) break;
    const next = settle(wanted);
    open = swapsOf(next);
    if (open.length < swaps.length) [settled, swaps] = [next, open];
  }
  return { settled, warnings: swapWarnings(swaps) };
}

/** The elements of the relations a set moves away from. */
function movedElements(merged: readonly MergedRelation[], home: SetHomes): Set<number> {
  const affected = new Set<number>();
  for (const { relId, groups } of merged) {
    for (const { related, setIds } of groups) {
      if (setIds.some(id => (home.get(id)?.relId ?? relId) !== relId)) for (const id of related) affected.add(id);
    }
  }
  return affected;
}

function swappedSets(
  merged: readonly MergedRelation[],
  home: SetHomes,
  relations: readonly MergedRelation[],
  affected: ReadonlySet<number>,
  nameOf: (setId: number) => string | null,
): Swap[] {
  const position = new Map(relations.map(({ relId }, i) => [relId, i]));
  const movable = new Set(merged.map(({ relId }) => relId));
  /** Element → its sets in the order they were read, each with its place after the merge. */
  const placed = new Map<number, Map<number, Place>>();
  relations.forEach(({ relId, groups }, i) => groups.forEach(({ related, setIds }, part) => {
    for (const element of related) {
      if (!affected.has(element)) continue;
      let sets = placed.get(element);
      if (!sets) placed.set(element, sets = new Map());
      setIds.forEach((setId, k) => {
        const to = movable.has(relId) ? home.get(setId) : undefined;
        const place = to ? [position.get(to.relId) ?? i, to.part] as const : [i, part + k] as const;
        const known = sets.get(setId);
        if (!known || isBefore(place, known)) sets.set(setId, place);
      });
    }
  }));
  const swaps: Swap[] = [];
  for (const [element, sets] of placed) {
    if (sets.size < 2) continue;
    const last = new Map<string, { readonly setId: number; readonly place: Place }>();
    for (const [setId, place] of sets) {
      const name = nameOf(setId);
      if (name === null) continue;
      const previous = last.get(name);
      if (previous && isBefore(place, previous.place)) swaps.push({ element, name, first: previous.setId });
      last.set(name, { setId, place });
    }
  }
  return swaps;
}

/** The kind and name of a set, such as `property Pset_WallCommon`; `null` for a set without a name. */
function setNames(ctx: PropertySetContext): (setId: number) => string | null {
  const names = new Map<number, string | null>();
  return setId => {
    let name = names.get(setId);
    if (name === undefined) {
      const property = getPropertySetName(ctx, setId);
      const quantity = property === null ? getElementQuantityName(ctx, setId) : null;
      name = property !== null ? `property ${property}` : quantity !== null ? `quantity ${quantity}` : null;
      names.set(setId, name);
    }
    return name;
  };
}

function swapWarnings(swaps: readonly Swap[]): SwapWarning[] {
  const swapped = new Map<string, Set<number>>();
  for (const { name, element } of swaps) {
    const elements = swapped.get(name);
    if (elements) elements.add(element);
    else swapped.set(name, new Set([element]));
  }
  return Array.from(swapped, ([name, set]) => {
    const elements = [...set];
    const more = elements.length - NAMED_ELEMENTS;
    const list = elements.slice(0, NAMED_ELEMENTS).map(id => `#${id}`).join(', ');
    const [kind] = name.split(' ', 1);
    const detail = warningDetail(kind === 'property' ? 'propertySetsSwapped' : 'quantitySetsSwapped', {
      name: name.slice(kind.length + 1), ids: list + (more > 0 ? `, … (+${more})` : ''), idsEn: list + (more > 0 ? ` and ${more} more` : ''),
    });
    return { detail, elements };
  });
}

type Place = readonly [relation: number, part: number];

const isBefore = (a: Place, b: Place): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** The warning for relation `relId`, which is not written, when that loses an IfcRoot attribute the session edited; else `null`. */
export function droppedRelationEditWarning(ctx: PropertySetContext, relId: number): ExportWarningDetail | null {
  const view = ctx.mutationView;
  if (view === null) return null;
  const lost = ([[0, 'GlobalId'], [1, 'OwnerHistory'], [2, 'Name'], [3, 'Description']] as const).flatMap(([slot, name]) => {
    const value = literalText(attributeEdit(view, relId, slot, name));
    return value ? [`${name} ${JSON.stringify(value)}`] : [];
  });
  return lost.length === 0 ? null
    : warningDetail('relationEditDropped', { id: relId, edits: lost.join(', '), editsEn: `${lost.join(' and ')} ${lost.length > 1 ? 'were' : 'was'}` });
}
