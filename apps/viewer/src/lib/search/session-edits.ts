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
import { orderSearchResults, prepareSearchQuery, rowTokenHits, SCORE, substringMatch } from './search-match.js';
import type { SearchResult } from './tier0-scan.js';

export interface EditedModel {
  id: string;
  store: IfcDataStore | null | undefined;
  view: MutablePropertyView | null | undefined;
}

type Row = Omit<SearchResult, 'matchField' | 'score'>;

/** The searchable text of an edited record: positional slot, then named edit, then what the record held before. */
function rowNow(modelId: string, store: IfcDataStore, view: MutablePropertyView, expressId: number): Row | null {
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
    modelId, expressId, globalId,
    typeName: canonicalEntityType(type),
    name: read(2, 'Name', (id) => table.getName(id)),
    description: read(3, 'Description', (id) => table.getDescription(id)),
    objectType: read(4, 'ObjectType', (id) => table.getObjectType(id)),
  };
}

/** `results` of the file's own text, corrected by this session's edits. */
export function withSessionEdits(results: SearchResult[], models: readonly EditedModel[], rawQuery: string, limit: number): SearchResult[] {
  const query = prepareSearchQuery(rawQuery.trim());
  const stale = new Map<string, Set<number>>();
  const found: SearchResult[] = [];
  for (const { id, store, view } of models) {
    if (!store || !view) continue;
    const deleted = view.getTombstones();
    const edited = new Set([...view.getAttributeOverrideEntityIds(), ...view.readNewEntities().map(({ expressId }) => expressId)]);
    if (deleted.size + edited.size === 0) continue;
    stale.set(id, new Set([...deleted, ...edited]));
    for (const expressId of edited) {
      if (deleted.has(expressId)) continue;
      const row = rowNow(id, store, view, expressId);
      if (!row) continue;
      if (row.globalId === rawQuery.trim()) {
        found.push({ ...row, matchField: 'globalId', score: SCORE.GUID_EXACT });
        continue;
      }
      const text = {
        nameLower: row.name.toLowerCase(), typeNameLower: row.typeName.toLowerCase(),
        descriptionLower: row.description.toLowerCase(), objectTypeLower: row.objectType.toLowerCase(),
      };
      const hits = query.tokens.length > 0 ? rowTokenHits(text, query) : 0;
      if (hits === 0 && !query.sweep) continue;
      const match = substringMatch(text, query)
        ?? (hits > 0 && hits === query.tokens.length ? { score: SCORE.TOKEN_MATCH, matchField: 'name' as const } : null);
      if (match) found.push({ ...row, ...match });
    }
  }
  if (stale.size === 0) return results;
  return orderSearchResults([...results.filter((r) => !stale.get(r.modelId)?.has(r.expressId)), ...found], limit);
}
