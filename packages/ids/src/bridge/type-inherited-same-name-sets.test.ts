/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When an occurrence carries two property sets (or quantity sets) with the same
 * name, any property or quantity defined on EITHER occurrence set must shadow
 * the type's default across the whole group (#16136). Otherwise the type's
 * value leaks into the sibling occurrence set and `getPropertyValue`,
 * `getPropertySets`, and IDS validation observe the type's value ahead of or
 * alongside the occurrence's own value.
 *
 * Properties and quantities genuinely absent from ALL same-named occurrence
 * sets still inherit from the type into every one of them.
 */

import { describe, it, expect } from 'vitest';
import { QuantityType, RelationshipType } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore, type PropertySet } from '@ifc-lite/parser';
import { checkPropertyFacet } from '../facets/property-facet.js';
import { parseIDS } from '../parser/xml-parser.js';
import type { IDSPropertyFacet, IDSSimpleValue, IFCDataAccessor } from '../types.js';
import { validateIDS } from '../validation/validator.js';
import { createDataAccessor } from './data-accessor.js';

const WALL = 10;
const DOOR = 10;
const TYPE = 50;

const sv = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });
const gid = (prefix: string, id: number): string =>
  prefix + String(id).padStart(22 - prefix.length, '0');

const propertyFacet = (
  propertySet: string,
  baseName: string,
  value?: string,
  dataType?: string
): IDSPropertyFacet => ({
  type: 'property',
  propertySet: sv(propertySet),
  baseName: sv(baseName),
  ...(dataType === undefined ? {} : { dataType: sv(dataType) }),
  ...(value === undefined ? {} : { value: sv(value) }),
});

async function accessorForIfc(ifc: string): Promise<IFCDataAccessor> {
  const store = await new IfcParser().parseColumnar(
    new TextEncoder().encode(ifc).buffer,
    { disableWorkerScan: true }
  );
  return createDataAccessor(store);
}

function wallPsetModel(order: 'second' | 'first', extraTypePset = false): string {
  const refSet = [
    `#60=IFCPROPERTYSET('${gid('0pset', 60)}',$,'Pset_WallCommon',$,(#61));`,
    `#61=IFCPROPERTYSINGLEVALUE('Reference',$,IFCIDENTIFIER('W1'),$);`,
  ];
  const valSet = [
    `#62=IFCPROPERTYSET('${gid('0pset', 62)}',$,'Pset_WallCommon',$,(#63,#64,#65,#66));`,
    `#63=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('90'),$);`,
    `#64=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);`,
    `#65=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL(''),$);`,
    `#66=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,$,$);`,
  ];
  const rels =
    order === 'second'
      ? [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${WALL}),#60);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${WALL}),#62);`,
        ]
      : [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${WALL}),#62);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${WALL}),#60);`,
        ];
  const typeSets = extraTypePset ? '#51,#57' : '#51';
  const extraTypeLines = extraTypePset
    ? [
        `#57=IFCPROPERTYSET('${gid('0pset', 57)}',$,'Pset_WallCommon',$,(#58,#59,#68));`,
        `#58=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('30'),$);`,
        `#59=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCBOOLEAN(.F.),$);`,
        `#68=IFCPROPERTYSINGLEVALUE('Compartmentation',$,IFCBOOLEAN(.T.),$);`,
      ]
    : [];

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('same-name-pset.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${gid('0proj', 1)}',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#${WALL}=IFCWALL('${gid('0wall', WALL)}',$,'W1',$,$,$,$,$,$);
#${TYPE}=IFCWALLTYPE('${gid('0type', TYPE)}',$,'WT',$,$,(${typeSets}),$,$,$,.STANDARD.);
#51=IFCPROPERTYSET('${gid('0pset', 51)}',$,'Pset_WallCommon',$,(#52,#53,#54,#55,#56));
#52=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('60'),$);
#53=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#54=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('50dB'),$);
#55=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCTHERMALTRANSMITTANCEMEASURE(0.25),$);
#56=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCBOOLEAN(.T.),$);
${extraTypeLines.join('\n')}
#80=IFCRELDEFINESBYTYPE('${gid('0rdbt', 80)}',$,$,$,(#${WALL}),#${TYPE});
${refSet.join('\n')}
${valSet.join('\n')}
${rels.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

function wallQtoModel(order: 'second' | 'first'): string {
  const rels =
    order === 'second'
      ? [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${WALL}),#60);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${WALL}),#62);`,
        ]
      : [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${WALL}),#62);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${WALL}),#60);`,
        ];

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('same-name-qto.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${gid('0proj', 1)}',$,'P',$,$,$,$,$,#4);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#4=IFCUNITASSIGNMENT((#2,#3));
#${WALL}=IFCWALL('${gid('0wall', WALL)}',$,'W1',$,$,$,$,$,$);
#${TYPE}=IFCWALLTYPE('${gid('0type', TYPE)}',$,'WT',$,$,(#51),$,$,$,.STANDARD.);
#51=IFCELEMENTQUANTITY('${gid('0qto', 51)}',$,'Qto_WallBaseQuantities',$,$,(#52,#53));
#52=IFCQUANTITYVOLUME('NetVolume',$,$,50.,$);
#53=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#80=IFCRELDEFINESBYTYPE('${gid('0rdbt', 80)}',$,$,$,(#${WALL}),#${TYPE});
#60=IFCELEMENTQUANTITY('${gid('0qto', 60)}',$,'Qto_WallBaseQuantities',$,$,(#61));
#61=IFCQUANTITYLENGTH('Length',$,$,5.,$);
#62=IFCELEMENTQUANTITY('${gid('0qto', 62)}',$,'Qto_WallBaseQuantities',$,$,(#63));
#63=IFCQUANTITYVOLUME('NetVolume',$,$,0.,$);
${rels.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

function doorLiningModel(order: 'second' | 'first'): string {
  const rels =
    order === 'second'
      ? [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${DOOR}),#60);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${DOOR}),#62);`,
        ]
      : [
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${DOOR}),#62);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${DOOR}),#60);`,
        ];

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('same-name-predefined-lining.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${gid('0proj', 1)}',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#${DOOR}=IFCDOOR('${gid('0door', DOOR)}',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#${TYPE}=IFCDOORTYPE('${gid('0type', TYPE)}',$,'DT',$,$,(#51),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#51=IFCPROPERTYSET('${gid('0pset', 51)}',$,'Pset_DoorLiningProperties',$,(#52,#53));
#52=IFCPROPERTYSINGLEVALUE('LiningDepth',$,IFCPOSITIVELENGTHMEASURE(100.),$);
#53=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('DL-TYPE'),$);
#80=IFCRELDEFINESBYTYPE('${gid('0rdbt', 80)}',$,$,$,(#${DOOR}),#${TYPE});
#60=IFCDOORLININGPROPERTIES('${gid('0lin', 60)}',$,'Pset_DoorLiningProperties',$,$,50.,$,$,$,$,$,$,$,$,$,$,$);
#62=IFCDOORLININGPROPERTIES('${gid('0lin', 62)}',$,'Pset_DoorLiningProperties',$,120.,$,$,$,$,$,$,$,$,$,$,$,$);
${rels.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

function doorCrossKindModel(variant: 'one-ord-two-pre' | 'two-ord-one-pre'): string {
  const occLines =
    variant === 'one-ord-two-pre'
      ? [
          `#64=IFCPROPERTYSET('${gid('0pset', 64)}',$,'Pset_DoorLiningProperties',$,(#65));`,
          `#65=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('OCC-ORD'),$);`,
          `#60=IFCDOORLININGPROPERTIES('${gid('0lin', 60)}',$,'Pset_DoorLiningProperties',$,$,50.,$,$,$,$,$,$,$,$,$,$,$);`,
          `#62=IFCDOORLININGPROPERTIES('${gid('0lin', 62)}',$,'Pset_DoorLiningProperties',$,120.,$,$,$,$,$,$,$,$,$,$,$,$);`,
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${DOOR}),#64);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${DOOR}),#60);`,
          `#72=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 72)}',$,$,$,(#${DOOR}),#62);`,
        ]
      : [
          `#64=IFCPROPERTYSET('${gid('0pset', 64)}',$,'Pset_DoorLiningProperties',$,(#65));`,
          `#65=IFCPROPERTYSINGLEVALUE('Tag',$,IFCLABEL('OCC-1'),$);`,
          `#66=IFCPROPERTYSET('${gid('0pset', 66)}',$,'Pset_DoorLiningProperties',$,(#67));`,
          `#67=IFCPROPERTYSINGLEVALUE('LiningDepth',$,IFCPOSITIVELENGTHMEASURE(120.),$);`,
          `#60=IFCDOORLININGPROPERTIES('${gid('0lin', 60)}',$,'Pset_DoorLiningProperties',$,$,50.,$,$,$,$,$,$,$,$,$,$,$);`,
          `#70=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 70)}',$,$,$,(#${DOOR}),#64);`,
          `#71=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 71)}',$,$,$,(#${DOOR}),#66);`,
          `#72=IFCRELDEFINESBYPROPERTIES('${gid('0rdbp', 72)}',$,$,$,(#${DOOR}),#60);`,
        ];

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('same-name-cross-kind-lining.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${gid('0proj', 1)}',$,'P',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#${DOOR}=IFCDOOR('${gid('0door', DOOR)}',$,'D1',$,$,$,$,$,2.1,0.9,$,$,$);
#${TYPE}=IFCDOORTYPE('${gid('0type', TYPE)}',$,'DT',$,$,(#51,#54),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#51=IFCPROPERTYSET('${gid('0pset', 51)}',$,'Pset_DoorLiningProperties',$,(#52,#53));
#52=IFCPROPERTYSINGLEVALUE('LiningDepth',$,IFCPOSITIVELENGTHMEASURE(100.),$);
#53=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('DL-TYPE'),$);
#54=IFCDOORLININGPROPERTIES('${gid('0lin', 54)}',$,'Pset_DoorLiningProperties',$,90.,$,30.,$,$,$,$,$,$,$,$,$,$);
#80=IFCRELDEFINESBYTYPE('${gid('0rdbt', 80)}',$,$,$,(#${DOOR}),#${TYPE});
${occLines.join('\n')}
ENDSEC;
END-ISO-10303-21;`;
}

describe('IDS: same-named occurrence property and quantity sets shadow type defaults (#16136)', () => {
  for (const order of ['second', 'first'] as const) {
    it(`properties (occurrence value in ${order} set): shadows type defaults across both sets and inherits genuinely absent properties`, async () => {
      const a = await accessorForIfc(wallPsetModel(order));

      const sets = a.getPropertySets(WALL).filter((s) => s.name === 'Pset_WallCommon');
      expect(sets).toHaveLength(2);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'FireRating').map((p) => p.value)).toEqual(['90']);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'IsExternal').map((p) => p.value)).toEqual([false]);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'AcousticRating').map((p) => p.value)).toEqual(['']);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'ThermalTransmittance').map((p) => p.value)).toEqual([null]);
      expect(sets.map((s) => s.properties.find((p) => p.name === 'LoadBearing')?.value)).toEqual([true, true]);

      expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'FireRating')?.value).toBe('90');
      expect(a.getPropertyValue(WALL, 'pset_wallcommon', 'firerating')?.value).toBe('90');
      expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'IsExternal')?.value).toBe(false);
      expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'AcousticRating')?.value).toBe('');
      expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'ThermalTransmittance')?.value).toBeNull();
      expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'LoadBearing')?.value).toBe(true);

      // Genuinely absent property still inherits from the type into every same-named set.
      expect(checkPropertyFacet(propertyFacet('Pset_WallCommon', 'LoadBearing', 'true', 'IFCBOOLEAN'), WALL, a).passed).toBe(true);

      // The type's '60' never leaks into the sibling set.
      const check90 = checkPropertyFacet(propertyFacet('Pset_WallCommon', 'FireRating', '90', 'IFCLABEL'), WALL, a);
      expect(check90.passed).toBe(false);
      expect(check90.failure?.type).toBe('PROPERTY_MISSING');

      const check60 = checkPropertyFacet(propertyFacet('Pset_WallCommon', 'FireRating', '60', 'IFCLABEL'), WALL, a);
      expect(check60.passed).toBe(false);
      expect(check60.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
      expect(check60.failure?.actual).toBe('90');

      const ids = parseIDS(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Same-named pset type shadowing</title></info>
  <specifications>
    <specification name="Optional own FireRating 90" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLABEL" cardinality="optional">
          <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
          <baseName><simpleValue>FireRating</simpleValue></baseName>
          <value><simpleValue>90</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Optional type FireRating 60" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLABEL" cardinality="optional">
          <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
          <baseName><simpleValue>FireRating</simpleValue></baseName>
          <value><simpleValue>60</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Enumeration 60 or 90 must not pass via leaked type value" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLABEL">
          <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
          <baseName><simpleValue>FireRating</simpleValue></baseName>
          <value>
            <xs:restriction base="xs:string">
              <xs:enumeration value="60"/>
              <xs:enumeration value="90"/>
            </xs:restriction>
          </value>
        </property>
      </requirements>
    </specification>
    <specification name="Inherited absent LoadBearing" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCBOOLEAN">
          <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
          <baseName><simpleValue>LoadBearing</simpleValue></baseName>
          <value><simpleValue>true</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`);
      const report = await validateIDS(ids, a, { modelId: 'm', schemaVersion: 'IFC4', entityCount: 1 });
      expect(report.specificationResults.map((r) => r.status)).toEqual(['pass', 'fail', 'fail', 'pass']);
    });

    it(`quantities (explicit 0. in ${order} set): shadows type default 50. across both sets and inherits absent Height`, async () => {
      const a = await accessorForIfc(wallQtoModel(order));

      const sets = a.getPropertySets(WALL).filter((s) => s.name === 'Qto_WallBaseQuantities');
      expect(sets).toHaveLength(2);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'NetVolume').map((p) => p.value)).toEqual([0]);
      expect(sets.map((s) => s.properties.find((p) => p.name === 'Height')?.value)).toEqual([3, 3]);

      expect(a.getPropertyValue(WALL, 'Qto_WallBaseQuantities', 'NetVolume')?.value).toBe(0);
      expect(a.getPropertyValue(WALL, 'Qto_WallBaseQuantities', 'Height')?.value).toBe(3);

      expect(checkPropertyFacet(propertyFacet('Qto_WallBaseQuantities', 'Height', '3', 'IFCLENGTHMEASURE'), WALL, a).passed).toBe(true);

      const checkZero = checkPropertyFacet(propertyFacet('Qto_WallBaseQuantities', 'NetVolume', '0', 'IFCVOLUMEMEASURE'), WALL, a);
      expect(checkZero.passed).toBe(false);
      expect(checkZero.failure?.type).toBe('PROPERTY_MISSING');

      const checkFifty = checkPropertyFacet(propertyFacet('Qto_WallBaseQuantities', 'NetVolume', '50', 'IFCVOLUMEMEASURE'), WALL, a);
      expect(checkFifty.passed).toBe(false);
      expect(checkFifty.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
      expect(checkFifty.failure?.actual).toBe('0');

      const ids = parseIDS(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Same-named qto type shadowing</title></info>
  <specifications>
    <specification name="Optional own NetVolume 0" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCVOLUMEMEASURE" cardinality="optional">
          <propertySet><simpleValue>Qto_WallBaseQuantities</simpleValue></propertySet>
          <baseName><simpleValue>NetVolume</simpleValue></baseName>
          <value><simpleValue>0</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Optional type NetVolume 50" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCVOLUMEMEASURE" cardinality="optional">
          <propertySet><simpleValue>Qto_WallBaseQuantities</simpleValue></propertySet>
          <baseName><simpleValue>NetVolume</simpleValue></baseName>
          <value><simpleValue>50</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Inherited absent Height 3" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLENGTHMEASURE">
          <propertySet><simpleValue>Qto_WallBaseQuantities</simpleValue></propertySet>
          <baseName><simpleValue>Height</simpleValue></baseName>
          <value><simpleValue>3</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`);
      const report = await validateIDS(ids, a, { modelId: 'm', schemaVersion: 'IFC4', entityCount: 1 });
      expect(report.specificationResults.map((r) => r.status)).toEqual(['pass', 'fail', 'pass']);
    });

    it(`predefined lining sets (LiningDepth=120 in ${order} set): shadows type ordinary LiningDepth=100 across both sets and inherits absent Reference (#16136)`, async () => {
      const a = await accessorForIfc(doorLiningModel(order));

      const sets = a.getPropertySets(DOOR).filter((s) => s.name === 'Pset_DoorLiningProperties');
      expect(sets).toHaveLength(2);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'LiningDepth').map((p) => p.value)).toEqual([120]);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'LiningThickness').map((p) => p.value)).toEqual([50]);
      expect(sets.map((s) => s.properties.find((p) => p.name === 'Reference')?.value)).toEqual(['DL-TYPE', 'DL-TYPE']);

      expect(a.getPropertyValue(DOOR, 'Pset_DoorLiningProperties', 'LiningDepth')?.value).toBe(120);
      expect(a.getPropertyValue(DOOR, 'Pset_DoorLiningProperties', 'Reference')?.value).toBe('DL-TYPE');

      expect(checkPropertyFacet(propertyFacet('Pset_DoorLiningProperties', 'Reference', 'DL-TYPE', 'IFCLABEL'), DOOR, a).passed).toBe(true);

      const check120 = checkPropertyFacet(propertyFacet('Pset_DoorLiningProperties', 'LiningDepth', '120', 'IFCPOSITIVELENGTHMEASURE'), DOOR, a);
      expect(check120.passed).toBe(false);
      expect(check120.failure?.type).toBe('PROPERTY_MISSING');

      const check100 = checkPropertyFacet(propertyFacet('Pset_DoorLiningProperties', 'LiningDepth', '100', 'IFCPOSITIVELENGTHMEASURE'), DOOR, a);
      expect(check100.passed).toBe(false);
      expect(check100.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
      expect(check100.failure?.actual).toBe('120');

      const ids = parseIDS(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Same-named predefined lining type shadowing</title></info>
  <specifications>
    <specification name="Optional own LiningDepth 120" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCPOSITIVELENGTHMEASURE" cardinality="optional">
          <propertySet><simpleValue>Pset_DoorLiningProperties</simpleValue></propertySet>
          <baseName><simpleValue>LiningDepth</simpleValue></baseName>
          <value><simpleValue>120</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Optional type LiningDepth 100" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCPOSITIVELENGTHMEASURE" cardinality="optional">
          <propertySet><simpleValue>Pset_DoorLiningProperties</simpleValue></propertySet>
          <baseName><simpleValue>LiningDepth</simpleValue></baseName>
          <value><simpleValue>100</simpleValue></value>
        </property>
      </requirements>
    </specification>
    <specification name="Enumeration 100 or 120 must not pass via leaked type value" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCPOSITIVELENGTHMEASURE">
          <propertySet><simpleValue>Pset_DoorLiningProperties</simpleValue></propertySet>
          <baseName><simpleValue>LiningDepth</simpleValue></baseName>
          <value>
            <xs:restriction base="xs:double">
              <xs:enumeration value="100"/>
              <xs:enumeration value="120"/>
            </xs:restriction>
          </value>
        </property>
      </requirements>
    </specification>
    <specification name="Inherited absent Reference" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCDOOR</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCLABEL">
          <propertySet><simpleValue>Pset_DoorLiningProperties</simpleValue></propertySet>
          <baseName><simpleValue>Reference</simpleValue></baseName>
          <value><simpleValue>DL-TYPE</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`);
      const report = await validateIDS(ids, a, { modelId: 'm', schemaVersion: 'IFC4', entityCount: 1 });
      expect(report.specificationResults.map((r) => r.status)).toEqual(['pass', 'fail', 'fail', 'pass']);
    });
  }

  for (const variant of ['one-ord-two-pre', 'two-ord-one-pre'] as const) {
    it(`cross-kind occurrence sets (${variant}): shadows both ordinary and predefined type defaults without leaking between siblings (#16136)`, async () => {
      const a = await accessorForIfc(doorCrossKindModel(variant));

      const sets = a.getPropertySets(DOOR).filter((s) => s.name === 'Pset_DoorLiningProperties');
      expect(sets).toHaveLength(2);
      expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'LiningDepth').map((p) => p.value)).toEqual([120]);
      expect(sets.map((s) => s.properties.find((p) => p.name === 'Reference')?.value)).toEqual(['DL-TYPE', 'DL-TYPE']);
      expect(sets.map((s) => s.properties.find((p) => p.name === 'ThresholdDepth')?.value)).toEqual([30, 30]);
      if (variant === 'one-ord-two-pre') {
        expect(sets.map((s) => s.properties.find((p) => p.name === 'Tag')?.value)).toEqual(['OCC-ORD', 'OCC-ORD']);
      } else {
        expect(sets.map((s) => s.properties.find((p) => p.name === 'LiningThickness')?.value)).toEqual([50, 50]);
      }

      expect(a.getPropertyValue(DOOR, 'Pset_DoorLiningProperties', 'LiningDepth')?.value).toBe(120);
      expect(checkPropertyFacet(propertyFacet('Pset_DoorLiningProperties', 'Reference', 'DL-TYPE', 'IFCLABEL'), DOOR, a).passed).toBe(true);
      expect(checkPropertyFacet(propertyFacet('Pset_DoorLiningProperties', 'ThresholdDepth', '30', 'IFCPOSITIVELENGTHMEASURE'), DOOR, a).passed).toBe(true);
    });
  }

  it('keeps first type set ahead of a second same-named type set while occurrence shadows both', async () => {
    const a = await accessorForIfc(wallPsetModel('second', true));
    const sets = a.getPropertySets(WALL).filter((s) => s.name === 'Pset_WallCommon');
    expect(sets).toHaveLength(2);
    expect(sets.flatMap((s) => s.properties).filter((p) => p.name === 'FireRating').map((p) => p.value)).toEqual(['90']);
    // First type set defines LoadBearing=true, second defines LoadBearing=false + Compartmentation=true.
    expect(sets.map((s) => s.properties.find((p) => p.name === 'LoadBearing')?.value)).toEqual([true, true]);
    expect(sets.map((s) => s.properties.find((p) => p.name === 'Compartmentation')?.value)).toEqual([true, true]);
    expect(checkPropertyFacet(propertyFacet('Pset_WallCommon', 'LoadBearing', 'true', 'IFCBOOLEAN'), WALL, a).passed).toBe(true);
    expect(checkPropertyFacet(propertyFacet('Pset_WallCommon', 'Compartmentation', 'true', 'IFCBOOLEAN'), WALL, a).passed).toBe(true);
  });

  it('shadows type defaults on server-parsed stores for both same-named property and quantity sets', () => {
    const psetsByEntity = new Map<number, PropertySet[]>([
      [
        WALL,
        [
          { name: 'Pset_WallCommon', globalId: 'p1', properties: [{ name: 'Reference', type: 0, value: 'W1' }] },
          { name: 'Pset_WallCommon', globalId: 'p2', properties: [{ name: 'FireRating', type: 0, value: '90' }] },
        ] as unknown as PropertySet[],
      ],
      [
        TYPE,
        [
          {
            name: 'Pset_WallCommon',
            globalId: 'pt',
            properties: [
              { name: 'FireRating', type: 0, value: '60' },
              { name: 'LoadBearing', type: 3, value: true },
            ],
          },
        ] as unknown as PropertySet[],
      ],
    ]);
    const qsetsByEntity = new Map([
      [
        WALL,
        [
          { name: 'Qto_WallBaseQuantities', globalId: 'q1', quantities: [{ name: 'Length', type: QuantityType.Length, value: 5 }] },
          { name: 'Qto_WallBaseQuantities', globalId: 'q2', quantities: [{ name: 'NetVolume', type: QuantityType.Volume, value: 0 }] },
        ],
      ],
      [
        TYPE,
        [
          {
            name: 'Qto_WallBaseQuantities',
            globalId: 'qt',
            quantities: [
              { name: 'NetVolume', type: QuantityType.Volume, value: 50 },
              { name: 'Height', type: QuantityType.Length, value: 3 },
            ],
          },
        ],
      ],
    ]);
    const store = {
      schemaVersion: 'IFC4',
      source: new Uint8Array(),
      entities: {
        getTypeName: (id: number) => (id === TYPE ? 'IfcWallType' : 'IfcWall'),
        getByType: () => [WALL],
        getName: () => undefined,
        getGlobalId: () => undefined,
        getDescription: () => undefined,
        getObjectType: () => undefined,
      },
      entityIndex: { byId: new Map(), byType: new Map() },
      relationships: {
        getRelated: (id: number, relType: RelationshipType, dir: 'forward' | 'inverse') =>
          dir === 'inverse' && id === WALL && relType === RelationshipType.DefinesByType ? [TYPE] : [],
      },
      properties: { getForEntity: (id: number) => psetsByEntity.get(id) ?? [] },
      quantities: { getForEntity: (id: number) => qsetsByEntity.get(id) ?? [] },
    } as unknown as IfcDataStore;

    const a = createDataAccessor(store);
    const wallPsets = a.getPropertySets(WALL).filter((s) => s.name === 'Pset_WallCommon');
    expect(wallPsets).toHaveLength(2);
    expect(wallPsets.flatMap((s) => s.properties).filter((p) => p.name === 'FireRating').map((p) => p.value)).toEqual(['90']);
    expect(a.getPropertyValue(WALL, 'Pset_WallCommon', 'FireRating')?.value).toBe('90');
    expect(checkPropertyFacet(propertyFacet('Pset_WallCommon', 'LoadBearing', 'true', 'IFCBOOLEAN'), WALL, a).passed).toBe(true);

    const wallQsets = a.getPropertySets(WALL).filter((s) => s.name === 'Qto_WallBaseQuantities');
    expect(wallQsets).toHaveLength(2);
    expect(wallQsets.flatMap((s) => s.properties).filter((p) => p.name === 'NetVolume').map((p) => p.value)).toEqual([0]);
    expect(a.getPropertyValue(WALL, 'Qto_WallBaseQuantities', 'NetVolume')?.value).toBe(0);
    expect(checkPropertyFacet(propertyFacet('Qto_WallBaseQuantities', 'Height', '3', 'IFCLENGTHMEASURE'), WALL, a).passed).toBe(true);
  });
});
