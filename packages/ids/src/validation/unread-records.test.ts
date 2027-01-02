/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcInputError, IfcParser } from '@ifc-lite/parser';
import { parseIDS } from '../parser/xml-parser.js';
import { createDataAccessor } from '../bridge/data-accessor.js';
import { validateIDS } from './validator.js';

function makeStep(extra = ''): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('unread.ifc','2027-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0Project0000000000000a',$,'Proj',$,$,$,$,$,$);",
    "#10=IFCWALL('0Wall00000000000000001',$,'Wall A',$,$,$,$,$,$);",
    "#20=IFCDOOR('0Door00000000000000001',$,'Door A',$,$,$,$,$,$);",
    extra,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].filter(Boolean).join('\n');
}

async function runIds(step: string, specsXml: string) {
  const bytes = new TextEncoder().encode(step);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const accessor = createDataAccessor(store);
  const doc = parseIDS(
    `<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
      <info><title>Unread tests</title></info>
      <specifications>${specsXml}</specifications>
    </ids>`,
  );
  return validateIDS(doc, accessor, { modelId: 'm', schemaVersion: store.schemaVersion, entityCount: store.entityCount });
}

const WALL_PASS = `<specification name="Walls named" ifcVersion="IFC4">
  <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
  <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
</specification>`;

const DOOR_PASS = `<specification name="Doors named" ifcVersion="IFC4">
  <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
  <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
</specification>`;

const BUILDING_ELEMENT_PASS = `<specification name="BuildingElements named" ifcVersion="IFC4">
  <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCBUILDINGELEMENT</simpleValue></name></entity></applicability>
  <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
</specification>`;

const DOOR_DEFINITE_FAIL = `<specification name="Doors description" ifcVersion="IFC4">
  <applicability minOccurs="1" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
  <requirements><attribute cardinality="required"><name><simpleValue>Description</simpleValue></name></attribute></requirements>
</specification>`;

describe('IDS gentle notEvaluated for unread STEP records', () => {
  it('keeps clean files strictly identical with no notEvaluated metadata', async () => {
    const report = await runIds(makeStep(), WALL_PASS + DOOR_PASS + BUILDING_ELEMENT_PASS);
    expect(report.summary.passedSpecifications).toBe(3);
    expect(report.summary.failedSpecifications).toBe(0);
    expect(report.summary.notEvaluatedSpecifications).toBeUndefined();
    for (const spec of report.specificationResults) {
      expect(spec.status).toBe('pass');
      expect(spec.notEvaluated).toBeUndefined();
      expect(spec.error).toBeUndefined();
    }
  });

  it('scopes readable unread IfcDoor to IfcDoor and superclass IfcBuildingElement while leaving IfcWall passing and definite failures unmasked', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const report = await runIds(
      makeStep(unreadDoor),
      WALL_PASS + DOOR_PASS + BUILDING_ELEMENT_PASS + DOOR_DEFINITE_FAIL,
    );

    const [wallSpec, doorSpec, superSpec, doorFailSpec] = report.specificationResults;
    expect(wallSpec.status).toBe('pass');
    expect(wallSpec.notEvaluated).toBeUndefined();
    expect(wallSpec.error).toBeUndefined();

    expect(doorSpec.status).toBe('fail');
    expect(doorSpec.error).toContain('Specification could not be checked');
    expect(doorSpec.notEvaluated).toEqual([
      expect.objectContaining({ expressId: 999999999999, reason: expect.stringMatching(/IFCDOOR/i) }),
    ]);

    expect(superSpec.status).toBe('fail');
    expect(superSpec.error).toContain('Specification could not be checked');
    expect(superSpec.notEvaluated).toHaveLength(1);

    expect(doorFailSpec.status).toBe('fail');
    expect(doorFailSpec.error).toBeUndefined();
    expect(doorFailSpec.notEvaluated).toHaveLength(1);
    expect(report.summary.notEvaluatedSpecifications).toBe(2);
    expect(report.summary.failedSpecifications).toBe(3);
  });

  it('treats missed minOccurs with affecting unread records as notEvaluated only when bounded unread count can reach minOccurs', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const minTwoDoors = `<specification name="Need 2 doors" ifcVersion="IFC4">
      <applicability minOccurs="2" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const minThreeDoors = `<specification name="Need 3 doors" ifcVersion="IFC4">
      <applicability minOccurs="3" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const maxZeroDoors = `<specification name="No doors" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="0"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements/>
    </specification>`;
    const report = await runIds(makeStep(unreadDoor), minTwoDoors + minThreeDoors + maxZeroDoors);
    const [minTwoSpec, minThreeSpec, maxSpec] = report.specificationResults;

    // 1 readable door + 1 bounded unread door = 2 >= minOccurs 2 -> notEvaluated
    expect(minTwoSpec.status).toBe('fail');
    expect(minTwoSpec.error).toContain('Specification could not be checked');
    expect(minTwoSpec.notEvaluated).toHaveLength(1);

    // 1 readable door + 1 bounded unread door = 2 < minOccurs 3 -> definite FAIL
    expect(minThreeSpec.status).toBe('fail');
    expect(minThreeSpec.error).toBeUndefined();
    expect(minThreeSpec.cardinalityResult?.passed).toBe(false);
    expect(minThreeSpec.notEvaluated).toHaveLength(1);

    expect(maxSpec.status).toBe('fail');
    expect(maxSpec.error).toBeUndefined();
    expect(maxSpec.notEvaluated).toHaveLength(1);
    expect(report.summary.notEvaluatedSpecifications).toBe(1);
  });

  it('scopes recovered malformed records by class while treating auxiliary and unknown/aborted malformed records conservatively', async () => {
    const unreadAux = "#999999999999=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),$);";
    const auxReport = await runIds(makeStep(unreadAux), WALL_PASS + DOOR_DEFINITE_FAIL);
    expect(auxReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(auxReport.specificationResults[1].error).toBeUndefined();

    // Recovered malformed IFCDOOR with readable id + balanced close is class-scoped (walls keep passing)
    const recoveredMalformedDoor = "#21=IFCDOOR('0Door00000000000000003',$,'NoSemicolon',$,$,$,$,$,$)";
    const recoveredReport = await runIds(makeStep(recoveredMalformedDoor), WALL_PASS + DOOR_PASS + DOOR_DEFINITE_FAIL);
    expect(recoveredReport.specificationResults[0].status).toBe('pass');
    expect(recoveredReport.specificationResults[0].error).toBeUndefined();
    expect(recoveredReport.specificationResults[1].error).toContain('Specification could not be checked');
    expect(recoveredReport.specificationResults[1].notEvaluated).toEqual([
      expect.objectContaining({ expressId: 21 }),
    ]);
    expect(recoveredReport.specificationResults[2].error).toBeUndefined();

    // Genuinely unknown/unbounded malformed record (unbalanced paren hitting next '=') invalidates unrelated specs too
    const unknownMalformed = "#21=IFCA(2 #22=IFCSITE('0Site0000000000000002',$,'S',$,$,$,$,$,$,$,$,$,$,$););";
    const unknownReport = await runIds(makeStep(unknownMalformed), WALL_PASS + DOOR_DEFINITE_FAIL);
    expect(unknownReport.specificationResults[0].status).toBe('fail');
    expect(unknownReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(unknownReport.specificationResults[0].notEvaluated).toEqual([
      expect.objectContaining({ expressId: null }),
    ]);
    expect(unknownReport.specificationResults[1].status).toBe('fail');
    expect(unknownReport.specificationResults[1].error).toBeUndefined();
    expect(unknownReport.summary.notEvaluatedSpecifications).toBe(1);
  });

  it('still hard-refuses truly unreadable STEP files with IfcInputError', async () => {
    await expect(runIds(makeStep('/*\0*/'), WALL_PASS)).rejects.toThrow(IfcInputError);
  });

  it('unions IFC2X3 inheritance, IFC2X3 occurrence aliases, geotechnical assemblies, and transitive partOf relations', async () => {
    // 1. IFC2X3 occurrence IFCFLOWTERMINAL maps to IFCAIRTERMINAL in IDS 1.0
    const airTerminalSpec = `<specification name="Air terminals named" ifcVersion="IFC2X3">
      <applicability minOccurs="0" maxOccurs="unbounded"><entity><name><simpleValue>IFCAIRTERMINAL</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const ifc2x3FlowTerminal = makeStep("#999999999999=IFCFLOWTERMINAL('0Flow0000000000000001',$,'FT',$,$,$,$,$);")
      .replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC2X3'));");
    const aliasReport = await runIds(ifc2x3FlowTerminal, WALL_PASS.replace('IFC4', 'IFC2X3') + airTerminalSpec);
    expect(aliasReport.specificationResults[0].status).toBe('pass');
    expect(aliasReport.specificationResults[0].error).toBeUndefined();
    expect(aliasReport.specificationResults[1].error).toContain('Specification could not be checked');

    // 1b. In IFC4, IFC2X3 occurrence aliases do NOT apply (an unread IfcSanitaryTerminal must NOT affect IfcAirTerminal)
    const airTerminalIfc4Spec = airTerminalSpec.replace('ifcVersion="IFC2X3"', 'ifcVersion="IFC4"');
    const ifc4Sanitary = makeStep("#999999999999=IFCSANITARYTERMINAL('0San00000000000000001',$,'Sink',$,$,$,$,$);");
    const ifc4Report = await runIds(ifc4Sanitary, airTerminalIfc4Spec);
    expect(ifc4Report.specificationResults[0].error).toBeUndefined();
    expect(ifc4Report.specificationResults[0].notEvaluated).toBeUndefined();

    // 2. IfcReinforcingBar inherits from IfcBuildingElement in IFC2X3
    const rebarStep = makeStep("#999999999999=IFCREINFORCINGBAR('0Rebar000000000000001',$,'Bar',$,$,$,$,$,$);");
    const rebarReport = await runIds(rebarStep, WALL_PASS + BUILDING_ELEMENT_PASS);
    expect(rebarReport.specificationResults[0].status).toBe('pass');
    expect(rebarReport.specificationResults[0].error).toBeUndefined();
    expect(rebarReport.specificationResults[1].error).toContain('Specification could not be checked');

    // 3. IfcGeotechnicalAssembly is auxiliary and affects all passing specs
    const geoStep = makeStep("#999999999999=IFCGEOTECHNICALASSEMBLY('0Geo00000000000000001',$,'Geo',$,$,$,$,$);");
    const geoReport = await runIds(geoStep, WALL_PASS);
    expect(geoReport.specificationResults[0].error).toContain('Specification could not be checked');

    // 4. Transitive element-nesting partOf (IfcRelAggregates) is affected by an unread intermediate standalone element
    const partOfAggSpec = `<specification name="Walls aggregated in building" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        <partOf relation="IfcRelAggregates"><entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity></partOf>
      </applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const partOfSpatialSpec = `<specification name="Walls contained in storey" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        <partOf relation="IfcRelContainedInSpatialStructure"><entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity></partOf>
      </applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const unreadCurtain = makeStep("#999999999999=IFCCURTAINWALL('0Curt0000000000000001',$,'CW',$,$,$,$,$,$);");
    const partOfReport = await runIds(unreadCurtain, partOfAggSpec + partOfSpatialSpec);
    expect(partOfReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(partOfReport.specificationResults[1].error).toBeUndefined();
  });
});
