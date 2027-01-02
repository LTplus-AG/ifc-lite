/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure CSV importer for IFC 5D cost estimates.
 *
 * Documented layout (comma, semicolon, tab or pipe delimited; UTF-8/UTF-16):
 *   `Name,IfcClass,Unit,Quantity,Rate,Currency` (optional `Storey`, `Identification`)
 *
 * - At least one of `Name` or `IfcClass` is required per row.
 * - `Quantity` is optional: when omitted and `IfcClass` matches physical
 *   elements in the model, the real quantity for `Unit` is taken from the
 *   model. Missing model quantities stay `null` (never coerced to `0`).
 * - Bad rows are reported with 1-based source line numbers and structured codes
 *   so the UI can display localized diagnostics.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { detectDelimiter, splitCsvRows } from '@/components/viewer/schedule/import/csv';
import {
  collectCostElementGroups,
  type CostElementGroup,
  type CostQuantityBasis,
} from './cost-estimate-generator';
import { isValidCurrencyCode, type CostEstimateWriteItem } from './cost-estimate-writer';

export type CostCsvRowIssueCode =
  | 'missing-name-and-class'
  | 'invalid-unit'
  | 'invalid-quantity'
  | 'invalid-count'
  | 'invalid-rate'
  | 'invalid-currency'
  | 'missing-quantity'
  | 'missing-model-quantity'
  | 'ambiguous-storey';

export interface CostCsvRowIssue {
  line: number;
  code: CostCsvRowIssueCode;
  value?: string;
}

export interface ParsedCostCsvRow {
  line: number;
  name: string;
  ifcClass?: string;
  storey?: string;
  storeyKey?: string;
  identification?: string;
  basis: CostQuantityBasis;
  /** Resolved finite non-negative quantity (from CSV or model). */
  quantity: number;
  quantitySource: 'csv' | 'model';
  /** Coverage metadata when `quantitySource === 'model'` and some matched elements lacked the quantity. */
  partialCoverage?: { measuredCount: number; totalCount: number; missingCount: number };
  rate: number;
  currency: string;
  elementIds: number[];
}

export interface ParsedCostCsvResult {
  rows: ParsedCostCsvRow[];
  errors: CostCsvRowIssue[];
  warnings: CostCsvRowIssue[];
  fatalError?: 'empty-file' | 'missing-required-columns';
}

export const COST_CSV_SAMPLE = [
  'Name,IfcClass,Unit,Quantity,Rate,Currency',
  'Exterior walls,IfcWall,m2,,180,EUR',
  'Floor slabs,IfcSlab,m2,,145,EUR',
  'Interior doors,IfcDoor,count,,850,EUR',
  'Site mobilisation,,count,1,5000,EUR',
].join('\n');

const COLUMN_ALIASES: Record<string, readonly string[]> = {
  name: ['name', 'item', 'title', 'position', 'bezeichnung', 'description', 'nom', 'nome', 'voce'],
  ifcClass: ['ifcclass', 'class', 'ifctype', 'type', 'entity', 'klasse', 'classe'],
  unit: ['unit', 'basis', 'uom', 'einheit', 'unite', 'unita'],
  quantity: ['quantity', 'qty', 'menge', 'quantite', 'quantita'],
  rate: ['rate', 'unitrate', 'unitprice', 'price', 'preis', 'einheitspreis', 'prix', 'prezzo', 'tarif'],
  currency: ['currency', 'curr', 'waehrung', 'wahrung', 'devise', 'valuta'],
  storey: ['storey', 'story', 'level', 'floor', 'geschoss', 'etage', 'piano'],
  identification: ['identification', 'id', 'code', 'pos', 'nr'],
};

const UNIT_ALIASES: Record<string, CostQuantityBasis> = {
  count: 'count',
  ea: 'count',
  each: 'count',
  pc: 'count',
  pcs: 'count',
  piece: 'count',
  pieces: 'count',
  item: 'count',
  items: 'count',
  stk: 'count',
  st: 'count',
  stuck: 'count',
  stueck: 'count',
  u: 'count',
  nr: 'count',
  no: 'count',
  m2: 'area',
  'm²': 'area',
  sqm: 'area',
  area: 'area',
  flaeche: 'area',
  flache: 'area',
  surface: 'area',
  m3: 'volume',
  'm³': 'volume',
  cbm: 'volume',
  volume: 'volume',
  volumen: 'volume',
  m: 'length',
  lm: 'length',
  ml: 'length',
  length: 'length',
  laenge: 'length',
  lange: 'length',
  longueur: 'length',
  lunghezza: 'length',
};

function normalizeHeader(cell: string): string {
  return cell
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function mapCostColumns(headerRow: readonly string[]): Record<string, number> {
  const mapped: Record<string, number> = {};
  headerRow.forEach((raw, index) => {
    const key = normalizeHeader(raw);
    for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
      if (mapped[field] === undefined && aliases.includes(key)) {
        mapped[field] = index;
        break;
      }
    }
  });
  return mapped;
}

function parseUnitCell(raw: string | undefined): CostQuantityBasis | null {
  if (!raw) return 'count';
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '');
  return UNIT_ALIASES[normalized] ?? null;
}

function parseNonNegativeNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (cleaned === '') return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

/**
 * Parse a cost CSV string and optionally resolve omitted quantities and 3D
 * element assignments from `store` + `view` using `IfcClass` (and `Storey`).
 */
export function parseCostCsv(
  text: string,
  options: {
    defaultCurrency: string;
    store?: IfcDataStore | null;
    view?: MutablePropertyView | null;
  },
): ParsedCostCsvResult {
  const firstLine = text.split('\n', 1)[0] ?? '';
  const delimiter = detectDelimiter(firstLine);
  const rawRows = splitCsvRows(text, delimiter)
    .map((row, index) => ({ row, line: index + 1 }))
    .filter(entry => entry.row.some(cell => cell.trim() !== ''));

  if (rawRows.length < 2) {
    return { rows: [], errors: [], warnings: [], fatalError: 'empty-file' };
  }

  const columns = mapCostColumns(rawRows[0]!.row);
  if ((columns.name === undefined && columns.ifcClass === undefined) || columns.rate === undefined) {
    return { rows: [], errors: [], warnings: [], fatalError: 'missing-required-columns' };
  }

  const cellAt = (row: string[], key: string): string | undefined => {
    const idx = columns[key];
    if (idx === undefined) return undefined;
    const val = row[idx]?.trim();
    return val ? val : undefined;
  };

  // Lazy model grouping only if the CSV actually mentions an IfcClass column.
  let classGroups: Map<string, CostElementGroup> | undefined;
  let storeyClassGroups: Map<string, CostElementGroup[]> | undefined;
  const findModelGroup = (
    ifcClass: string,
    storey?: string,
  ): { status: 'matched'; group: CostElementGroup } | { status: 'none' } | { status: 'ambiguous' } => {
    if (!options.store) return { status: 'none' };
    const upperClass = ifcClass.toUpperCase();
    if (storey) {
      if (!storeyClassGroups) {
        storeyClassGroups = new Map();
        const { groups } = collectCostElementGroups(options.store, options.view, 'storey-class');
        for (const group of groups) {
          if (group.storeyName) {
            const key = `${group.storeyName.trim().toLowerCase()}|${group.ifcClass.toUpperCase()}`;
            const list = storeyClassGroups.get(key) ?? [];
            list.push(group);
            storeyClassGroups.set(key, list);
          }
        }
      }
      const matches = storeyClassGroups.get(`${storey.trim().toLowerCase()}|${upperClass}`) ?? [];
      if (matches.length > 1) return { status: 'ambiguous' };
      return matches.length === 1 ? { status: 'matched', group: matches[0] } : { status: 'none' };
    }
    if (!classGroups) {
      classGroups = new Map();
      const { groups } = collectCostElementGroups(options.store, options.view, 'class');
      for (const group of groups) classGroups.set(group.ifcClass.toUpperCase(), group);
    }
    const found = classGroups.get(upperClass);
    return found ? { status: 'matched', group: found } : { status: 'none' };
  };

  const rows: ParsedCostCsvRow[] = [];
  const errors: CostCsvRowIssue[] = [];
  const warnings: CostCsvRowIssue[] = [];
  const fallbackCurrency = options.defaultCurrency.trim().toUpperCase();

  for (const { row, line } of rawRows.slice(1)) {
    const nameCell = cellAt(row, 'name');
    const classCell = cellAt(row, 'ifcClass');
    if (!nameCell && !classCell) {
      errors.push({ line, code: 'missing-name-and-class' });
      continue;
    }

    const unitCell = cellAt(row, 'unit');
    const basis = parseUnitCell(unitCell);
    if (!basis) {
      errors.push({ line, code: 'invalid-unit', value: unitCell });
      continue;
    }

    const rateCell = cellAt(row, 'rate');
    const rate = rateCell !== undefined ? parseNonNegativeNumber(rateCell) : null;
    if (rate === null) {
      errors.push({ line, code: 'invalid-rate', value: rateCell ?? '' });
      continue;
    }

    const currencyCell = cellAt(row, 'currency');
    const currency = (currencyCell ?? fallbackCurrency).trim().toUpperCase();
    if (!isValidCurrencyCode(currency)) {
      errors.push({ line, code: 'invalid-currency', value: currencyCell });
      continue;
    }

    const storeyCell = cellAt(row, 'storey');
    const lookup = classCell ? findModelGroup(classCell, storeyCell) : { status: 'none' as const };
    if (lookup.status === 'ambiguous') {
      errors.push({ line, code: 'ambiguous-storey', value: storeyCell ?? '' });
      continue;
    }
    const matchedGroup = lookup.status === 'matched' ? lookup.group : undefined;

    const quantityCell = cellAt(row, 'quantity');
    let quantity: number;
    let quantitySource: ParsedCostCsvRow['quantitySource'];
    let partialCoverage: ParsedCostCsvRow['partialCoverage'];
    if (quantityCell !== undefined) {
      const parsedQty = parseNonNegativeNumber(quantityCell);
      if (parsedQty === null) {
        errors.push({ line, code: 'invalid-quantity', value: quantityCell });
        continue;
      }
      if (basis === 'count' && !Number.isInteger(parsedQty)) {
        errors.push({ line, code: 'invalid-count', value: quantityCell });
        continue;
      }
      quantity = parsedQty;
      quantitySource = 'csv';
    } else if (matchedGroup) {
      const modelSummary = matchedGroup.quantities[basis];
      if (modelSummary.value === null) {
        errors.push({ line, code: 'missing-model-quantity', value: `${classCell} (${basis})` });
        continue;
      }
      quantity = modelSummary.value;
      quantitySource = 'model';
      if (modelSummary.missingCount > 0 && basis !== 'count') {
        partialCoverage = {
          measuredCount: modelSummary.measuredCount,
          totalCount: matchedGroup.elementCount,
          missingCount: modelSummary.missingCount,
        };
      }
    } else {
      errors.push({ line, code: 'missing-quantity', value: classCell ?? nameCell ?? '' });
      continue;
    }

    const storeyKey = storeyCell
      ? (matchedGroup?.storeyId !== undefined ? `storey:${matchedGroup.storeyId}` : `csv-storey:${storeyCell.toLowerCase()}`)
      : undefined;

    rows.push({
      line,
      name: nameCell ?? matchedGroup?.ifcClass ?? classCell!,
      ifcClass: matchedGroup?.ifcClass ?? classCell,
      storey: storeyCell,
      ...(storeyKey ? { storeyKey } : {}),
      identification: cellAt(row, 'identification'),
      basis,
      quantity,
      quantitySource,
      ...(partialCoverage ? { partialCoverage } : {}),
      rate,
      currency,
      elementIds: matchedGroup ? matchedGroup.elementIds : [],
    });
  }

  return { rows, errors, warnings };
}

/** Convert parsed CSV rows into the canonical writer payload. */
export function csvRowsToWriteItems(
  rows: readonly ParsedCostCsvRow[],
  formatPartialDescription?: (row: ParsedCostCsvRow) => string | undefined,
): CostEstimateWriteItem[] {
  return rows.map(row => {
    const description = row.partialCoverage
      ? (formatPartialDescription?.(row)
        ?? `Partial quantity: ${row.partialCoverage.measuredCount} of ${row.partialCoverage.totalCount} elements priced (${row.partialCoverage.missingCount} without ${row.basis})`)
      : undefined;
    return {
      name: row.name,
      ...(description ? { description } : {}),
      ...(row.identification ? { identification: row.identification } : {}),
      ...(row.storey ? { storeyKey: row.storeyKey ?? `csv-storey:${row.storey.toLowerCase()}`, storeyName: row.storey } : {}),
      basis: row.basis,
      quantity: row.quantity,
      rate: row.rate,
      currency: row.currency,
      ...(row.elementIds.length > 0 ? { elementIds: row.elementIds } : {}),
    };
  });
}
