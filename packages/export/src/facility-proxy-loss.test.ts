/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import {
  extractAllEntityAttributes,
  extractEntityAttributesOnDemand,
  extractPropertiesOnDemand,
  getSchemaRegistryForVersion,
  IfcParser,
} from '@ifc-lite/parser';
import { expect, it } from 'vitest';
import { MergedExporter } from './merged-exporter.js';
import { convertStepLine } from './schema-converter.js';
import { splitTopLevelStepArguments } from './step-argument-parser.js';
import { StepExporter } from './step-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
const routes: [Schema, string, string][] = JSON.parse(readFileSync(
  new URL('../../../rust/export/tests/fixtures/proxy_classification_routes.json', import.meta.url), 'utf8'));

async function convert(from: Schema, to: Schema, type: string, tail: string) {
  const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('test.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${from}'));\nENDSEC;\nDATA;\n#1=${type}('0YvctVUKr0kugbFTf53O9L',$,'sample',$,$,$,$,$,${tail});\nENDSEC;\nEND-ISO-10303-21;\n`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const result = new StepExporter(store).export({ schema: to });
  return { line: new TextDecoder().decode(result.content).split('\n').find(line => line.startsWith('#1=')),
    warnings: result.stats.warnings.join('\n'), preview: analyzeConversionLoss(store, from, to).entries };
}

it.each(['IFC4', 'IFC2X3'] as const)('omits direct facility UsageType from storey Elevation in %s (#11589)', async to => {
  const result = await convert('IFC4X3', to, 'IFCFACILITYPART', '.ELEMENT.,.LATERAL.');
  expect(result.line).toMatch(/^#1=IFCBUILDINGSTOREY\(.*,\.ELEMENT\.,\$\);$/);
  expect(result.warnings).toContain('IFCFACILITYPART.UsageType');
  expect(result.preview).toContainEqual(expect.objectContaining({ expressIds: [1], droppedAttributes: ['UsageType'] }));
  expect((await convert('IFC4X3', to, 'IFCFACILITYPART', '.ELEMENT.,$')).warnings).not.toContain('UsageType');
});

const concreteParts = ['IFCFACILITYPARTCOMMON', 'IFCBRIDGEPART', 'IFCROADPART', 'IFCRAILWAYPART', 'IFCMARINEPART'];
it.each(['IFC4', 'IFC2X3'] as const)('writes concrete facility parts in the storey layout for %s (#11589)', async to => {
  expect((await convert('IFC4X3', to, 'IFCBUILDINGSTOREY', '.ELEMENT.,12.5')).line).toMatch(/,12\.5\);$/);
  for (const type of concreteParts) {
    for (const [usage, classification] of [['.LATERAL.', '$'], ['$', '.NOTDEFINED.'], ['.LATERAL.', '.NOTDEFINED.'], ['$', '$']]) {
      const result = await convert('IFC4X3', to, type, `.ELEMENT.,${usage},${classification}`);
      expect(result.line?.split(',').length).toBe(10);
      expect(result.line).toMatch(/^#1=IFCBUILDINGSTOREY\(.*,\.ELEMENT\.,\$\);$/);
      const dropped = [];
      for (const [name, value] of [['UsageType', usage], ['PredefinedType', classification]]) {
        expect(result.warnings.includes(`${type}.${name}`)).toBe(value !== '$');
        if (value !== '$') dropped.push(name);
      }
      expect(result.preview.find(entry => entry.sourceType === type)?.droppedAttributes ?? []).toEqual(dropped);
    }
  }
});

it.each(routes)('%s %s reports the lost source classification .%s. (#11589)', async (from, type, member) => {
  const result = await convert(from, 'IFC2X3', type, `/* classification */ .${member}.`);
  expect(result.line).toMatch(/^#1=IFCBUILDINGELEMENTPROXY\(.*,\$\);$/);
  expect(result.warnings).toContain(`.${member}. (source ${type}.PredefinedType)`);
  expect(result.preview).toContainEqual(expect.objectContaining({ expressIds: [1], droppedAttributes: ['PredefinedType'] }));
});

it('retains compatible proxy composition on upgrade (#11589)', async () => {
  const result = await convert('IFC2X3', 'IFC4', 'IFCBUILDINGELEMENTPROXY', '.ELEMENT.');
  expect(result.line).toMatch(/,\.ELEMENT\.\);$/);
  expect(result.warnings).not.toContain('CompositionType');
});

const concreteFacilities = [
  ['IFCBRIDGE', '.GIRDER.'],
  ['IFCROAD', '.HIGHWAY.'],
  ['IFCRAILWAY', '.HIGHSPEED.'],
  ['IFCMARINEFACILITY', '.PORT.'],
] as const;

function parseSlots(line: string | undefined): string[] {
  if (!line) throw new Error('Expected STEP entity line');
  const slots = splitTopLevelStepArguments(line.slice(line.indexOf('(') + 1, line.lastIndexOf(')')));
  if (!slots) throw new Error(`Invalid STEP arguments: ${line}`);
  return slots;
}

function assertValidIfcBuildingRecord(line: string | undefined, target: 'IFC4' | 'IFC2X3'): string[] {
  const reg = getSchemaRegistryForVersion(target);
  const meta = reg.entities.IfcBuilding;
  const attrs = meta.allAttributes ?? meta.attributes;
  const slots = parseSlots(line);
  expect(line).toMatch(/^#\d+=IFCBUILDING\(/);
  expect(slots).toHaveLength(attrs.length);
  expect(slots).toHaveLength(12);
  // GlobalId: string literal
  expect(slots[0]).toMatch(/^'[^']+'$/);
  // OwnerHistory: ref or $ (required ref in IFC2X3 when an owner history exists)
  expect(slots[1]).toMatch(/^(?:#\d+|\$)$/);
  // CompositionType: valid IfcElementCompositionEnum member or $
  const compMembers = reg.enums.IfcElementCompositionEnum;
  if (slots[8] !== '$') {
    expect(slots[8]).toMatch(/^\.[A-Z]+\.$/);
    expect(compMembers).toContain(slots[8].slice(1, -1));
  }
  // ElevationOfRefHeight / ElevationOfTerrain: optional IfcLengthMeasure (number or $, never enum)
  for (const idx of [9, 10]) {
    expect(slots[idx], `${attrs[idx].name} must be length or $`).toMatch(/^(?:\$|[+-]?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)$/);
  }
  // BuildingAddress: optional IfcPostalAddress (#ref or $)
  expect(slots[11], `${attrs[11].name} must be #ref or $`).toMatch(/^(?:#\d+|\$)$/);
  return slots;
}

function buildFacilityModel(facilityType: string, objectType: string, composition: string, predefined: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition[DesignTransferView]'),'2;1');
FILE_NAME('facility.ifc','2026-01-01T00:00:00',('A'),('O'),'t','t','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPERSON($,'A',$,$,$,$,$,$);
#2=IFCORGANIZATION($,'O',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','App','App');
#5=IFCOWNERHISTORY(#3,#4,$,.NOCHANGE.,$,$,$,1700000000);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
#11=IFCPROJECT('0Proj00000000000000001',#5,'Project',$,$,$,$,(#10),#7);
#12=IFCLOCALPLACEMENT($,#9);
#13=IFCSITE('0Site00000000000000001',#5,'Site',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);
#14=IFCRELAGGREGATES('0RelA00000000000000001',#5,$,$,#11,(#13));
#20=${facilityType}('0Fac000000000000000001',#5,'Facility One','Facility Desc',${objectType},#12,$,'Long Facility',${composition},${predefined});
#21=IFCBRIDGEPART('0Part00000000000000001',#5,'Deck Span',$,$,#12,$,'Span 1',.ELEMENT.,.LONGITUDINAL.,.SUPERSTRUCTURE.);
#22=IFCPROPERTYSINGLEVALUE('SpanCount',$,IFCINTEGER(3),$);
#23=IFCPROPERTYSET('0Pset00000000000000001',#5,'Pset_FacilityInfo',$,(#22));
#24=IFCWALL('0Wall00000000000000001',#5,'Abutment',$,$,#12,$,'W-1',$);
#25=IFCRELAGGREGATES('0RelA00000000000000002',#5,$,$,#13,(#20));
#26=IFCRELAGGREGATES('0RelA00000000000000003',#5,$,$,#20,(#21));
#27=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelC00000000000000001',#5,$,$,(#24),#20);
#28=IFCRELDEFINESBYPROPERTIES('0RelP00000000000000001',#5,$,$,(#20),#23);
ENDSEC;
END-ISO-10303-21;
`;
}

it.each(['IFC4', 'IFC2X3'] as const)('writes concrete facilities in the IfcBuilding layout, reports PredefinedType loss, and reopens cleanly in %s', async to => {
  const parser = new IfcParser();
  for (const [type, predefined] of concreteFacilities) {
    for (const objectType of ["'AuthoredFacility'", '$'] as const) {
      for (const value of [predefined, `/* kind */ ${predefined}`, '$', '/* none */ $']) {
        const populated = value.includes(predefined);
        const source = buildFacilityModel(type, objectType, '.ELEMENT.', value);
        const store = await parser.parseColumnar(new TextEncoder().encode(source).buffer);
        const preview = analyzeConversionLoss(store, 'IFC4X3', to).entries;
        const exported = new StepExporter(store).export({ schema: to });
        const step = new TextDecoder().decode(exported.content);
        const line = step.split('\n').find(l => l.startsWith('#20='));
        const slots = assertValidIfcBuildingRecord(line, to);
        expect(slots[0]).toBe("'0Fac000000000000000001'");
        expect(slots[1]).toBe('#5');
        expect(slots[2]).toBe("'Facility One'");
        expect(slots[3]).toBe("'Facility Desc'");
        expect(slots[4]).toBe(objectType);
        expect(slots[5]).toMatch(/^#\d+$/);
        expect(slots[6]).toBe('$');
        expect(slots[7]).toBe("'Long Facility'");
        expect(slots[8]).toBe('.ELEMENT.');
        expect(slots.slice(9)).toEqual(['$', '$', '$']);

        const warnings = exported.stats.warnings.join('\n');
        expect(warnings.includes(`${type}.PredefinedType`)).toBe(populated);
        expect(preview.find(e => e.sourceType === type)?.droppedAttributes ?? []).toEqual(populated ? ['PredefinedType'] : []);

        // MergedExporter must agree on layout, preserved ObjectType, and loss reporting.
        const merged = new MergedExporter([{ id: 'm', name: 'm', dataStore: store }]).export({ schema: to });
        const mergedStep = new TextDecoder().decode(merged.content);
        const mergedLine = mergedStep.split('\n').find(l => l.includes("'0Fac000000000000000001'"));
        const mergedSlots = assertValidIfcBuildingRecord(mergedLine, to);
        expect(mergedSlots[4]).toBe(objectType);
        expect(mergedSlots[8]).toBe('.ELEMENT.');
        expect(mergedSlots.slice(9)).toEqual(['$', '$', '$']);
        expect(merged.stats.warnings.join('\n').includes(`${type}.PredefinedType`)).toBe(populated);

        // Reopen the exported STEP and verify identity, hierarchy, and relationships survive.
        if (value === predefined) {
          const reopened = await parser.parseColumnar(new TextEncoder().encode(step).buffer);
          expect(reopened.entities.getTypeName(20)).toBe('IfcBuilding');
          expect(reopened.entities.getGlobalId(20)).toBe('0Fac000000000000000001');
          expect(reopened.entities.getName(20)).toBe('Facility One');
          expect(extractEntityAttributesOnDemand(reopened, 20)).toEqual({
            globalId: '0Fac000000000000000001',
            name: 'Facility One',
            description: 'Facility Desc',
            objectType: objectType === '$' ? '' : 'AuthoredFacility',
            tag: '',
            longName: 'Long Facility',
          });
          const named = new Map(extractAllEntityAttributes(reopened, 20, { includeDisplaySkipped: true }).map(a => [a.name, a.value]));
          expect(named.get('CompositionType')).toBe('ELEMENT');
          expect(named.get('ObjectPlacement')).toBe(Number(slots[5].slice(1)));
          expect(named.has('ObjectType')).toBe(objectType !== '$');
          expect(named.has('ElevationOfRefHeight')).toBe(false);
          expect(named.has('ElevationOfTerrain')).toBe(false);
          expect(named.has('BuildingAddress')).toBe(false);
          expect(extractPropertiesOnDemand(reopened, 20).map(p => p.name)).toContain('Pset_FacilityInfo');
          expect(reopened.entities.getTypeName(21)).toBe('IfcBuildingStorey');
          expect(reopened.spatialHierarchy?.byBuilding.has(20)).toBe(true);
          expect(reopened.spatialHierarchy?.byBuilding.get(20)).toContain(24);
          expect(step).toContain('#25=IFCRELAGGREGATES(');
          expect(step).toContain('#26=IFCRELAGGREGATES(');
          expect(step).toContain('#27=IFCRELCONTAINEDINSPATIALSTRUCTURE(');
          expect(step).toContain('#28=IFCRELDEFINESBYPROPERTIES(');
        }
      }
    }
  }
});

it('counts unset CompositionType on concrete facilities downgraded to IFC2X3 and preserves negative controls', async () => {
  const parser = new IfcParser();
  const source = buildFacilityModel('IFCBRIDGE', '$', '$', '.GIRDER.').replace(
    "#20=IFCBRIDGE('0Fac000000000000000001',#5,",
    "#20=IFCBRIDGE('0Fac000000000000000001',$,",
  );
  const store = await parser.parseColumnar(new TextEncoder().encode(source).buffer);
  const exported = new StepExporter(store).export({ schema: 'IFC2X3' });
  const step = new TextDecoder().decode(exported.content);
  const slots = assertValidIfcBuildingRecord(step.split('\n').find(l => l.startsWith('#20=')), 'IFC2X3');
  expect(slots[1]).toBe('#5');
  expect(slots[8]).toBe('$');
  expect(slots.slice(9)).toEqual(['$', '$', '$']);
  const warnings = exported.stats.warnings.join('\n');
  expect(warnings).toContain('IFCBRIDGE.PredefinedType');
  expect(warnings).toContain('1 slot(s) keep $ where IFC2X3 requires a value');

  // Negative control: real IFCBUILDING keeps ElevationOfRefHeight, ElevationOfTerrain and BuildingAddress.
  for (const to of ['IFC4', 'IFC2X3'] as const) {
    const bldg = await convert('IFC4X3', to, 'IFCBUILDING', '.ELEMENT.,12.5,10.0,#99');
    expect(bldg.line).toMatch(/^#1=IFCBUILDING\(.*,\.ELEMENT\.,12\.5,10\.0,#99\);$/);
    expect(bldg.warnings).not.toContain('IFCBUILDING.');
    expect(bldg.preview).toEqual([]);

    // Control: direct IFCFACILITY (9 attrs) still pads to 12-attr IFCBUILDING with no loss.
    const fac = await convert('IFC4X3', to, 'IFCFACILITY', '.ELEMENT.');
    expect(fac.line).toMatch(/^#1=IFCBUILDING\(.*,\.ELEMENT\.,\$,\$,\$\);$/);
    expect(fac.warnings).not.toContain('IFCFACILITY.');
    expect(fac.preview).toEqual([]);
  }

  // Malformed data control: invalid STEP arguments are refused before any rename or remap.
  expect(() => convertStepLine('#10=IFCBRIDGE(\'g\',"01,23",$);', 'IFC4X3', 'IFC4'))
    .toThrow(/refused an invalid STEP argument list/);
});
