/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the unified-spatial-container diff warning parity pin
 * (#12661). The Rust half is `rust/export/tests/merged_container_diff_parity.rs`;
 * both read `rust/export/tests/fixtures/merged_container_diff_vectors.json` and
 * verify identical surviving container counts and warning strings.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IfcParser } from '@ifc-lite/parser';
import { MergedExporter, type MergeExportOptions, type MergeModelInput } from './merged-exporter.js';
import { stepRecordHead } from './step-record-frame.js';
import { readStepSlots } from './step-argument-parser.js';
import { parseStepNumber } from './step-slot-grammar.js';

interface ModelSpec {
  id: string;
  schema?: 'IFC2X3' | 'IFC4';
  lines: string[];
}

interface Case {
  name: string;
  unitReconciliation?: MergeExportOptions['unitReconciliation'];
  models: ModelSpec[];
  expectedCounts: Record<string, number>;
  /** The emitted storeys' Elevation (their last attribute), in output order. */
  expectedStoreyElevations?: number[];
  expectedWarnings: string[];
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const fixturePath = fileURLToPath(
  new URL('../../../rust/export/tests/fixtures/merged_container_diff_vectors.json', import.meta.url),
);
const cases: Case[] = JSON.parse(readFileSync(fixturePath, 'utf8')).cases;

async function buildModel(spec: ModelSpec): Promise<MergeModelInput> {
  const schema = spec.schema ?? 'IFC4';
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');", `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;', 'DATA;', ...spec.lines, 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const dataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
  return { id: spec.id, name: spec.id, dataStore };
}

function countType(content: string, typeUpper: string): number {
  return content.split('\n').filter(line => {
    const head = stepRecordHead(line);
    return head !== null && line.slice(head.typeStart, head.typeEnd).toUpperCase() === typeUpper;
  }).length;
}

function storeyElevations(content: string): number[] {
  return content.split('\n').flatMap(line => {
    const record = readStepSlots(line);
    return record?.type.toUpperCase() === 'IFCBUILDINGSTOREY' ? [parseStepNumber(record.slots.at(-1) ?? '')] : [];
  });
}

describe('merged container-diff warning parity vectors (#12661)', () => {
  it('has cases', () => expect(cases.length).toBeGreaterThan(0));

  for (const c of cases) {
    it(c.name, async () => {
      const inputs = await Promise.all(c.models.map(buildModel));
      const result = new MergedExporter(inputs).export({
        schema: 'IFC4',
        ...(c.unitReconciliation ? { unitReconciliation: c.unitReconciliation } : {}),
      });
      const content = new TextDecoder().decode(result.content);
      for (const [typeUpper, expected] of Object.entries(c.expectedCounts)) {
        expect(countType(content, typeUpper), typeUpper).toBe(expected);
      }
      if (c.expectedStoreyElevations) expect(storeyElevations(content)).toEqual(c.expectedStoreyElevations);
      const containerWarnings = result.stats.warnings.filter(w => w.includes('(#12661)') || w.includes('(#12648)'));
      expect(containerWarnings).toEqual(c.expectedWarnings);
    });
  }
});
