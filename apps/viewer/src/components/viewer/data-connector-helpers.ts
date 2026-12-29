/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure CSV parsing, auto-mapping filtering, preview projection, and match
 * statistics helpers extracted from `DataConnector.tsx`.
 */

import { PropertyValueType } from '@ifc-lite/data';
import {
  parseCsv,
  type CsvRow,
  type DataMapping,
  type MatchResult,
  type MatchStrategy,
  type PropertyMapping,
} from '@ifc-lite/mutations';
import { featureRefusal } from '@/lib/feature-refusals';
import type { Refusal } from '@/lib/refusal';
import type { ColumnValueType, TableMapping } from '@/lib/actions/table-mapping';
import type { MappingRow } from './DataConnectorMappings';

export type MatchType = 'globalId' | 'expressId' | 'name' | 'tag' | 'property';

/** Match types a reviewed import can key on (P15); the others import directly only. */
export const REVIEW_KEYS: Partial<Record<MatchType, TableMapping['identity']['key']>> = {
  globalId: 'GlobalId',
  name: 'Name',
  tag: 'Tag',
};

export const COLUMN_TYPES: Partial<Record<PropertyValueType, ColumnValueType>> = {
  [PropertyValueType.String]: 'text',
  [PropertyValueType.Real]: 'real',
  [PropertyValueType.Integer]: 'integer',
  [PropertyValueType.Boolean]: 'boolean',
};

export interface CsvColumn {
  name: string;
  sampleValues: string[];
}

export interface MatchStats {
  matched: number;
  unmatched: number;
  multiMatch: number;
  highConfidence: number;
  total: number;
}

export type ParsedCsvDraft =
  | { ok: true; rows: CsvRow[]; columns: CsvColumn[]; detectedMatchColumn: string | null }
  | { ok: false; refusal: Refusal };

export function parseCsvDraft(text: string): ParsedCsvDraft {
  // One reader before and after a model is chosen, so the columns never differ from what import reads (#13761).
  let rows: CsvRow[];
  try {
    rows = parseCsv(text);
  } catch (err) {
    // The one thing `parseCsv` refuses is a quote that never closes.
    console.warn('[data-connector] CSV refused', err);
    return { ok: false, refusal: featureRefusal('csv.parseFailed', { reason: featureRefusal('csv.unclosedQuote') }) };
  }
  if (rows.length === 0) {
    return { ok: false, refusal: featureRefusal('csv.noRows') };
  }

  // A row wider than the header adds `col<N>` keys, so read the names off every row.
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const columns: CsvColumn[] = headers.map((name) => ({
    name,
    sampleValues: rows.slice(0, 3).map((row) => row[name] || ''),
  }));

  const globalIdCol = columns.find(
    (c) =>
      c.name.toLowerCase().includes('globalid') ||
      c.name.toLowerCase().includes('guid'),
  );

  return {
    ok: true,
    rows,
    columns,
    detectedMatchColumn: globalIdCol?.name ?? null,
  };
}

export function filterAutoDetectedMappings(autoMappings: PropertyMapping[]): MappingRow[] {
  return autoMappings
    .filter(
      (m) =>
        !m.sourceColumn.toLowerCase().includes('globalid') &&
        !m.sourceColumn.toLowerCase().includes('expressid') &&
        !m.sourceColumn.toLowerCase().includes('guid') &&
        m.sourceColumn.toLowerCase() !== 'id',
    )
    .map((m, idx) => ({
      id: `auto_${idx}_${Date.now()}`,
      sourceColumn: m.sourceColumn,
      targetPset: m.targetPset,
      targetProperty: m.targetProperty,
      valueType: m.valueType,
    }));
}

export function buildCsvDataMapping(
  matchColumn: string,
  matchType: MatchType,
  matchPset: string,
  matchProp: string,
  mappings: MappingRow[],
): DataMapping | null {
  if (!matchColumn) return null;

  const matchStrategy: MatchStrategy =
    matchType === 'property'
      ? { type: 'property', psetName: matchPset, propName: matchProp, column: matchColumn }
      : { type: matchType, column: matchColumn };

  const propertyMappings: PropertyMapping[] = mappings
    .filter((m) => m.sourceColumn && m.targetProperty)
    .map((m) => ({
      sourceColumn: m.sourceColumn,
      targetPset: m.targetPset,
      targetProperty: m.targetProperty,
      valueType: m.valueType,
    }));

  return { matchStrategy, propertyMappings };
}

export function computeMatchStats(matchResults: MatchResult[] | null): MatchStats | null {
  if (!matchResults) return null;
  const matched = matchResults.filter((r) => r.matchedEntityIds.length > 0).length;
  const unmatched = matchResults.filter((r) => r.matchedEntityIds.length === 0).length;
  const multiMatch = matchResults.filter((r) => r.matchedEntityIds.length > 1).length;
  const highConfidence = matchResults.filter((r) => r.confidence === 1).length;
  return { matched, unmatched, multiMatch, highConfidence, total: matchResults.length };
}

export function buildPreviewData(parsedRows: CsvRow[], csvColumns: CsvColumn[]): string[][] {
  if (parsedRows.length === 0) return [];
  return parsedRows.slice(0, 5).map((row) => csvColumns.map((col) => row[col.name] || ''));
}

export function buildReviewTableMapping(
  title: string,
  matchColumn: string,
  reviewKey: TableMapping['identity']['key'],
  mappings: MappingRow[],
): TableMapping {
  // Blank halves refuse as invalid-mapping
  const columns = mappings
    .filter((m) => (m.sourceColumn || m.targetProperty) && COLUMN_TYPES[m.valueType])
    .map((m) => ({
      column: m.sourceColumn,
      target: 'property' as const,
      pset: m.targetPset,
      name: m.targetProperty,
      valueType: COLUMN_TYPES[m.valueType]!,
    }));

  return {
    version: 1,
    kind: 'table.mapping',
    title,
    identity: { column: matchColumn, key: reviewKey },
    columns,
  };
}

export function deriveConnectorStep(
  columnCount: number,
  matchColumn: string,
  mappingCount: number,
  hasImportStats: boolean,
): number {
  if (hasImportStats) return 3;
  if (columnCount > 0 && matchColumn && mappingCount > 0) return 2;
  if (columnCount > 0) return 1;
  return 0;
}
