/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The text side of `CsvConnector`: CSV content to rows, and header names to
 * default property mappings. Neither touches the model.
 */

import { PropertyValueType } from '@ifc-lite/data';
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
 * Parse CSV content into rows
 */
export function parseCsv(content: string, options: CsvParseOptions = {}): CsvRow[] {
  const delimiter = options.delimiter || ',';
  const hasHeader = options.hasHeader !== false;
  const skipEmpty = options.skipEmpty !== false;

  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return [];

  // Parse header
  let headers: string[];
  let dataStartIndex: number;

  if (hasHeader) {
    headers = parseCsvLine(lines[0], delimiter);
    dataStartIndex = 1;
  } else {
    // Generate column names: col1, col2, etc.
    const firstLine = parseCsvLine(lines[0], delimiter);
    headers = firstLine.map((_, i) => `col${i + 1}`);
    dataStartIndex = 0;
  }

  // Parse data rows
  const rows: CsvRow[] = [];
  for (let i = dataStartIndex; i < lines.length; i++) {
    const line = lines[i].trim();
    if (skipEmpty && !line) continue;

    const values = parseCsvLine(line, delimiter);
    const row: CsvRow = {};

    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = values[j] || '';
    }

    rows.push(row);
  }

  return rows;
}

/**
 * Parse a single CSV line respecting quoted values
 */
function parseCsvLine(line: string, delimiter: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        // Escaped quote
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  values.push(current.trim());
  return values;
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
    { pattern: /^fire\s*rating$/i, pset: 'Pset_WallCommon', prop: 'FireRating', type: PropertyValueType.String },
    { pattern: /^load\s*bearing$/i, pset: 'Pset_WallCommon', prop: 'LoadBearing', type: PropertyValueType.Boolean },
    { pattern: /^is\s*external$/i, pset: 'Pset_WallCommon', prop: 'IsExternal', type: PropertyValueType.Boolean },
    { pattern: /^acoustic\s*rating$/i, pset: 'Pset_WallCommon', prop: 'AcousticRating', type: PropertyValueType.String },
    { pattern: /^thermal\s*transmittance$/i, pset: 'Pset_WallCommon', prop: 'ThermalTransmittance', type: PropertyValueType.Real },
    { pattern: /^manufacturer$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'Manufacturer', type: PropertyValueType.String },
    { pattern: /^model\s*reference$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'ModelReference', type: PropertyValueType.String },
    { pattern: /^article\s*number$/i, pset: 'Pset_ManufacturerTypeInformation', prop: 'ArticleNumber', type: PropertyValueType.String },
  ];

  for (const header of headers) {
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
      mappings.push({
        sourceColumn: header,
        targetPset: 'Pset_Custom',
        targetProperty: cleanPropertyName(header),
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
