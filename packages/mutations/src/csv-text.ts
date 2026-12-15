/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The text side of `CsvConnector`: CSV content to rows, header names to
 * default property mappings, and a mapping's set name for one entity class.
 * None of it touches the model.
 */

import { IFC_ENTITY_NAMES, PropertyValueType, parseCsvText } from '@ifc-lite/data';
import type { PropertyValue } from './types.js';
import type { CsvRow } from './csv-match.js';

/**
 * Mapping from CSV column to IFC property
 */
export interface PropertyMapping {
  /** CSV column name */
  sourceColumn: string;
  /** Target property set name */
  targetPset: string;
  /** Target property name */
  targetProperty: string;
  /** Value type */
  valueType: PropertyValueType;
  /** Optional value transformation */
  transform?: (value: string) => PropertyValue;
}

/**
 * CSV parsing options
 */
export interface CsvParseOptions {
  /** Delimiter character (default: ',') */
  delimiter?: string;
  /** Has header row (default: true) */
  hasHeader?: boolean;
  /** Skip empty rows (default: true) */
  skipEmpty?: boolean;
}

/**
 * Parse CSV content into rows, through the shared RFC 4180 reader: a quoted
 * cell may hold the delimiter, doubled quotes or a line break, may follow
 * spaces, and must close (an unclosed quote throws); a quote inside an
 * unquoted cell is a literal character. Cells are trimmed. Blank lines before
 * the header are skipped. A repeated header name gets a `_2`, `_3` … suffix
 * that no other header has, and an empty header cell or a cell past the header
 * width is kept under `col<N>` (its 1-based position, suffixed the same way if
 * taken), so no cell is dropped silently
 * (#13761).
 */
export function parseCsv(content: string, options: CsvParseOptions = {}): CsvRow[] {
  const delimiter = options.delimiter || ',';
  const hasHeader = options.hasHeader !== false;
  const skipEmpty = options.skipEmpty !== false;

  // Blank lines before a header are skipped; a header of empty cells (`,`) is still a header.
  // With `skipEmpty` off, a blank last line is an empty record too.
  const parsed = parseCsvText(content, {
    delimiter,
    unclosedQuote: 'error',
    skipLeadingBlankLines: hasHeader,
    keepBlankLastLine: !skipEmpty,
  });
  if (parsed.header.length === 0) return [];
  const lines = [parsed.header, ...parsed.rows.map((row) => row.fields)].map((fields) => fields.map((cell) => cell.trim()));
  const isBlank = (fields: readonly string[]) => fields.every((cell) => cell === '');

  // An empty header cell is named like an overflow cell; every literal name is
  // reserved first, so a repeat's suffix never takes a real header's name.
  // Headerless, there are no header names: every row is named by its own width below.
  const names = hasHeader ? lines[0] : [];
  const pool = new UniqueNames(names.filter(Boolean));
  const used = new Set<string>();
  const headers = names.map((name, i) => {
    if (!name) return pool.claim(`col${i + 1}`);
    const unique = used.has(name) ? pool.claim(name) : name;
    used.add(unique);
    return unique;
  });
  const width = headers.length;
  const rows: CsvRow[] = [];
  for (const values of lines.slice(hasHeader ? 1 : 0)) {
    if (skipEmpty && isBlank(values)) continue;
    // A cell past the header width gets a name of its own, the same in every
    // row, but only the rows that have such a cell carry it.
    while (headers.length < values.length) headers.push(pool.claim(`col${headers.length + 1}`));
    // `Object.fromEntries` defines plain own properties, so a `__proto__` header is a column like any other.
    rows.push(Object.fromEntries(headers.slice(0, Math.max(width, values.length)).map((header, j) => [header, values[j] ?? ''])));
  }
  return rows;
}

/** Hands out `base`, or `base_2`, `base_3` … when taken, remembering each base's next suffix so repeats stay linear. */
class UniqueNames {
  private readonly taken: Set<string>;
  private readonly next = new Map<string, number>();

  constructor(reserved: Iterable<string> = []) {
    this.taken = new Set(reserved);
  }

  claim(base: string): string {
    let unique = base;
    let n = this.next.get(base) ?? 2;
    while (this.taken.has(unique)) unique = `${base}_${n++}`;
    this.next.set(base, n);
    this.taken.add(unique);
    return unique;
  }
}

/**
 * A `targetPset` holding this token is resolved per written entity: `{Class}`
 * becomes the entity's IFC class without its `Ifc` prefix, so one mapping
 * writes `Pset_WallCommon` on a wall and `Pset_DoorCommon` on a door (#13761).
 */
const CLASS_COMMON_PSET = 'Pset_{Class}Common';

/**
 * `targetPset` with any `{Class}` token replaced for an entity of class
 * `ifcClass` (any case: `IfcDoor`, `IFCDOOR`). The `StandardCase` and
 * `ElementedCase` subclasses and the `Type` and `Style` objects share their
 * element's set (`IfcWallStandardCase`, `IfcWallType` → `Wall`). A name with no token is returned unchanged; `null` when the
 * token is present but the class is unknown.
 */
export function resolveTargetPset(targetPset: string, ifcClass: string | undefined): string | null {
  if (!targetPset.includes('{Class}')) return targetPset;
  const canonical = ifcClass ? IFC_ENTITY_NAMES[ifcClass.toUpperCase()] ?? ifcClass : '';
  if (!/^Ifc[A-Z]/.test(canonical)) return null;
  return targetPset.replaceAll('{Class}', canonical.slice(3).replace(/(StandardCase|ElementedCase|Type|Style)$/, ''));
}

/**
 * Auto-detect column mappings based on column names
 */
export function autoDetectCsvMappings(headers: string[]): PropertyMapping[] {
  const mappings: PropertyMapping[] = [];

  // Common property patterns
  const patterns: Array<{
    pattern: RegExp;
    pset: string;
    prop: string;
    type: PropertyValueType;
  }> = [
    { pattern: /^fire\s*rating$/i, pset: CLASS_COMMON_PSET, prop: 'FireRating', type: PropertyValueType.String },
    { pattern: /^load\s*bearing$/i, pset: CLASS_COMMON_PSET, prop: 'LoadBearing', type: PropertyValueType.Boolean },
    { pattern: /^is\s*external$/i, pset: CLASS_COMMON_PSET, prop: 'IsExternal', type: PropertyValueType.Boolean },
    { pattern: /^acoustic\s*rating$/i, pset: CLASS_COMMON_PSET, prop: 'AcousticRating', type: PropertyValueType.String },
    { pattern: /^thermal\s*transmittance$/i, pset: CLASS_COMMON_PSET, prop: 'ThermalTransmittance', type: PropertyValueType.Real },
    { pattern: /^manufacturer$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'Manufacturer', type: PropertyValueType.String },
    { pattern: /^model\s*reference$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'ModelReference', type: PropertyValueType.String },
    { pattern: /^article\s*number$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'ArticleNumber', type: PropertyValueType.String },
  ];

  const customNames = new UniqueNames();
  for (const [index, header] of headers.entries()) {
    // Skip common ID columns
    if (/^(global\s*id|express\s*id|id|guid)$/i.test(header)) {
      continue;
    }

    // Check against known patterns
    let matched = false;
    for (const { pattern, pset, prop, type } of patterns) {
      if (pattern.test(header)) {
        mappings.push({
          sourceColumn: header,
          targetPset: pset,
          targetProperty: prop,
          valueType: type,
        });
        matched = true;
        break;
      }
    }

    // Default: use as custom property
    if (!matched) {
      // Never an empty name, and never two columns writing one property (#13761).
      const targetProperty = customNames.claim(cleanPropertyName(header) || `Column_${index + 1}`);
      mappings.push({
        sourceColumn: header,
        targetPset: 'Pset_Custom',
        targetProperty,
        valueType: PropertyValueType.String,
      });
    }
  }

  return mappings;
}

/**
 * Clean a string to be a valid property name
 */
function cleanPropertyName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}
