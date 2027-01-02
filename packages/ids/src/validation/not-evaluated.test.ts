/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { QuantityType } from '@ifc-lite/data';
import { extractQuantitiesOnDemand, type IfcDataStore, IfcParser } from '@ifc-lite/parser';
import { createDataAccessor } from '../bridge/data-accessor.js';
import { parseIDS } from '../parser/xml-parser.js';
import { createTranslationService } from '../translation/index.js';
import { validateIDS } from './validator.js';

// A missing property ($ or no matching name) and a STEP reference to a
// nonexistent value must have different verdicts. #15686 covers the bounds.
const readable = `
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('p.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#30=IFCBUILDING('0000000000000000000030',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCBUILDINGSTOREY('0000000000000000000031',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#32=IFCRELAGGREGATES('0000000000000000000032',$,$,$,#1,(#30));
#33=IFCRELAGGREGATES('0000000000000000000033',$,$,$,#30,(#31));
#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000034',$,$,$,(#40,#41),#31);
#40=IFCWALL('0000000000000000000040',$,'001',$,$,$,$,$,.SOLIDWALL.);
#41=IFCDOOR('0000000000000000000041',$,'D1',$,$,$,$,$,2000.,900.,.DOOR.,.SINGLE_SWING_LEFT.,$);
#50=IFCPROPERTYSET('0000000000000000000050',$,'Pset_WallCommon',$,(#51,#52));
#51=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#52=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),$);
#53=IFCRELDEFINESBYPROPERTIES('0000000000000000000053',$,$,$,(#40),#50);
#54=IFCPROPERTYSET('0000000000000000000054',$,'My',$,(#55,#56));
#55=IFCPROPERTYSINGLEVALUE('Big',$,IFCINTEGER(9007199254740992),$);
#56=IFCPROPERTYSINGLEVALUE('Bigger',$,IFCINTEGER(9007199254740996),$);
#57=IFCRELDEFINESBYPROPERTIES('0000000000000000000057',$,$,$,(#40),#54);
#60=IFCELEMENTQUANTITY('0000000000000000000060',$,'Qto_WallBaseQuantities',$,$,(#61,#62));
#61=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#62=IFCQUANTITYLENGTH('Width',$,$,5000.,$);
#63=IFCRELDEFINESBYPROPERTIES('0000000000000000000063',$,$,$,(#40),#60);
#70=IFCRELASSOCIATESMATERIAL('0000000000000000000070',$,$,$,(#40),#71);
#71=IFCMATERIAL('Concrete',$,$);
#72=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000072',$,$,$,(#40),#73);
#73=IFCCLASSIFICATIONREFERENCE($,'EF_25','Walls',#74,$,$);
#74=IFCCLASSIFICATION($,$,$,'Uniclass',$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
const broken = readable.replace('#51,#52', '#51,#994').replace('#41),#31', '#41),#995')
  .replace("'Length',$,$,5.", "'Length',$,#996,5.").replace('#40),#73', '#40),#997')
  .replace('#40),#71', '#40),#998').replace('2000.,900.', '#999,900.');
const sv = (s: string) => `<simpleValue>${s}</simpleValue>`;
const property = (name: string, set = 'Pset_WallCommon', value = '') =>
  `<property><propertySet>${sv(set)}</propertySet><baseName>${sv(name)}</baseName>${value}</property>`;
const fire = property('FireRating', undefined, `<value>${sv('F90')}</value>`);
const height = `<attribute><name>${sv('OverallHeight')}</name><value>${sv('2')}</value></attribute>`;
const quantity = (name: string) => property(name, 'Qto_WallBaseQuantities', `<value>${sv('5')}</value>`);
function spec(app = '', req = '', entity = 'IFCWALL', prohibited = !req) {
  return `<specification name="probe" ifcVersion="IFC4">
    <applicability minOccurs="${prohibited ? 0 : 1}" maxOccurs="${prohibited ? 0 : 'unbounded'}">
      <entity><name>${sv(entity)}</name></entity>${app}
    </applicability>${req && `<requirements>${req}</requirements>`}
  </specification>`;
}
function parse(ifc: string) {
  return new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, { disableWorkerScan: true });
}
async function run(ifc: string | IfcDataStore, ...rules: string[]) {
  const store = typeof ifc === 'string' ? await parse(ifc) : ifc;
  const doc = parseIDS(`<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
    <info><title>Evaluation</title></info><specifications>${rules.join('')}</specifications></ids>`);
  return validateIDS(doc, createDataAccessor(store), {
    modelId: 'model', schemaVersion: store.schemaVersion, entityCount: store.entityCount,
  });
}

describe('unreadable inputs survive applicability, requirements and aggregation', () => {
  it('reports the affected elements and references, without contaminating readable siblings', async () => {
    const report = await run(broken,
      spec(fire), spec(fire, property('IsExternal')), spec(height, '', 'IFCDOOR'),
      spec(`<material><value>${sv('Concrete')}</value></material>`),
      spec(`<classification><value>${sv('EF_25')}</value><system>${sv('Uniclass')}</system></classification>`),
      spec('', quantity('Length')),
      spec('', `<partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE" cardinality="prohibited">
        <entity><name>${sv('IFCBUILDINGSTOREY')}</name></entity></partOf>`),
      spec('', quantity('Width')), spec('', property('IsExternal')));
    expect(report.summary).toMatchObject({ failedSpecifications: 7, notEvaluatedSpecifications: 7, passedSpecifications: 2 });
    for (const [i, ref] of [994, 994, 999, 998, 997, 996, 995].entries()) {
      expect(report.specificationResults[i]).toMatchObject({
        status: 'fail', error: expect.stringMatching(/could not be checked/i),
        notEvaluated: [{ expressId: ref === 999 ? 41 : 40, reason: expect.stringContaining('#' + ref) }],
      });
    }
  });

  it('uses a file reason only for comparisons depending on unresolved UnitsInContext', async () => {
    const report = await run(readable.replace('(#10),#20', '(#10),#999'),
      spec('', quantity('Length')), spec('', quantity('Width')), spec(height, '', 'IFCDOOR'), spec('', fire));
    expect(report.summary).toMatchObject({ notEvaluatedSpecifications: 3, passedSpecifications: 1 });
    for (const result of report.specificationResults.slice(0, 3)) {
      expect(result).toMatchObject({ status: 'fail', notEvaluated: [
        { expressId: null, reason: expect.stringMatching(/UnitsInContext.*#999/) },
      ] });
    }
  });

  it('preserves normal missing, unknown class, explicit absence, and ordinary failures', async () => {
    const report = await run(readable.replace('2000.,900.', '$,900.'), spec('', '', 'IFCWALLL'),
      spec(property('IsExternall')), spec(height, '', 'IFCDOOR'), spec('', property('Absent')), spec(fire));
    expect(report.specificationResults.map(r => r.status)).toEqual(['pass', 'pass', 'pass', 'fail', 'fail']);
    for (const result of report.specificationResults) expect(result).not.toHaveProperty('notEvaluated');
  });

  it('keeps a proven violation even on the same entity as a broken requirement', async () => {
    const report = await run(broken, spec('', fire + property('Absent', 'My')));
    expect(report.specificationResults[0]).toMatchObject({
      status: 'fail', failedCount: 1, notEvaluated: [expect.objectContaining({ expressId: 40 })],
    });
    expect(report.specificationResults[0].error).toBeUndefined();
  });

  it.each(['9007199254740993', 'oops'])('rejects unreadable %s before either kind of check', async raw => {
    const p = property('Bigger', 'My', `<value><xs:restriction base="xs:integer">
      <xs:minInclusive value="${raw}"/></xs:restriction></value>`);
    const report = await run(readable, spec(p), spec('', p.replace('<property>', '<property cardinality="prohibited">')));
    expect(report.summary).toMatchObject({ failedSpecifications: 2, notEvaluatedSpecifications: 2 });
    for (const result of report.specificationResults) expect(result).toMatchObject({
      status: 'fail', error: expect.stringContaining(raw),
      notEvaluated: [expect.objectContaining({ reason: expect.stringContaining(raw) })],
    });
  });

  it('keeps notEvaluated and requirement failureReason aligned when localized', async () => {
    const store = await parse(readable);
    const p = property('Bigger', 'My', `<value><xs:restriction base="xs:integer">
      <xs:minInclusive value="9007199254740993"/></xs:restriction></value>`);
    const doc = parseIDS(`<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <info><title>Localized</title></info><specifications>${spec('', p + property('Absent', 'My'))}</specifications></ids>`);
    const report = await validateIDS(doc, createDataAccessor(store), {
      modelId: 'model', schemaVersion: store.schemaVersion, entityCount: store.entityCount,
    }, { translator: createTranslationService('de') });
    const [result] = report.specificationResults;
    const reqReason = result.entityResults[0].requirementResults[0].failureReason;
    expect(reqReason).toBeDefined();
    expect(result.notEvaluated).toEqual([{ expressId: 40, reason: reqReason }]);
  });

  it('emits distinct notEvaluated entries per reason on the same entity', async () => {
    const report = await run(broken, spec('', fire + quantity('Length')));
    const [result] = report.specificationResults;
    const reasons = result.entityResults[0].requirementResults.map(r => r.failureReason);
    expect(result.notEvaluated).toEqual([
      { expressId: 40, reason: reasons[0] },
      { expressId: 40, reason: reasons[1] },
    ]);
  });
});

// #16153: a reference to an unavailable value cannot prove absence or presence.
describe('dangling property and quantity references', () => {
  const existence = property('FireRating');
  const typed = existence.replace('<property>', '<property dataType="IFCLABEL">');
  const withRating = (entry: string) => readable.replace(
    "IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),$)", () => entry);
  const missingValue = {
    status: 'fail', notEvaluated: [{ expressId: 40, reason: expect.stringContaining('#9999') }],
  };

  it.each([
    "IFCPROPERTYSINGLEVALUE('FireRating',$,#9999,$)",
    "IFCPROPERTYLISTVALUE('FireRating',$,(IFCLABEL('F90'),#9999),$)",
    "IFCPROPERTYLISTVALUE('FireRating',$,#9999,$)",
    "IFCPROPERTYENUMERATEDVALUE('FireRating',$,(#9999),$)",
    "IFCPROPERTYENUMERATEDVALUE('FireRating',$,(IFCLABEL('F90')),#9999)",
    "IFCPROPERTYBOUNDEDVALUE('FireRating',$,#9999,$,$,$)",
    "IFCPROPERTYBOUNDEDVALUE('FireRating',$,$,#9999,$,$)",
    "IFCPROPERTYBOUNDEDVALUE('FireRating',$,$,$,$,#9999)",
    "IFCPROPERTYREFERENCEVALUE('FireRating',$,$,#9999)",
    "IFCPROPERTYTABLEVALUE('FireRating',$,(#9999),(IFCLABEL('F90')),$,$,$,$)",
    "IFCPROPERTYTABLEVALUE('FireRating',$,(IFCINTEGER(1)),(#9999),$,$,$,$)",
    "IFCCOMPLEXPROPERTY('FireRating',$,'Group',(#9999))",
    "IFCCOMPLEXPROPERTY('FireRating',$,'Group',(#81));\n#81=IFCPROPERTYSINGLEVALUE('Layer',$,#9999,$)",
  ])('retains value evidence for %s', async entry => {
    const report = await run(withRating(entry), spec(fire), spec('', fire), spec('', existence),
      spec('', typed), spec('', property('IsExternal')));
    expect(report.summary).toMatchObject({ notEvaluatedSpecifications: 4, passedSpecifications: 1 });
    for (const result of report.specificationResults.slice(0, 4)) expect(result).toMatchObject(missingValue);
    expect(report.specificationResults[4].notEvaluated).toBeUndefined();
  });

  it.each([
    "IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),#9999)",
    "IFCPROPERTYLISTVALUE('FireRating',$,(IFCLABEL('F90')),#9999)",
    "IFCPROPERTYENUMERATEDVALUE('FireRating',$,(IFCLABEL('F90')),#81);\n#81=IFCPROPERTYENUMERATION('Rating',(IFCLABEL('F90')),#9999)",
    "IFCPROPERTYBOUNDEDVALUE('FireRating',$,IFCINTEGER(5),$,#9999,$)",
    "IFCPROPERTYTABLEVALUE('FireRating',$,(IFCINTEGER(1)),(IFCINTEGER(5)),$,#9999,$,$)",
    "IFCPROPERTYTABLEVALUE('FireRating',$,(IFCINTEGER(1)),(IFCINTEGER(5)),$,$,#9999,$)",
  ])('only comparisons need the unit of %s', async entry => {
    const report = await run(withRating(entry), spec('', fire), spec('', existence), spec('', typed));
    expect(report.specificationResults[0]).toMatchObject(missingValue);
    for (const result of report.specificationResults.slice(1)) expect(result.notEvaluated).toBeUndefined();
  });

  it.each([
    ...['LENGTH', 'AREA', 'VOLUME', 'COUNT', 'WEIGHT', 'TIME'].map(kind =>
      `IFCQUANTITY${kind}('Length',$,$,#9999,$)`),
    "IFCPHYSICALCOMPLEXQUANTITY('Length',$,(#9999),'Layer',$,$)",
    "IFCPHYSICALCOMPLEXQUANTITY('Length',$,(#81),'Layer',$,$);\n#81=IFCQUANTITYLENGTH('Child',$,$,#9999,$)",
  ])('distinguishes missing quantity values from units in %s', async entry => {
    const ifc = readable.replace("IFCQUANTITYLENGTH('Length',$,$,5.,$)", () => entry);
    const report = await run(ifc, spec(quantity('Length')), spec('', property('Length', 'Qto_WallBaseQuantities')));
    for (const result of report.specificationResults) expect(result).toMatchObject(missingValue);
  });

  it('follows the wall type to both inherited property and quantity sets', async () => {
    const ifc = withRating("IFCPROPERTYSINGLEVALUE('FireRating',$,#9999,$)")
      .replace("'Length',$,$,5.", "'Length',$,$,#9999")
      .replace(/^#53=.*$/m, "#81=IFCWALLTYPE('0000000000000000000081',$,'T',$,$,(#50,#60),$,$,$,.STANDARD.);")
      .replace(/^#63=.*$/m, "#82=IFCRELDEFINESBYTYPE('0000000000000000000082',$,$,$,(#40),#81);");
    const report = await run(ifc, spec(fire), spec('', existence), spec('', quantity('Length')));
    for (const result of report.specificationResults) expect(result).toMatchObject(missingValue);
  });

  it('terminates a cyclic complex member walk and still checks its siblings', async () => {
    const ifc = withRating("IFCCOMPLEXPROPERTY('FireRating',$,'Group',(#52,#9999))");
    expect((await run(ifc, spec('', existence))).specificationResults[0]).toMatchObject(missingValue);
  });

  it('distinguishes a number or label resembling a reference from a missing reference', async () => {
    const ifc = withRating("IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('#9999'),$)")
      .replace("'Length',$,$,5.", "'Length',$,$,9999.");
    const report = await run(ifc, spec('', existence), spec('', quantity('Length')));
    for (const result of report.specificationResults) expect(result.notEvaluated).toBeUndefined();
  });
});

// #16153: an unreadable type member matters only where it is inherited.
// Each ordinary set on the occurrence inherits independently (#1913).
describe('occurrence overrides of unreadable type members', () => {
  const code = property('Code', 'Acme_TypeProps', `<value>${sv('OWN')}</value>`);
  const wall = readable.replace("'Length',$,$,5.", "'Length',$,$,5000.")
    .replace('ENDSEC;\nEND-ISO-10303-21;', () => `#80=IFCWALLTYPE('0000000000000000000080',$,'T',$,$,(#82,#84),$,$,$,.STANDARD.);
#81=IFCRELDEFINESBYTYPE('0000000000000000000081',$,$,$,(#40),#80);
#82=IFCPROPERTYSET('0000000000000000000082',$,'Acme_TypeProps',$,(#83));
#83=IFCPROPERTYSINGLEVALUE('Code',$,#9999,$);
#84=IFCELEMENTQUANTITY('0000000000000000000084',$,'Qto_WallBaseQuantities',$,$,(#85));
#85=IFCQUANTITYLENGTH('Length',$,#9998,1.,$);
#86=IFCPROPERTYSET('0000000000000000000086',$,'Acme_TypeProps',$,(#87));
#87=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('OWN'),$);
#88=IFCRELDEFINESBYPROPERTIES('0000000000000000000088',$,$,$,(#40),#86);
ENDSEC;
END-ISO-10303-21;`);

  it('uses the wall Code for both requirements and applicability', async () => {
    const report = await run(wall, spec('', code), spec(code, property('IsExternal')));
    expect(report.summary.passedSpecifications).toBe(2);
    for (const result of report.specificationResults) {
      expect(result).toMatchObject({ status: 'pass', applicableCount: 1 });
      expect(result.notEvaluated).toBeUndefined();
    }
  });

  it('uses the wall Length in project units despite a dangling type unit', async () => {
    const report = await run(wall, spec('', quantity('Length')));
    expect(report.specificationResults[0].status).toBe('pass');
    expect(report.specificationResults[0].notEvaluated).toBeUndefined();
  });

  it.each([
    "IFCMATERIAL('Code',$,$)",
    "IFCMATERIAL('Code',$,'Category')",
    "IFCCOMPLEXPROPERTY('Code',$,$,())",
    "IFCCOMPLEXPROPERTY('Code',$,'Group',())",
  ])('keeps the inherited gap when %s supplies no property', async member => {
    const ifc = wall.replace(/^#87=.*$/m, () => `#87=${member};`);
    const report = await run(ifc, spec('', code), spec(code));
    expect(report.summary.notEvaluatedSpecifications).toBe(2);
    for (const result of report.specificationResults) {
      expect(result.notEvaluated).toEqual([{ expressId: 40, reason: expect.stringContaining('#9999') }]);
    }
  });

  it.each([
    "IFCPHYSICALCOMPLEXQUANTITY('Length',$,(),'Layer',$,$)",
    "IFCMATERIAL('Length',$,$)",
    "IFCMATERIAL('Length',$,'Category')",
    "IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(5.),$)",
  ])('keeps the inherited unit gap when %s supplies no Length measure', async member => {
    const ifc = wall.replace(/^#61=.*$/m, () => `#61=${member};`);
    const length = quantity('Length');
    // A fallback Count of zero would satisfy = 0 and pass a prohibition on 5.
    const zero = property('Length', 'Qto_WallBaseQuantities', `<value>${sv('0')}</value>`);
    const prohibited = length.replace('<property>', '<property cardinality="prohibited">');
    const report = await run(ifc, spec('', length), spec(length), spec('', zero), spec('', prohibited));
    expect(report.summary.notEvaluatedSpecifications).toBe(4);
    for (const result of report.specificationResults) {
      expect(result).toMatchObject({
        status: 'fail', notEvaluated: [{ expressId: 40, reason: expect.stringContaining('#9998') }],
      });
    }
  });

  it('accepts a nested simple quantity only when the occurrence also delivers it', async () => {
    const ifc = wall.replace(/^#61=.*$/m, () => `#61=IFCPHYSICALCOMPLEXQUANTITY('Group',$,(#89),'Layer',$,$);
#89=IFCQUANTITYLENGTH('Length',$,$,2.,$);`);
    const rule = spec('', property('Length', 'Qto_WallBaseQuantities', `<value>${sv('0.002')}</value>`));
    // The on-demand reader skips complex groups in its flat output (#3254).
    const flat = await run(ifc, rule);
    expect(flat.specificationResults[0].notEvaluated).toEqual([
      { expressId: 40, reason: expect.stringContaining('#9998') },
    ]);

    // Model a table delivering the child, retaining the real set's source ID.
    const store = await parse(ifc);
    const [set] = extractQuantitiesOnDemand(store, 40);
    set.quantities.push({ name: 'Length', type: QuantityType.Length, value: 2 });
    store.quantities.getForEntity = id => id === 40 ? [set] : [];
    const projected = await run(store, rule);
    expect(projected.specificationResults[0].status).toBe('pass');
    expect(projected.specificationResults[0].notEvaluated).toBeUndefined();
  });

  it('retains the inherited gap if repeated edges exhaust the quantity set budget', async () => {
    const ifc = wall.replace('(#61,#62)', () => `(#61,${Array(4096).fill('#62').join(',')})`);
    const report = await run(ifc, spec('', quantity('Length')));
    expect(report.specificationResults[0].notEvaluated).toEqual([
      { expressId: 40, reason: expect.stringContaining('#9998') },
    ]);
  });

  const duplicate = wall.replace('#88=', () => `#89=IFCPROPERTYSET('0000000000000000000089',$,'Acme_TypeProps',$,(#90));
#90=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('OWN'),$);
#91=IFCRELDEFINESBYPROPERTIES('0000000000000000000091',$,$,$,(#40),#89);
#88=`);

  it('suppresses a type gap when both same-named sets override Code', async () => {
    const report = await run(duplicate.replace("'Other'", "'Code'"), spec('', code));
    expect(report.specificationResults[0].status).toBe('pass');
    expect(report.specificationResults[0].notEvaluated).toBeUndefined();
  });

  it('keeps an unknown type member for a property the wall does not supply', async () => {
    const ifc = wall.replace('(#83)', '(#9996)');
    const report = await run(ifc, spec('', property('Other', 'Acme_TypeProps')));
    expect(report.specificationResults[0].notEvaluated).toEqual([
      { expressId: 40, reason: expect.stringContaining('#9996') },
    ]);
  });

  const ownCode = "'Code',$,IFCLABEL('OWN')";
  it.each([
    ['another member', wall.replace(ownCode, "'Other',$,IFCLABEL('OWN')"), '#9999'],
    ['different case', wall.replace(ownCode, "'code',$,IFCLABEL('OWN')"), '#9999'],
    ['another set', wall.replace("'Acme_TypeProps',$,(#87)", "'Other',$,(#87)"), '#9999'],
    ['a second set without Code', duplicate, '#9999'],
    ['a broken override', wall.replace("IFCLABEL('OWN')", '#9997'), '#9997'],
  ])('keeps the relevant gap for %s', async (_scenario, ifc, target) => {
    const report = await run(ifc, spec('', code), spec(code));
    expect(report.summary.notEvaluatedSpecifications).toBe(2);
    for (const result of report.specificationResults) {
      expect(result).toMatchObject({
        status: 'fail', notEvaluated: [{ expressId: 40, reason: expect.stringContaining(target) }],
      });
    }
  });
});
