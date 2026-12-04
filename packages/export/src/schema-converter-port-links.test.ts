/* SPDX-License-Identifier: MPL-2.0 */
/** An IFC4 port nested under its element is connected to it on an IFC2X3 downgrade, where ContainedIn is [1:1]. */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { exportToStep } from './step-exporter.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const connections = (step: string): string[] => step.split('\n').filter((l) => /^#\d+=IFCRELCONNECTSPORTTOELEMENT\(/.test(l));

const IFC4 = `#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);
#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);
#3=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'In',$,$,$,.SINK.,$,$);
#4=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'Out',$,$,$,.SOURCE.,$,$);
#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L',$,'NestedPorts',$,#2,(#3,#4));
#6=IFCDISTRIBUTIONPORT('4YvctVUKr0kugbFTf53O9L',$,'Other',$,$,$,.SINK.,$,$);
#7=IFCDUCTFITTINGTYPE('5YvctVUKr0kugbFTf53O9L',$,'T',$,$,$,$,$,$,.JUNCTION.);
#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));`;

describe('IfcRelNests of ports on an IFC4 -> IFC2X3 downgrade', () => {
  it('adds an IfcRelConnectsPortToElement per port nested under an element', async () => {
    const out = exportToStep(await parse(model('IFC4', IFC4)), { schema: 'IFC2X3' });
    const rels = connections(out);
    expect(rels).toHaveLength(2);
    expect(rels[0]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,\$,\$,#3,#2\);$/);
    expect(rels[1]).toMatch(/^#\d+=IFCRELCONNECTSPORTTOELEMENT\('[^']{22}',\$,\$,\$,#4,#2\);$/);
    // A port nested under a type object has no IfcElement to connect to.
    expect(rels.join('\n')).not.toContain('#6,');
    // The nesting itself stays: IFC2X3 has the entity.
    expect(out).toContain('IFCRELNESTS(');
  });

  it('adds nothing for a port the source already connects, or for another target schema', async () => {
    const connected = IFC4.replace('#8=', "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=");
    const store = await parse(model('IFC4', connected));
    const down = connections(exportToStep(store, { schema: 'IFC2X3' }));
    expect(down).toHaveLength(2);
    // The source connection survives untouched, port #3 has exactly that one, and only port #4 gains a connection.
    expect(down).toContain("#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);");
    expect(down.filter((l) => /,#3,#\d+\);$/.test(l))).toHaveLength(1);
    expect(down.filter((l) => /,#4,#2\);$/.test(l))).toHaveLength(1);
    expect(connections(exportToStep(store, { schema: 'IFC4X3' }))).toHaveLength(1);
  });

  // #12559: IFC2X3 RelatedElement is an IfcElement, which an IfcProxy is not.
  it('adds nothing for a host the IFC2X3 output writes as an IFCPROXY', async () => {
    const feature = IFC4.replace(
      "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);",
      "#2=IFCSURFACEFEATURE('1YvctVUKr0kugbFTf53O9L',$,'Feature',$,$,$,$,$,$);",
    );
    const out = exportToStep(await parse(model('IFC4', feature)), { schema: 'IFC2X3' });
    expect(out).toMatch(/#2=IFCPROXY\(/);
    expect(connections(out)).toHaveLength(0);
  });
});
