/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { PORT_NESTING_METADATA_LOST } from './schema-converter-port-nesting.js';

const model = (data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition []'),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const records = (step: string, type: string): string[] => step.split('\n').filter((l) => new RegExp(`^#\\d+=${type}\\(`).test(l));
const convertWithWarnings = async (text: string, schema: 'IFC4' | 'IFC4X3') => {
  const result = new StepExporter(await parse(text)).export({ schema });
  return { step: new TextDecoder().decode(result.content), warnings: result.stats.warnings };
};
const convert = async (text: string, schema: 'IFC4' | 'IFC4X3') => (await convertWithWarnings(text, schema)).step;

/** Shared with the Rust twin (`rust/export/tests/fixtures/schema_port_nesting_vectors.json`). */
const vectors = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/schema_port_nesting_vectors.json', import.meta.url), 'utf8')) as {
  source: string;
  expectedNests: string[];
  expectedConnections: string[];
};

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
    const dropped = ['#10=', '#11=', '#12=', '#15=', '#17=', '#18=', '#21='];
    const only = vectors.source.split('\n').filter((l) => !dropped.some((p) => l.startsWith(p))).join('\n');
    const step = await convert(model(only), 'IFC4');
    expect(records(step, 'IFCRELNESTS')).toHaveLength(0);
    expect(records(step, 'IFCRELCONNECTSPORTTOELEMENT')).toHaveLength(2);
  });

  it('builds the upgraded nesting only from readable connections and endpoints (PR #12587)', async () => {
    const store = await parse(model(vectors.source));
    const byId = new Map(store.entityIndex.byId);
    const port = byId.get(12)!;
    byId.set(12, { ...port, byteLength: store.source.byteLength + 1 });
    const result = new StepExporter({ ...store, entityIndex: { ...store.entityIndex, byId } }).export({ schema: 'IFC4' });
    const step = new TextDecoder().decode(result.content);
    expect(step).not.toMatch(/^#12=/m);
    expect(records(step, 'IFCRELNESTS')).toEqual([expect.stringMatching(/,#10,\(#11\)\);$/)]);
  });

  it('keeps one connection per port: later ones are dropped, whatever their element', async () => {
    const step = await convert(model(vectors.source), 'IFC4');
    // #18 repeats #15's port on the same proxy; #21 attaches #20's port to a proxy after a distribution element claimed it.
    expect(step).not.toMatch(/^#(18|21)=/m);
    expect(records(step, 'IFCRELNESTS')).toHaveLength(1);
  });

  // The twin of `port_nesting_lists_ports_in_connection_id_order_and_reports_lost_metadata_12560` in `schema_port_nesting_parity.rs`.
  it('lists the ports in connection-id order, not file order, and reports the metadata a later connection loses', async () => {
    const data = [
      "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);",
      "#11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);",
      "#12=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);",
      "#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'Second',$,#11,#10);",
      "#30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'First',$,#12,#10);",
    ].join('\n');
    const { step, warnings } = await convertWithWarnings(model(data), 'IFC4');
    expect(records(step, 'IFCRELNESTS')).toEqual([expect.stringMatching(/^#30=IFCRELNESTS\('[^']+',\$,'First',\$,#10,\(#12,#11\)\);$/)]);
    expect(warnings).toEqual([`1 structural conversion record(s): ${PORT_NESTING_METADATA_LOST} (#9668).`]);
    // The same metadata on both: nothing is lost, nothing is reported.
    const same = await convertWithWarnings(model(data.replace("'Second'", "'First'")), 'IFC4');
    expect(same.warnings.filter((w) => w.includes(PORT_NESTING_METADATA_LOST))).toEqual([]);
  });

  // The twin of `port_nesting_reports_a_repeated_port_claim_and_ignores_step_trivia_12560` in `schema_port_nesting_parity.rs`.
  it('reports the metadata a repeated claim of the same port drops, and compares slots without STEP trivia', async () => {
    const head = [
      "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);",
      "#11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);",
      "#12=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);",
      "#30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'First',$,#11,#10);",
    ];
    const lost = async (...more: string[]) => {
      const { step, warnings } = await convertWithWarnings(model([...head, ...more].join('\n')), 'IFC4');
      expect(records(step, 'IFCRELNESTS')).toHaveLength(1);
      return warnings.filter((w) => w.includes(PORT_NESTING_METADATA_LOST));
    };
    // The same port on the same proxy again, with a Name of its own: the nesting keeps 'First', so it is a loss.
    expect(await lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'Other',$,#11,#10);"))
      .toEqual([`1 structural conversion record(s): ${PORT_NESTING_METADATA_LOST} (#9668).`]);
    // The same metadata, a comment or whitespace apart, loses nothing: on a repeated claim and on an absorbed port alike.
    expect(await lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',/*c*/$,'First' /* d */,$ ,#11,#10);")).toEqual([]);
    expect(await lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$/*c*/,/* d */'First',$,#12,#10);")).toEqual([]);
    // A comment-looking text inside a string literal is a value, not trivia.
    expect(await lost("#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'First/**/',$,#12,#10);")).toHaveLength(1);
  });

  // The twin of `port_nesting_reports_a_dropped_claim_on_another_proxy_12560` in `schema_port_nesting_parity.rs`.
  it('reports the metadata a dropped claim of a port held by ANOTHER element carries', async () => {
    const data = [
      "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'ProxyA',$,$,$,$,$,$);",
      "#20=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9M',$,'ProxyB',$,$,$,$,$,$);",
      "#11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);",
      "#21=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$);",
      // #30 claims port #11 for ProxyA; #31 sets up ProxyB's nesting; #32 connects #11 to ProxyB with a Name of its own.
      "#30=IFCRELCONNECTSPORTTOELEMENT('4YvctVUKr0kugbFTf53O9L',$,'Claimant',$,#11,#10);",
      "#31=IFCRELCONNECTSPORTTOELEMENT('5YvctVUKr0kugbFTf53O9L',$,'First',$,#21,#20);",
      "#32=IFCRELCONNECTSPORTTOELEMENT('6YvctVUKr0kugbFTf53O9L',$,'Other',$,#11,#20);",
    ].join('\n');
    const { step, warnings } = await convertWithWarnings(model(data), 'IFC4');
    expect(records(step, 'IFCRELNESTS')).toHaveLength(2);
    expect(records(step, 'IFCRELCONNECTSPORTTOELEMENT')).toEqual([]);
    expect(warnings.filter((w) => w.includes(PORT_NESTING_METADATA_LOST))).toEqual([`1 structural conversion record(s): ${PORT_NESTING_METADATA_LOST} (#9668).`]);
    // The same Name loses nothing.
    const same = await convertWithWarnings(model(data.replace("'Other'", "'First'")), 'IFC4');
    expect(same.warnings.filter((w) => w.includes(PORT_NESTING_METADATA_LOST))).toEqual([]);
  });

  // The twin of `port_nesting_ignores_step_trivia_in_lead_global_id_12560` in `schema_port_nesting_parity.rs`.
  it('derives the same nesting GlobalId regardless of STEP trivia around the lead connection GlobalId', async () => {
    const nestFor = async (guidSlot: string) => {
      const data = [
        "#10=IFCBUILDINGELEMENTPROXY('1YvctVUKr0kugbFTf53O9L',$,'Proxy',$,$,$,$,$,$);",
        "#11=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'A',$,$,$,$);",
        `#30=IFCRELCONNECTSPORTTOELEMENT(${guidSlot},$,'First',$,#11,#10);`,
      ].join('\n');
      return records(await convert(model(data), 'IFC4'), 'IFCRELNESTS');
    };
    const plain = await nestFor("'4YvctVUKr0kugbFTf53O9L'");
    expect(plain).toHaveLength(1);
    expect(await nestFor("'4YvctVUKr0kugbFTf53O9L'/*c*/")).toEqual(plain);
    expect(await nestFor("/*c*/'4YvctVUKr0kugbFTf53O9L'")).toEqual(plain);
    expect(await nestFor("/*a*/ '4YvctVUKr0kugbFTf53O9L' /*b*/")).toEqual(plain);
  });
});
