/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A file with more than one `IFCPROJECT` is not malformed: `MergedExporter`'s
 * documented `auto` unit-reconciliation mode (see issue #1332) legitimately
 * produces one when federating models that declare different length units —
 * it keeps each source model's own `IFCPROJECT`/`IFCUNITASSIGNMENT` rather
 * than rescaling raw values. #3554 found and fixed one consumer of this
 * shape (`MergedExporter`'s reader-side material-layer thickness); this pins
 * a second, compliance-severity one: IDS length-property comparison.
 *
 * `collectAllPropertySets` (`properties.ts`) used to read a single
 * `store.lengthUnitScale` — resolved once, from the file's FIRST
 * `IFCPROJECT` — for every entity regardless of which project it actually
 * belongs to. An `IfcWall` belonging to a LATER project with a DIFFERENT
 * declared length unit was scaled by the wrong project's factor: quietly
 * wrong, not absent, and compliance-critical — an IDS `Width >= 200mm`
 * requirement evaluates against the wrongly-scaled value and can flip
 * pass to fail (or the reverse) with no signal to the author.
 */

import { describe, it, expect } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { parseIDS } from '../parser/xml-parser.js';
import { validateIDS } from '../validation/validator.js';
import { createDataAccessor } from './index.js';

// Two IFCPROJECTs, each with its OWN IFCUNITASSIGNMENT:
//  - Project 1 (first in the file): LENGTHUNIT = millimetres, and owns Wall #7
//    via IFCSITE #24 -> IFCRELAGGREGATES #25 -> IFCRELCONTAINEDINSPATIALSTRUCTURE #26.
//    Wall #7 is CONTAINED deliberately: with no containment edge it resolves to
//    no owner and reads the store-wide fallback, so it would stay green even if
//    a first-project entity were mis-resolved to the second project.
//  - Project 2 (second in the file): LENGTHUNIT = metres, and owns Wall #19
//    via IFCSITE #17 -> IFCRELAGGREGATES #18 -> IFCRELCONTAINEDINSPATIALSTRUCTURE #20.
// Wall #19's Pset_WallCommon.Width is authored as 0.4 (already metres, per
// its OWN project's unit) — the correct base-SI IDS-facing value is 0.4.
// Reading it with project 1's millimetre scale (0.001) instead gives 0.0004.
//
// Wall #7 (control) belongs to project 1 and is authored in millimetres
// (300 -> 0.3 m); its correct scale is project 1's own, so it is identical
// whether or not per-entity resolution is applied.
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2022-10-07T13:48:43',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#5=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#6=IFCUNITASSIGNMENT((#4,#2,#5,#3));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#8=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(300.),$);
#9=IFCPROPERTYSET('1z6M0fVLDCPBUYwtcqp5aq',$,'Pset_WallCommon',$,(#8));
#10=IFCRELDEFINESBYPROPERTIES('1xdwj8qGXK4hzoNbvMdXJW',$,$,$,(#7),#9);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-m',$,$,$,$,$,#16);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#14=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#15=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#16=IFCUNITASSIGNMENT((#14,#12,#15,#13));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(0.4),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_WallCommon',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;

// Project 2 here declares NO `UnitsInContext` at all (OPTIONAL on IfcContext).
// Wall #19 is owned by it and authored 300., which is millimetres per the only
// unit declaration in the file. Resolving "this project's length unit" to an
// unconfirmed 1.0 would report 300 m for a 0.3 m wall.
const IFC_OWNER_DECLARES_NO_UNITS = IFC
  .replace("#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-m',$,$,$,$,$,#16);",
           "#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-none',$,$,$,$,$,$);")
  .replace("#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(0.4),$);",
           "#21=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(300.),$);");

const IDS_WIDTH_AT_LEAST_200MM = `<?xml version="1.0" encoding="utf-8"?>
<ids xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://standards.buildingsmart.org/IDS http://standards.buildingsmart.org/IDS/1.0/ids.xsd" xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>Wall width at least 200mm</title></info>
  <specifications>
    <specification name="Width at least 200mm" ifcVersion="IFC4">
      <applicability maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLENGTHMEASURE">
          <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
          <baseName><simpleValue>Width</simpleValue></baseName>
          <value>
            <xs:restriction base="xs:double">
              <xs:minInclusive value="0.2"/>
            </xs:restriction>
          </value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>
`;

async function parseIfc(source: string) {
  const bytes = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(bytes.buffer.slice(0) as ArrayBuffer);
}

describe('IDS property scale on a multi-IFCPROJECT (federated-merge) file', () => {
  it('reads the SECOND project entity property with its own project scale, not the first project\'s', async () => {
    const store = await parseIfc(IFC);
    const accessor = createDataAccessor(store);
    const pset = accessor
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_WallCommon');
    const width = pset?.properties.find((p) => p.name === 'Width');

    // Wall #19 belongs to the SECOND project (metres); its raw authored
    // value 0.4 IS already the base-SI value. Reading it with the FIRST
    // project's millimetre scale (0.001) instead of the correct 1.0
    // silently reports 0.0004.
    expect(width?.value).toBe(0.4);
  });

  it('keeps the control entity (first project, unaffected by the fix) at its own correct scale', async () => {
    const store = await parseIfc(IFC);
    const accessor = createDataAccessor(store);
    const pset = accessor.getPropertySets(7).find((p) => p.name === 'Pset_WallCommon');
    const width = pset?.properties.find((p) => p.name === 'Width');

    // Wall #7 belongs to the FIRST project (millimetres); 300 mm -> 0.3 m.
    expect(width?.value).toBe(0.3);
  });

  it('falls back to the file-wide scale when the OWNING project declares no length unit', async () => {
    // ABSENCE MUST NOT READ AS SUCCESS. `extractLengthUnitScale` answers an
    // unconfirmed 1.0 both for "declares metres" and "declares nothing", so
    // taking it unconditionally turns this 300 mm wall into a 300 m one — a
    // silent 1000x, on the exact shape MergedExporter produces when it
    // federates a model that carries no unit declaration.
    const store = await parseIfc(IFC_OWNER_DECLARES_NO_UNITS);
    const accessor = createDataAccessor(store);
    const pset = accessor.getPropertySets(19).find((p) => p.name === 'Pset_WallCommon');
    const width = pset?.properties.find((p) => p.name === 'Width');

    expect(width?.value).toBe(0.3);
  });

  it('leaves a length raw when the owning project declares a unit with an unknown prefix (#15057)', async () => {
    // Declared but unreadable is not absent: the first project's millimetre is not this project's unit either.
    const ifc = IFC.replace('#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#12=IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.);');
    const accessor = createDataAccessor(await parseIfc(ifc));
    const pset = accessor.getPropertySets(19).find((p) => p.name === 'Pset_WallCommon');
    expect(pset?.properties.find((p) => p.name === 'Width')?.value).toBe(0.4);
  });

  it('passes a >=200mm requirement for a second-project wall authored at 400mm', async () => {
    const store = await parseIfc(IFC);
    const accessor = createDataAccessor(store);
    const doc = parseIDS(IDS_WIDTH_AT_LEAST_200MM);
    const report = await validateIDS(doc, accessor, {
      modelId: 'm1',
      schemaVersion: 'IFC4',
      entityCount: 2,
    });

    const spec = report.specificationResults[0];
    // Both walls satisfy Width >= 200mm at their own correct scale
    // (300mm and 400mm respectively). Scaling wall #19 by the first
    // project's millimetre factor instead makes it read as 0.4mm and fail.
    expect(spec.applicableCount).toBe(2);
    expect(spec.status).toBe('pass');
    expect(spec.failedCount).toBe(0);
  });

  it('falls back to the file-wide AREA scale (not lengthScale squared) when the owner declares no units', async () => {
    // Project 1: LENGTHUNIT millimetres, AREAUNIT plain (unprefixed) square
    // metres -- an area scale of 1.0, deliberately NOT lengthScale**2
    // (0.001**2 = 1e-6), so a fallback that derives area from the length
    // scale instead of reading the file's own AREAUNIT is distinguishable.
    // Project 2 declares NO UnitsInContext at all and owns Wall #19, with a
    // GrossArea of 12 (already m<sup>2</sup>, since project 1's declared
    // AREAUNIT is the file's only one).
    const ifcNoUnitsWithArea = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2022-10-07T13:48:43',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#5=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#6=IFCUNITASSIGNMENT((#4,#2,#5,#3));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-none',$,$,$,$,$,$);
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('GrossArea',$,IFCAREAMEASURE(12.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_WallCommon',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;

    const store = await parseIfc(ifcNoUnitsWithArea);
    const accessor = createDataAccessor(store);
    const pset = accessor.getPropertySets(19).find((p) => p.name === 'Pset_WallCommon');
    const area = pset?.properties.find((p) => p.name === 'GrossArea');

    // 12 read with project 1's own AREAUNIT (1.0), not 12 * lengthScale**2
    // (0.001**2 = 1e-6, which would report 0.000012).
    expect(area?.value).toBe(12);
  });
  it("reads a mass with the owner's own MASSUNIT when the owner declares no length unit (#7395)", async () => {
    // Project 1 declares millimetres and kilograms; project 2 declares grams
    // but no LENGTHUNIT. Wall #19's 2500 g is 2.5 kg, not project 1's 2500 kg.
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm-kg',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#6=IFCUNITASSIGNMENT((#2,#3));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-g',$,$,$,$,$,#16);
#12=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#16=IFCUNITASSIGNMENT((#12));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('Mass',$,IFCMASSMEASURE(2500.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_Custom',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;
    const accessor = createDataAccessor(await parseIfc(ifc));
    const mass = accessor
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_Custom')
      ?.properties.find((p) => p.name === 'Mass');
    expect(Number(mass?.value)).toBeCloseTo(2.5, 12);
  });
  it("leaves a mass raw when the owner declares a MASSUNIT that cannot be resolved (#7395)", async () => {
    // Project 2 declares a conversion-based MASSUNIT whose factor is missing:
    // its 2500 must not take project 1's grams (2.5 kg) instead.
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm-g',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#6=IFCUNITASSIGNMENT((#2,#3));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-odd',$,$,$,$,$,#16);
#12=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);
#13=IFCCONVERSIONBASEDUNIT(#12,.MASSUNIT.,'STONE',#99);
#16=IFCUNITASSIGNMENT((#13));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('Mass',$,IFCMASSMEASURE(2500.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_Custom',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;
    const accessor = createDataAccessor(await parseIfc(ifc));
    const mass = accessor
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_Custom')
      ?.properties.find((p) => p.name === 'Mass');
    expect(Number(mass?.value)).toBe(2500);
  });
  it("reads an area with the owner's own AREAUNIT when the owner declares no length unit (#7395)", async () => {
    // Project 1 declares square metres; project 2 declares only square
    // millimetres. Wall #19's 3000000 mm² is 3 m², not 3000000 m².
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-m',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#6=IFCUNITASSIGNMENT((#2,#3));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-mm2',$,$,$,$,$,#16);
#12=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#16=IFCUNITASSIGNMENT((#12));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('GrossArea',$,IFCAREAMEASURE(3000000.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_WallCommon',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;
    const accessor = createDataAccessor(await parseIfc(ifc));
    const area = accessor
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_WallCommon')
      ?.properties.find((p) => p.name === 'GrossArea');
    expect(Number(area?.value)).toBeCloseTo(3, 9);
  });
  it('leaves an area raw when the owner declares an AREAUNIT that cannot be resolved (#7395)', async () => {
    // Project 2 declares no LENGTHUNIT and a conversion-based AREAUNIT whose
    // factor is missing: its 2500 must not take project 1's square
    // millimetres (0.0025 m²) instead.
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#6=IFCUNITASSIGNMENT((#2,#3,#4));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-odd',$,$,$,$,$,#16);
#12=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#13=IFCCONVERSIONBASEDUNIT(#12,.AREAUNIT.,'ACRE',#99);
#14=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#15=IFCCONVERSIONBASEDUNIT(#14,.VOLUMEUNIT.,'BARREL',#98);
#16=IFCUNITASSIGNMENT((#13,#15));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('GrossArea',$,IFCAREAMEASURE(2500.),$);
#27=IFCPROPERTYSINGLEVALUE('GrossVolume',$,IFCVOLUMEMEASURE(40.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_Custom',$,(#21,#27));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;
    const pset = createDataAccessor(await parseIfc(ifc))
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_Custom');
    expect(Number(pset?.properties.find((p) => p.name === 'GrossArea')?.value)).toBe(2500);
    expect(Number(pset?.properties.find((p) => p.name === 'GrossVolume')?.value)).toBe(40);
  });
  it('leaves an area raw when an owner WITH a length unit declares an AREAUNIT that cannot be resolved (#7395)', async () => {
    // Project 2 declares millimetres and a conversion-based AREAUNIT whose
    // factor is missing: deriving area from its length scale would turn 2500
    // into 0.0025 m².
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('','2026-10-11T00:00:00',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-m',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCUNITASSIGNMENT((#2));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,$,$,$,$,$,$,$);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-mm-odd',$,$,$,$,$,#16);
#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#13=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#14=IFCCONVERSIONBASEDUNIT(#13,.AREAUNIT.,'ACRE',#99);
#16=IFCUNITASSIGNMENT((#12,#14));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,$,$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,$,$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCPROPERTYSINGLEVALUE('GrossArea',$,IFCAREAMEASURE(2500.),$);
#22=IFCPROPERTYSET('7z6M0fVLDCPBUYwtcqp5fq',$,'Pset_Custom',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,$,$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
ENDSEC;
END-ISO-10303-21;
`;
    const area = createDataAccessor(await parseIfc(ifc))
      .getPropertySets(19)
      .find((p) => p.name === 'Pset_Custom')
      ?.properties.find((p) => p.name === 'GrossArea');
    expect(Number(area?.value)).toBe(2500);
  });
});
