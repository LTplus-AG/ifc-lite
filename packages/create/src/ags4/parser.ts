/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Strict AGS 4 tabular file parser.
 *
 * Enforces the public AGS 4 file rules:
 * - Per-group descriptor order: `GROUP` -> `HEADING` -> `UNIT` -> `TYPE` -> `DATA`*
 * - Unique group names across the file and unique non-empty headings per group.
 * - Exact column count agreement across `HEADING`, `UNIT`, `TYPE`, and every `DATA` row.
 * - Eager input limits (bytes, lines, groups, columns, rows, field length).
 */

import { decodeAgs4Input, parseAgs4Line } from './csv-line.js';
import { resolveAgs4Limits } from './limits.js';
import {
  Ags4Error,
  type Ags4Document,
  type Ags4GroupData,
  type Ags4ParseOptions,
} from './types.js';

const DESCRIPTORS = new Set(['GROUP', 'HEADING', 'UNIT', 'TYPE', 'DATA']);
const GROUP_NAME_RE = /^[A-Z0-9_]+$/;

type GroupBuilder = {
  name: string;
  lineNumber: number;
  headings?: string[];
  units?: string[];
  types?: string[];
  rows: Record<string, string>[];
  rowLines: number[];
};

function finalizeGroup(builder: GroupBuilder): Ags4GroupData {
  if (!builder.headings || !builder.units || !builder.types) {
    const missing = !builder.headings ? 'HEADING' : !builder.units ? 'UNIT' : 'TYPE';
    throw new Ags4Error(
      'INVALID_STRUCTURE',
      `Group "${builder.name}" (line ${builder.lineNumber}) is missing its required ${missing} row`,
      { group: builder.name, line: builder.lineNumber },
    );
  }
  return {
    name: builder.name,
    headings: builder.headings,
    units: builder.units,
    types: builder.types,
    rows: builder.rows,
    rowLines: builder.rowLines,
    lineNumber: builder.lineNumber,
  };
}

function buildDictionaries(groups: ReadonlyMap<string, Ags4GroupData>): {
  abbreviations: Map<string, Map<string, string>>;
  unitDefinitions: Map<string, string>;
  typeDefinitions: Map<string, string>;
} {
  const abbreviations = new Map<string, Map<string, string>>();
  const abbrGroup = groups.get('ABBR');
  if (abbrGroup) {
    for (const row of abbrGroup.rows) {
      const heading = (row['ABBR_HDNG'] ?? '').trim().toUpperCase();
      const code = (row['ABBR_CODE'] ?? '').trim();
      const desc = (row['ABBR_DESC'] ?? '').trim();
      if (!heading || !code) continue;
      let byCode = abbreviations.get(heading);
      if (!byCode) {
        byCode = new Map<string, string>();
        abbreviations.set(heading, byCode);
      }
      byCode.set(code, desc);
    }
  }

  const unitDefinitions = new Map<string, string>();
  const unitGroup = groups.get('UNIT');
  if (unitGroup) {
    for (const row of unitGroup.rows) {
      const code = (row['UNIT_UNIT'] ?? '').trim();
      const desc = (row['UNIT_DESC'] ?? '').trim();
      if (code) unitDefinitions.set(code, desc);
    }
  }

  const typeDefinitions = new Map<string, string>();
  const typeGroup = groups.get('TYPE');
  if (typeGroup) {
    for (const row of typeGroup.rows) {
      const code = (row['TYPE_TYPE'] ?? '').trim();
      const desc = (row['TYPE_DESC'] ?? '').trim();
      if (code) typeDefinitions.set(code, desc);
    }
  }

  return { abbreviations, unitDefinitions, typeDefinitions };
}

/**
 * Parse an AGS 4 ground investigation file from UTF-8 text or bytes.
 */
export function parseAgs4(
  input: string | Uint8Array,
  options: Ags4ParseOptions = {},
): Ags4Document {
  const limits = resolveAgs4Limits(options.limits);
  const { text, byteLength } = decodeAgs4Input(input, limits);

  const groups = new Map<string, Ags4GroupData>();
  const groupOrder: string[] = [];
  let current: GroupBuilder | null = null;
  let totalDataRows = 0;
  let lineCount = 0;
  let cursor = 0;

  while (cursor <= text.length) {
    lineCount += 1;
    if (lineCount > limits.maxLines) {
      throw new Ags4Error(
        'LIMIT_EXCEEDED',
        `AGS 4 input exceeds limit of ${limits.maxLines} lines`,
      );
    }
    const lineNumber = lineCount;
    let end = cursor;
    while (end < text.length && text.charCodeAt(end) !== 0x0a && text.charCodeAt(end) !== 0x0d) {
      end += 1;
    }
    const rawLine = text.slice(cursor, end);
    if (end >= text.length) {
      cursor = text.length + 1;
    } else if (text.charCodeAt(end) === 0x0d && text.charCodeAt(end + 1) === 0x0a) {
      cursor = end + 2;
    } else {
      cursor = end + 1;
    }
    if (rawLine.trim() === '') continue;

    const fields = parseAgs4Line(rawLine, lineNumber, limits);
    const descriptor = fields[0];
    if (!DESCRIPTORS.has(descriptor)) {
      throw new Ags4Error(
        'INVALID_STRUCTURE',
        `Line ${lineNumber}: unknown AGS 4 data descriptor "${descriptor}" (expected GROUP, HEADING, UNIT, TYPE, or DATA)`,
        { line: lineNumber, group: current?.name },
      );
    }

    if (descriptor === 'GROUP') {
      if (current) {
        groups.set(current.name, finalizeGroup(current));
        current = null;
      }
      if (fields.length !== 2) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: GROUP row must have exactly 2 fields (got ${fields.length})`,
          { line: lineNumber },
        );
      }
      const groupName = fields[1].trim().toUpperCase();
      if (!groupName || !GROUP_NAME_RE.test(groupName)) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: invalid GROUP name "${fields[1]}"`,
          { line: lineNumber },
        );
      }
      if (groups.has(groupName)) {
        throw new Ags4Error(
          'DUPLICATE_GROUP',
          `Line ${lineNumber}: duplicate GROUP "${groupName}"`,
          { group: groupName, line: lineNumber },
        );
      }
      if (groupOrder.length >= limits.maxGroups) {
        throw new Ags4Error(
          'LIMIT_EXCEEDED',
          `Line ${lineNumber}: group count exceeds limit of ${limits.maxGroups} groups`,
          { group: groupName, line: lineNumber },
        );
      }
      groupOrder.push(groupName);
      current = { name: groupName, lineNumber, rows: [], rowLines: [] };
      continue;
    }

    if (!current) {
      throw new Ags4Error(
        'INVALID_STRUCTURE',
        `Line ${lineNumber}: "${descriptor}" row appeared before any GROUP row`,
        { line: lineNumber },
      );
    }

    const values = fields.slice(1);

    if (descriptor === 'HEADING') {
      if (current.headings) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: duplicate HEADING row in group "${current.name}"`,
          { group: current.name, line: lineNumber },
        );
      }
      if (values.length === 0) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: HEADING row in group "${current.name}" must declare at least one column`,
          { group: current.name, line: lineNumber },
        );
      }
      if (values.length > limits.maxColumnsPerGroup) {
        throw new Ags4Error(
          'LIMIT_EXCEEDED',
          `Line ${lineNumber}: group "${current.name}" has ${values.length} columns, exceeding limit of ${limits.maxColumnsPerGroup}`,
          { group: current.name, line: lineNumber },
        );
      }
      const seenHeadings = new Set<string>();
      const normalizedHeadings: string[] = [];
      for (const h of values) {
        const name = h.trim().toUpperCase();
        if (!name) {
          throw new Ags4Error(
            'INVALID_STRUCTURE',
            `Line ${lineNumber}: empty heading name in group "${current.name}"`,
            { group: current.name, line: lineNumber },
          );
        }
        if (seenHeadings.has(name)) {
          throw new Ags4Error(
            'INVALID_STRUCTURE',
            `Line ${lineNumber}: duplicate heading "${name}" in group "${current.name}"`,
            { group: current.name, line: lineNumber },
          );
        }
        seenHeadings.add(name);
        normalizedHeadings.push(name);
      }
      current.headings = normalizedHeadings;
      continue;
    }

    if (descriptor === 'UNIT') {
      if (!current.headings || current.units) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: UNIT row must immediately follow HEADING in group "${current.name}"`,
          { group: current.name, line: lineNumber },
        );
      }
      if (values.length !== current.headings.length) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: UNIT row in group "${current.name}" has ${values.length} fields, expected ${current.headings.length}`,
          { group: current.name, line: lineNumber },
        );
      }
      current.units = values;
      continue;
    }

    if (descriptor === 'TYPE') {
      if (!current.headings || !current.units || current.types) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: TYPE row must immediately follow UNIT in group "${current.name}"`,
          { group: current.name, line: lineNumber },
        );
      }
      if (values.length !== current.headings.length) {
        throw new Ags4Error(
          'INVALID_STRUCTURE',
          `Line ${lineNumber}: TYPE row in group "${current.name}" has ${values.length} fields, expected ${current.headings.length}`,
          { group: current.name, line: lineNumber },
        );
      }
      current.types = values;
      continue;
    }

    // DATA row
    if (!current.headings || !current.units || !current.types) {
      throw new Ags4Error(
        'INVALID_STRUCTURE',
        `Line ${lineNumber}: DATA row in group "${current.name}" appeared before HEADING, UNIT, and TYPE rows`,
        { group: current.name, line: lineNumber },
      );
    }
    if (values.length !== current.headings.length) {
      throw new Ags4Error(
        'INVALID_STRUCTURE',
        `Line ${lineNumber}: DATA row in group "${current.name}" has ${values.length} fields, expected ${current.headings.length}`,
        { group: current.name, line: lineNumber },
      );
    }
    if (current.rows.length >= limits.maxRowsPerGroup) {
      throw new Ags4Error(
        'LIMIT_EXCEEDED',
        `Line ${lineNumber}: group "${current.name}" exceeds limit of ${limits.maxRowsPerGroup} rows`,
        { group: current.name, line: lineNumber },
      );
    }
    totalDataRows += 1;
    if (totalDataRows > limits.maxTotalRows) {
      throw new Ags4Error(
        'LIMIT_EXCEEDED',
        `Line ${lineNumber}: total DATA row count exceeds limit of ${limits.maxTotalRows} rows`,
        { group: current.name, line: lineNumber },
      );
    }

    const row: Record<string, string> = Object.create(null) as Record<string, string>;
    for (let c = 0; c < current.headings.length; c += 1) {
      row[current.headings[c]] = values[c];
    }
    current.rows.push(row);
    current.rowLines.push(lineNumber);
  }

  if (current) {
    groups.set(current.name, finalizeGroup(current));
  }

  if (groups.size === 0) {
    throw new Ags4Error('EMPTY_INPUT', 'AGS 4 input contains no GROUP records');
  }

  const { abbreviations, unitDefinitions, typeDefinitions } = buildDictionaries(groups);

  return {
    groups,
    groupOrder,
    abbreviations,
    unitDefinitions,
    typeDefinitions,
    stats: {
      byteLength,
      lineCount,
      groupCount: groups.size,
      totalDataRows,
    },
  };
}
