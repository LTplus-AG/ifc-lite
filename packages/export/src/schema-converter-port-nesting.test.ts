/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';

const model = (data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition []'),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const records = (step: string, type: string): string[] => step.split('\n').filter((l) => new RegExp(`^#\\d+=${type}\\(`).test(l));
const convert = async (text: string, schema: 'IFC4' | 'IFC4X3') =>
  new TextDecoder().decode(new StepExporter(await parse(text)).export({ schema }).content);

/** Shared with the Rust twin (`rust/export/tests/fixtures/schema_port_nesting_vectors.json`). */
import vectors from '../../../rust/export/tests/fixtures/schema_port_nesting_vectors.json';

describe('IfcRelConnectsPortToElement on an IFC2X3 upgrade (#12560)', () => {
  for (const schema of ['IFC4', 'IFC4X3'] as const) {
    it(`nests the ports of a non-distribution element, once per element, in ${schema}`, async () => {
      const step = await convert(model(vectors.source), schema);
      const nests = records(step, 'IFCRELNESTS');
      expect(nests).toEqual(vectors.expectedNests);
      // The distribution element's connection stays; the proxy's two are gone.
      expect(records(step, 'IFCRELCONNECTSPORTTOELEMENT')).toEqual(vectors.expectedConnections);
    });
  }

  it('leaves a source with only distribution elements untouched', async () => {
    const only = vectors.source.split('\n').filter((l) => !/^#(1[0-9])=/.test(l) || l.startsWith('#14=') || l.startsWith('#16=')).join('\n');
    const step = await convert(model(only), 'IFC4');
    expect(records(step, 'IFCRELNESTS')).toHaveLength(0);
    expect(records(step, 'IFCRELCONNECTSPORTTOELEMENT')).toHaveLength(1);
  });
});
