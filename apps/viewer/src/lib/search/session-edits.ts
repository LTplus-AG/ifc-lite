/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Both search tiers read the names of the file. A part renamed, created or
 * deleted in this session is matched here by what it is now: whoever renames a
 * part and looks for it must find it, and not under its old name.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { authoredText } from '@/utils/authoredText';
import { prepareSearchQuery, rowTokenHits, SCORE, substringMatch, type RowMatch, type SearchQuery, type SearchRowText } from './search-match.js';
import type { SearchResult } from './tier0-scan.js';

export interface EditedModel {
  id: string;
  store: IfcDataStore | null | undefined;
  view: MutablePropertyView | null | undefined;
}

type Row = Omit<SearchResult, 'modelId' | 'matchField' | 'score'>;

/** The searchable text of an edited record: positional slot, then named edit, then what the record held before. */
function rowNow(store: IfcDataStore, view: MutablePropertyView, expressId: number): Row | null {
  const created = view.readNewEntity(expressId);
  const named = new Map(view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => [name, value] as const));
  const slots = view.getPositionalMutationsForEntity(expressId);
  const table = store.entities;
  const read = (slot: number, name: string, inFile: (id: number) => string): string => {
    const raw = slots?.has(slot) ? slots.get(slot) : named.has(name) ? named.get(name) : created?.attributes[slot];
    if (raw === undefined && !created) return inFile(expressId) ?? '';
    const text = raw === '$' ? null : authoredText(raw);
    return typeof text === 'string' ? text : '';
  };
  const globalId = read(0, 'GlobalId', (id) => table.getGlobalId(id));
  // A new record without a GlobalId is a value or a shape, nothing to look for.
  if (created && !globalId) return null;
  const type = view.getEntityTypeMutation(expressId)?.newType ?? created?.type ?? table.getTypeName(expressId) ?? '';
  return {
    expressId, globalId,
    typeName: canonicalEntityType(type),
    name: read(2, 'Name', (id) => table.getName(id)),
    description: read(3, 'Description', (id) => table.getDescription(id)),
    objectType: read(4, 'ObjectType', (id) => table.getObjectType(id)),
  };
}

interface EditedRow { row: Row; text: SearchRowText }
interface Edits { store: IfcDataStore; revision: number; stale: ReadonlySet<number>; rows: readonly EditedRow[] }

/** Read once per edit, not once per letter typed: a session can hold a hundred thousand edits. */
const EDITS = new WeakMap<MutablePropertyView, Edits>();

function editsOf({ store, view }: EditedModel): Edits | null {
  if (!store || !view) return null;
  const revision = view.getMutationRevision();
  const known = EDITS.get(view);
  if (known?.store === store && known.revision === revision) return known;
  const deleted = view.getTombstones();
  const edited = new Set([...view.getAttributeOverrideEntityIds(), ...view.readNewEntities().map(({ expressId }) => expressId)]);
  const rows: EditedRow[] = [];
  for (const expressId of edited) {
    const row = deleted.has(expressId) ? null : rowNow(store, view, expressId);
    if (row) rows.push({ row, text: {
      nameLower: row.name.toLowerCase(), typeNameLower: row.typeName.toLowerCase(),
      descriptionLower: row.description.toLowerCase(), objectTypeLower: row.objectType.toLowerCase(),
    } });
  }
  const edits = { store, revision, rows, stale: new Set([...deleted, ...edited]) };
  EDITS.set(view, edits);
  return edits;
}

/** What a search has to know of this session's edits: the rows of the file they replace, and their own matches. */
export function sessionEdits(models: readonly EditedModel[]): {
  skip: ((modelId: string, expressId: number) => boolean) | undefined;
  find: (rawQuery: string) => SearchResult[];
} {
  const edited = new Map<string, Edits>();
  for (const model of models) {
    const edits = editsOf(model);
    if (edits?.stale.size) edited.set(model.id, edits);
  }
  return {
    skip: edited.size ? (modelId, expressId) => edited.get(modelId)?.stale.has(expressId) ?? false : undefined,
    find: (rawQuery) => {
      const trimmed = rawQuery.trim();
      const query = prepareSearchQuery(trimmed);
      const found: SearchResult[] = [];
      for (const [modelId, { rows }] of edited) for (const { row, text } of rows) {
        const match = row.globalId === trimmed ? { score: SCORE.GUID_EXACT, matchField: 'globalId' as const } : matchRow(text, query);
        if (match) found.push({ ...row, modelId, ...match });
      }
      return found;
    },
  };
}

function matchRow(text: SearchRowText, query: SearchQuery): RowMatch | null {
  const hits = query.tokens.length > 0 ? rowTokenHits(text, query) : 0;
  if (hits === 0 && !query.sweep) return null;
  return substringMatch(text, query) ?? (hits > 0 && hits === query.tokens.length ? { score: SCORE.TOKEN_MATCH, matchField: 'name' } : null);
}
