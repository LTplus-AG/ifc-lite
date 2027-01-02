/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const HEADER_AND_BASE = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('minimal.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#10));',
  '#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
];

function buildStep(extraRecords: string[]): Uint8Array {
  return new TextEncoder().encode([
    ...HEADER_AND_BASE,
    ...extraRecords,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n'));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('StepExporter preserveSource with repeated STEP ids (#15456)', () => {
  it.each([true, 'prefer'] as const)(
    'refuses raw source passthrough for preserveSource=%s so only the last record is written with a warning',
    async (preserveSource) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const bytes = buildStep([
        "#50=IFCWALL('0000000000000000000050',$,'First',$,$,$,$,$,$);",
        "#50=IFCSLAB('0000000000000000000051',$,'Last',$,$,$,$,$,$);",
      ]);
      const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, {
        disableWorkerScan: true,
      });

      const result = new StepExporter(store).export({
        schema: 'IFC4',
        preserveSource,
      });
      const out = new TextDecoder().decode(result.content);

      expect(out).not.toContain('IFCWALL');
      expect(out).not.toContain("'First'");
      expect(out).toContain("#50=IFCSLAB('0000000000000000000051',$,'Last'");
      expect(out.match(/^#50=/gm)).toHaveLength(1);
      expect(result.stats.warnings.some((w) => w.includes('#50') && w.includes('more than once'))).toBe(true);
    },
  );

  it.each([true, 'prefer'] as const)(
    'retains physical export rows and warns for cross-partition repeat (wall -> property atom) with deferPropertyAtomIndex=true (preserveSource=%s)',
    async (preserveSource) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const bytes = buildStep([
        "#50=IFCWALL('0000000000000000000050',$,'First',$,$,$,$,$,$);",
        "#50=IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(200.),$);",
      ]);
      const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, {
        disableWorkerScan: true,
        deferPropertyAtomIndex: true,
      });

      const result = new StepExporter(store).export({
        schema: 'IFC4',
        preserveSource,
      });
      const out = new TextDecoder().decode(result.content);

      expect(out).not.toContain('IFCWALL');
      expect(out).not.toContain("'First'");
      expect(out).toContain("#50=IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(200.),$);");
      expect(out.match(/^#50=/gm)).toHaveLength(1);
      expect(result.stats.warnings.some((w) => w.includes('#50') && w.includes('more than once'))).toBe(true);
    },
  );

  it.each([true, 'prefer'] as const)(
    'retains physical export rows and warns for cross-partition repeat (property atom -> wall) with deferPropertyAtomIndex=true (preserveSource=%s)',
    async (preserveSource) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const bytes = buildStep([
        "#50=IFCPROPERTYSINGLEVALUE('Width',$,IFCREAL(200.),$);",
        "#50=IFCWALL('0000000000000000000050',$,'First',$,$,$,$,$,$);",
        "#51=IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(300.),$);",
      ]);
      const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, {
        disableWorkerScan: true,
        deferPropertyAtomIndex: true,
      });

      const result = new StepExporter(store).export({
        schema: 'IFC4',
        preserveSource,
      });
      const out = new TextDecoder().decode(result.content);

      expect(out).not.toContain("'Width'");
      expect(out).toContain("#50=IFCWALL('0000000000000000000050',$,'First'");
      expect(out).toContain("#51=IFCPROPERTYSINGLEVALUE('Height',$,IFCREAL(300.),$);");
      expect(out.match(/^#50=/gm)).toHaveLength(1);
      expect(result.stats.warnings.some((w) => w.includes('#50') && w.includes('more than once'))).toBe(true);
    },
  );
});
