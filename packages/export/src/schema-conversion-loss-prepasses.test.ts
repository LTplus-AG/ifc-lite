/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12709: a merge into IFC2X3 runs neither the structural carriers (#9668) nor the document link
 * move (#10846), so its preview (`sourcePrePasses: false`) names what they would have kept as lost.
 */
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MergedExporter } from './merged-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

const OWNER = `#1=IFCPERSON($,'P',$,$,$,$,$,$);
#2=IFCORGANIZATION($,'O',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','A','A');
#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,1);
#6=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#5,'P',$,$,$,$,$,$);`;
const LOAD_CASE = `${OWNER}
#20=IFCSTRUCTURALLOADCASE('1gUSy$VNbHyPCNtxi3Mz27',#5,'Case',$,$,.LOAD_CASE.,.VARIABLE_Q.,.LIVE_LOAD_Q.,1.5,'S',(0.,0.,-1.));`;
const DOCUMENT = `${OWNER}
#20=IFCDOCUMENTINFORMATION('D1','Doc',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#21=IFCDOCUMENTREFERENCE('a.pdf','A1',$,$,#20);`;
const OTHER = OWNER.replace("'0YvctVUKr0kugbFTf53O9L',#5,'P'", "'1YvctVUKr0kugbFTf53O9L',#5,'Q'");

/** `Type.Attribute` keys the preview names lost. */
const lost = (store: IfcDataStore, sourcePrePasses?: boolean) =>
  analyzeConversionLoss(store, 'IFC4', 'IFC2X3', { sourcePrePasses }).entries
    .flatMap((e) => e.droppedAttributes.map((a) => `${e.sourceType}.${a}`));
const mergedExport = async (data: string, from = 'IFC4', schema: 'IFC2X3' | 'IFC4' = 'IFC2X3') => new MergedExporter([
  { id: 'a', name: 'A', dataStore: await parse(model('IFC4', OTHER)) },
  { id: 'b', name: 'B', dataStore: await parse(model(from, data)) },
]).exportAsync({ schema });
const merged = async (data: string) => new TextDecoder().decode((await mergedExport(data)).content);

describe('a merge preview credits no source pre-pass (#12709)', () => {
  it('names a load case\'s SelfWeightCoefficients lost, as the merge drops it', async () => {
    const store = await parse(model('IFC4', LOAD_CASE));
    expect(lost(store, false)).toContain('IFCSTRUCTURALLOADCASE.SelfWeightCoefficients');
    const step = await merged(LOAD_CASE);
    expect(step).toMatch(/=IFCSTRUCTURALLOADGROUP\('1gUSy\$VNbHyPCNtxi3Mz27'/);
    expect(step).not.toContain('IFC4 IfcStructuralLoadCase'); // no carrier set holds the coefficients
    // Control: a whole export carries them, so its preview does not name them.
    expect(lost(store)).not.toContain('IFCSTRUCTURALLOADCASE.SelfWeightCoefficients');
  });

  it('names a document reference\'s ReferencedDocument lost, as the merge moves no link', async () => {
    const store = await parse(model('IFC4', DOCUMENT));
    expect(lost(store, false)).toContain('IFCDOCUMENTREFERENCE.ReferencedDocument');
    const step = await merged(DOCUMENT);
    expect(step).toMatch(/=IFCDOCUMENTINFORMATION\('D1','Doc',\$,\$,/); // DocumentReferences left unset
    expect(lost(store)).not.toContain('IFCDOCUMENTREFERENCE.ReferencedDocument');
  });

  it('still names a varying action\'s CausedBy as the merge reports it, which defers that action', async () => {
    // #30 is caused by #40, and a Causes relationship already names #41 for it: IFC4 holds two causes.
    const varying = `${OWNER}
#7=IFCCARTESIANPOINT((0.,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#9=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#8,$);
#10=IFCVERTEXPOINT(#7);
#11=IFCTOPOLOGYREPRESENTATION(#9,'Reference','Vertex',(#10));
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#11));
#13=IFCSHAPEASPECT((#11,#11),$,$,.U.,#12);
#20=IFCSTRUCTURALLOADLINEARFORCE('start',0.,0.,-5.,0.,0.,0.);
#21=IFCSTRUCTURALLOADLINEARFORCE('end',0.,0.,-9.,0.,0.,0.);
#40=IFCSTRUCTURALPOINTREACTION('2wmGMbnLPTYekiqaYJVorK',#5,$,$,$,$,$,#20,.GLOBAL_COORDS.);
#41=IFCSTRUCTURALPOINTREACTION('3wmGMbnLPTYekiqaYJVorK',#5,$,$,$,$,$,#20,.GLOBAL_COORDS.);
#30=IFCSTRUCTURALLINEARACTIONVARYING('3AqvQc$eTFwQAT_AXxIZSF',#5,'Line',$,$,$,#12,#20,.GLOBAL_COORDS.,.F.,#40,.PROJECTED_LENGTH.,#13,(#21));
#50=IFCRELASSIGNSTOPRODUCT('1aaaaaaaaaaaaaaaaaaaaa',#5,'Causes',$,(#41),$,#30);`;
    const store = await parse(model('IFC2X3', varying));
    const caused = analyzeConversionLoss(store, 'IFC2X3', 'IFC4', { sourcePrePasses: false }).entries
      .filter((e) => e.droppedAttributes.includes('CausedBy')).flatMap((e) => [...e.expressIds]);
    expect(caused).toEqual([30]);
    const result = await mergedExport(varying, 'IFC2X3', 'IFC4');
    expect(result.stats.warnings.join('\n')).toContain("IFC2X3 CausedBy is one of several reactions the action's 'Causes' relationships name in IFC4");
  });
});
