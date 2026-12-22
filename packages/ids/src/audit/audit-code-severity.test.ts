/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { auditIDSDocument, auditIDSStructure } from '../index.js';
import type { IDSDocument } from '../types.js';
import type { IDSAuditIssue } from './types.js';

const EXPECTED_PREFIX = {
  error: 'E_',
  warning: 'W_',
  info: 'I_',
} as const;

function assertPrefixMatchesSeverity(issues: readonly IDSAuditIssue[]): void {
  expect(issues.length).toBeGreaterThan(0);
  for (const issue of issues) {
    expect(
      issue.code.startsWith(EXPECTED_PREFIX[issue.severity]),
      `severity "${issue.severity}" disagrees with code "${issue.code}" (${issue.message})`
    ).toBe(true);
  }
}

function wrapIds(specsXml: string, infoXml = '<title>Audit codes test</title>'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS"
     xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info>${infoXml}</info>
  <specifications>${specsXml}</specifications>
</ids>`;
}

describe('IDS audit code prefix / severity consistency and pset split (#13919)', () => {
  it('emits E_IFC_DATATYPE_MISMATCH (not W_IFC_DATATYPE_MISMATCH) for standard property dataType mismatches', async () => {
    const xml = wrapIds(`
      <specification name="Wrong dataType" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        </applicability>
        <requirements>
          <property dataType="IFCTEXT">
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
        </requirements>
      </specification>`);

    const report = await auditIDSDocument(xml);
    expect(report.status).toBe('error');
    const mismatch = report.issues.find((i) => i.code === 'E_IFC_DATATYPE_MISMATCH');
    expect(mismatch).toBeDefined();
    expect(mismatch?.severity).toBe('error');
    expect(report.issues.some((i) => i.code === 'W_IFC_DATATYPE_MISMATCH')).toBe(false);
    assertPrefixMatchesSeverity(report.issues);
  });

  it('emits W_* codes for all warning-severity XSD and restriction findings', async () => {
    const doc: IDSDocument = {
      info: { title: '' },
      specifications: [
        {
          id: 's1',
          name: 'Warnings spec',
          ifcVersions: ['IFC4'],
          applicability: {
            cardinality: 'required',
            facets: [
              {
                type: 'entity',
                name: { type: 'simpleValue', value: 'IFCWALL' },
              },
              {
                type: 'attribute',
                name: { type: 'simpleValue', value: 'Name' },
                value: {
                  type: 'enumeration',
                  values: ['A', ''],
                },
              },
              {
                type: 'attribute',
                name: { type: 'simpleValue', value: 'Description' },
                value: {
                  type: 'bounds',
                  length: 5,
                  minLength: 1,
                },
              },
            ],
          },
          requirements: [],
        },
      ],
    };

    const report = await auditIDSStructure(doc);
    expect(report.status).toBe('warning');
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain('W_XSD_MISSING_TITLE');
    expect(codes).toContain('W_XSD_NO_REQUIREMENTS');
    expect(codes).toContain('W_RESTRICTION_EMPTY_ENTRY');
    expect(codes).toContain('W_RESTRICTION_LENGTH_CONFLICT');
    expect(codes).toContain('W_CARDINALITY_PROHIBITED_APPLICABILITY');

    // None of the error-prefixed codes may be emitted for these warnings.
    expect(codes).not.toContain('E_XSD_REQUIRED_ATTR');
    expect(codes).not.toContain('E_XSD_STRUCTURE');
    expect(codes).not.toContain('E_RESTRICTION_EMPTY');
    expect(codes).not.toContain('E_RESTRICTION_RANGE');
    assertPrefixMatchesSeverity(report.issues);
  });

  it('splits E_IFC_PSET_NOT_APPLICABLE (set vs entity) from E_IFC_PROP_NOT_IN_PSET (property vs set)', async () => {
    const wrongEntityXml = wrapIds(`
      <specification name="Wrong entity for pset" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
        </applicability>
        <requirements>
          <property>
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
        </requirements>
      </specification>`);
    const wrongEntity = await auditIDSDocument(wrongEntityXml);
    expect(wrongEntity.issues).toHaveLength(1);
    expect(wrongEntity.issues[0].code).toBe('E_IFC_PSET_NOT_APPLICABLE');
    expect(wrongEntity.issues[0].severity).toBe('error');
    expect(wrongEntity.issues[0].path).toBe('specifications[0].requirements[0].propertySet');

    const unknownPropXml = wrapIds(`
      <specification name="Custom prop in standard pset" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCSTAIR</simpleValue></name></entity>
        </applicability>
        <requirements>
          <property>
            <propertySet><simpleValue>Pset_StairCommon</simpleValue></propertySet>
            <baseName><simpleValue>CustomLoadBearing</simpleValue></baseName>
          </property>
        </requirements>
      </specification>`);
    const unknownProp = await auditIDSDocument(unknownPropXml);
    expect(unknownProp.issues).toHaveLength(1);
    expect(unknownProp.issues[0].code).toBe('E_IFC_PROP_NOT_IN_PSET');
    expect(unknownProp.issues[0].severity).toBe('error');
    expect(unknownProp.issues[0].path).toBe('specifications[0].requirements[0].baseName');

    const bothXml = wrapIds(`
      <specification name="Both inapplicable pset and unknown prop" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
        </applicability>
        <requirements>
          <property>
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>CustomLoadBearing</simpleValue></baseName>
          </property>
        </requirements>
      </specification>`);
    const both = await auditIDSDocument(bothXml);
    expect(both.issues.map((i) => i.code)).toEqual([
      'E_IFC_PSET_NOT_APPLICABLE',
      'E_IFC_PROP_NOT_IN_PSET',
    ]);
    assertPrefixMatchesSeverity(both.issues);
  });

  it('maintains code-prefix / severity agreement across parse, structural, XSD, coherence, schema, and IDS 1.1 preview phases', async () => {
    const parseErr = await auditIDSDocument('<notids/>');
    assertPrefixMatchesSeverity(parseErr.issues);

    const mixedXml = wrapIds(
      `
      <specification name="Mixed" identifier="DUP" ifcVersion="IFC4" extra="1">
        <applicability>
          <entity instructions="Check walls">
            <name><simpleValue>IFCWALL</simpleValue></name>
          </entity>
        </applicability>
        <requirements>
          <property dataType="IFCTEXT">
            <propertySet><simpleValue>Pset_DoorCommon</simpleValue></propertySet>
            <baseName><simpleValue>NotAProp</simpleValue></baseName>
          </property>
          <property>
            <propertySet><simpleValue>Pset_CustomReserved</simpleValue></propertySet>
            <baseName><simpleValue>X</simpleValue></baseName>
            <value>
              <xs:restriction base="xs:string">
                <xs:pattern value="\\q"/>
              </xs:restriction>
            </value>
          </property>
        </requirements>
      </specification>
      <specification name="DupNoReq" identifier="DUP" ifcVersion="IFC4">
        <applicability>
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        </applicability>
      </specification>`,
      '<title/>'
    );

    const report = await auditIDSDocument(mixedXml, { preview: { ids11: true } });
    expect(report.issues.some((i) => i.severity === 'error')).toBe(true);
    expect(report.issues.some((i) => i.severity === 'warning')).toBe(true);
    expect(report.issues.some((i) => i.severity === 'info')).toBe(true);
    assertPrefixMatchesSeverity(report.issues);
  });
});
