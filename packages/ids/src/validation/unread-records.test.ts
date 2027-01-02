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

  it('treats missed minOccurs with affecting unread records as notEvaluated, while exceeded maxOccurs stays definite fail', async () => {
    const unreadDoor = "#999999999999=IFCDOOR('0Door00000000000000002',$,'Oversized Door',$,$,$,$,$,$);";
    const minTwoDoors = `<specification name="Need 2 doors" ifcVersion="IFC4">
      <applicability minOccurs="2" maxOccurs="unbounded"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>
    </specification>`;
    const maxZeroDoors = `<specification name="No doors" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="0"><entity><name><simpleValue>IFCDOOR</simpleValue></name></entity></applicability>
      <requirements/>
    </specification>`;
    const report = await runIds(makeStep(unreadDoor), minTwoDoors + maxZeroDoors);
    const [minSpec, maxSpec] = report.specificationResults;

    expect(minSpec.status).toBe('fail');
    expect(minSpec.error).toContain('Specification could not be checked');
    expect(minSpec.notEvaluated).toHaveLength(1);

    expect(maxSpec.status).toBe('fail');
    expect(maxSpec.error).toBeUndefined();
    expect(maxSpec.notEvaluated).toHaveLength(1);
    expect(report.summary.notEvaluatedSpecifications).toBe(1);
  });

  it('treats auxiliary unread classes and unknown/unreadable classes conservatively across all passing rules while keeping definite failures unmasked', async () => {
    const unreadAux = "#999999999999=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),$);";
    const auxReport = await runIds(makeStep(unreadAux), WALL_PASS + DOOR_DEFINITE_FAIL);
    expect(auxReport.specificationResults[0].error).toContain('Specification could not be checked');
    expect(auxReport.specificationResults[1].error).toBeUndefined();

    const malformed = "#21=IFCDOOR('0Door00000000000000003',$,'NoSemicolon',$,$,$,$,$,$)";
    const unknownReport = await runIds(makeStep(malformed), WALL_PASS + DOOR_DEFINITE_FAIL);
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
});
