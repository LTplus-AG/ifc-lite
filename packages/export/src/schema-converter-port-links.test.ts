/* SPDX-License-Identifier: MPL-2.0 */
/** An IFC4 port nested under its element is connected to it on an IFC2X3 downgrade, where ContainedIn is [1:1]. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { exportToStep, StepExporter } from './step-exporter.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const connections = (step: string): string[] => step.split('\n').filter((l) => /^#\d+=IFCRELCONNECTSPORTTOELEMENT\(/.test(l));
const nestings = (step: string): string[] => step.split('\n').filter((l) => /^#\d+=IFCRELNESTS\(/.test(l));

const IFC4 = readFileSync(new URL('../../../rust/export/tests/fixtures/schema_port_links.ifcdata', import.meta.url), 'utf8').trimEnd();

describe('IfcRelNests of ports on an IFC4 -> IFC2X3 downgrade', () => {
  it('converts element-nested ports, omits the emptied nesting, and leaves a type-object nesting unchanged', async () => {
    const out = exportToStep(await parse(model('IFC4', IFC4)), { schema: 'IFC2X3' });
    const rels = connections(out);
    expect(rels).toHaveLength(2);
    expect(rels[0]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,'NestedPorts','Supply and return',#3,#2\);$/);
    expect(rels[1]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,'NestedPorts','Supply and return',#4,#2\);$/);
    // #5 nested only ports under element #2, so removing them empties and omits #5 (avoiding IFC2X3 IfcRelNests.WR1).
    // #8 nests port #6 under type object #7 (no eligible IfcElement host): no connection is created and #8 stays verbatim.
    expect(rels.join('\n')).not.toContain('#6,');
    expect(nestings(out)).toEqual([
      "#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));",
    ]);
  });

  // PR #12587: the relationship's filtered RelatedObjects list is authoritative.
  it('connects only the port whose indexed byte range survives source filtering', async () => {
    const store = await parse(model('IFC4', IFC4));
    const byId = new Map(store.entityIndex.byId);
    const port = byId.get(3)!;
    byId.set(3, { ...port, byteLength: store.source.byteLength + 1 });
    const out = exportToStep({ ...store, entityIndex: { ...store.entityIndex, byId } }, { schema: 'IFC2X3' });
    expect(out).not.toMatch(/^#3=/m);
    expect(connections(out)).toEqual([
      expect.stringMatching(/,'NestedPorts','Supply and return',#4,#2\);$/),
    ]);
    expect(out).not.toMatch(/^#5=/m);
  });

  // PR #12587: no new connection can carry metadata if both ports already have one.
  it('reports the metadata loss when an emptied nesting has no replacement connection', async () => {
    const preconnected = `${IFC4}
#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);
#10=IFCRELCONNECTSPORTTOELEMENT('7ZvctVUKr0kugbFTf53O9L',$,$,$,#4,#2);`;
    const result = new StepExporter(await parse(model('IFC4', preconnected))).export({ schema: 'IFC2X3' });
    const out = new TextDecoder().decode(result.content);
    expect(connections(out)).toHaveLength(2);
    expect(out).not.toMatch(/^#5=/m);
    expect(result.stats.warnings).toContain('1 structural conversion record(s): IfcRelNests OwnerHistory, Name or Description is omitted because no replacement IfcRelConnectsPortToElement is written (#9668).');
  });

  it('prunes converted ports from a mixed IfcRelNests while preserving remaining IFC2X3-valid members and STEP trivia', async () => {
    const mixed = [
      "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);",
      "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'FittingA',$,$,$,$,$,.JUNCTION.);",
      "#3=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'In',$,$,$,.SINK.,$,$);",
      "#4=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'Out',$,$,$,.SOURCE.,$,$);",
      "#10=IFCDUCTFITTING('8YvctVUKr0kugbFTf53O9L',$,'FittingB',$,$,$,$,$,.JUNCTION.);",
      "#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L'/*g*/,$,'Mixed',$,/*host*/#2,/*pre*/(/*p1*/#3,/*keep*/#10,/*p2*/#4)/*post*/);",
    ].join('\n');
    const out = exportToStep(await parse(model('IFC4', mixed)), { schema: 'IFC2X3' });
    const rels = connections(out);
    expect(rels).toHaveLength(2);
    expect(rels[0]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,'Mixed',\$,#3,#2\);$/);
    expect(rels[1]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,'Mixed',\$,#4,#2\);$/);
    // Derived GlobalIds ignore STEP trivia around the nesting GlobalId slot.
    const plain = exportToStep(await parse(model('IFC4', IFC4)), { schema: 'IFC2X3' });
    const ids = (lines: string[]) => lines.map((line) => line.split("'")[1]);
    expect(ids(rels)).toEqual(ids(connections(plain)));
    // #5 stays with only the non-port sibling #10 preserved (comments intact).
    expect(nestings(out)).toEqual([
      "#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L'/*g*/,$,'Mixed',$,/*host*/#2,/*pre*/(/*keep*/#10)/*post*/);",
    ]);
  });

  it('adds nothing for a port the source already connects, still prunes it from the element nesting, and leaves other targets alone', async () => {
    const connected = IFC4.replace('#8=', "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=");
    const store = await parse(model('IFC4', connected));
    const downOut = exportToStep(store, { schema: 'IFC2X3' });
    const down = connections(downOut);
    expect(down).toHaveLength(2);
    // The source connection survives untouched, port #3 has exactly that one, and only port #4 gains a connection.
    expect(down).toContain("#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);");
    expect(down.filter((l) => /,#3,#\d+\);$/.test(l))).toHaveLength(1);
    expect(down.filter((l) => /,#4,#2\);$/.test(l))).toHaveLength(1);
    // Both #3 (already connected) and #4 (newly connected) are removed from #5, so #5 is omitted and only #8 stays.
    expect(nestings(downOut)).toEqual([
      "#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));",
    ]);
    const upOut = exportToStep(store, { schema: 'IFC4X3' });
    expect(connections(upOut)).toHaveLength(1);
    expect(nestings(upOut)).toHaveLength(2);
  });

  // #12559: IFC2X3 RelatedElement is an IfcElement, which an IfcProxy is not.
  it('adds nothing and keeps the nesting for a host the IFC2X3 output writes as an IFCPROXY', async () => {
    const feature = IFC4.replace(
      "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);",
      "#2=IFCSURFACEFEATURE('1YvctVUKr0kugbFTf53O9L',$,'Feature',$,$,$,$,$,$);",
    );
    const out = exportToStep(await parse(model('IFC4', feature)), { schema: 'IFC2X3' });
    expect(out).toMatch(/#2=IFCPROXY\(/);
    expect(connections(out)).toHaveLength(0);
    expect(nestings(out)).toEqual([
      "#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L',$,'NestedPorts','Supply and return',#2,(#3,#4));",
      "#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));",
    ]);
  });

  it('does not reserve a port for a source connection that names a withheld id and becomes an IFCPROXY', async () => {
    const withProxiedConn = [
      '#20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);',
      IFC4,
      "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',#20,$,$,#3,#2);",
    ].join('\n');
    const out = exportToStep(await parse(model('IFC4', withProxiedConn)), { schema: 'IFC2X3' });
    expect(out).toMatch(/^#9=IFCPROXY\(/m);
    const rels = connections(out);
    expect(rels).toHaveLength(2);
    expect(rels.filter((l) => /,#3,#2\);$/.test(l))).toHaveLength(1);
    expect(rels.filter((l) => /,#4,#2\);$/.test(l))).toHaveLength(1);
    expect(nestings(out)).toEqual([
      "#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));",
    ]);
  });

  it('does not reserve ports for a refused nesting naming a withheld id, so a later eligible nesting still connects them', async () => {
    const withRefusedNest = [
      '#20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);',
      IFC4.replace('(#3,#4));', '(#3,#4,#20));'),
      "#9=IFCRELNESTS('7ZvctVUKr0kugbFTf53O9L',$,'Eligible',$,#2,(#3));",
    ].join('\n');
    const out = exportToStep(await parse(model('IFC4', withRefusedNest)), { schema: 'IFC2X3' });
    expect(out).toMatch(/^#5=IFCPROXY\(/m);
    const rels = connections(out);
    expect(rels).toHaveLength(1);
    expect(rels[0]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,'Eligible',\$,#3,#2\);$/);
    // #9 was emptied and omitted; #8 (type-object nesting) remains unchanged.
    expect(nestings(out)).toEqual([
      "#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));",
    ]);
  });
});
