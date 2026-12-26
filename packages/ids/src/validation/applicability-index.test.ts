/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Broadphase applicability narrowing tests:
 *  - Work-count regression tests (fail on main without broadphase, pass with it)
 *  - Differential equivalence tests (narrowed vs unnarrowed full-scan oracle)
 *    preserving identical verdicts, failure details, and exact entityResults order.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import {
  EntityTableBuilder,
  PropertyTableBuilder,
  PropertyValueType,
  QuantityTableBuilder,
  QuantityType,
  RelationshipGraphBuilder,
  RelationshipType,
  StringTable,
} from '@ifc-lite/data';
import { parseIDS } from '../parser/xml-parser.js';
import { validateIDS } from './validator.js';
import {
  createDataAccessor,
  type EntityVisibilityView,
  type PropertyOverride,
} from '../bridge/data-accessor.js';
import type { IFCDataAccessor, IDSValidationReport } from '../types.js';

/** Strip optional broadphase methods so validateIDS runs the full-scan baseline. */
function withoutBroadphase(accessor: IFCDataAccessor): IFCDataAccessor {
  return {
    getEntityType: (id) => accessor.getEntityType(id),
    getEntityName: (id) => accessor.getEntityName(id),
    getGlobalId: (id) => accessor.getGlobalId(id),
    getDescription: (id) => accessor.getDescription(id),
    getObjectType: (id) => accessor.getObjectType(id),
    getPredefinedTypeRaw: accessor.getPredefinedTypeRaw?.bind(accessor),
    getAttributeNames: accessor.getAttributeNames?.bind(accessor),
    isEntityReferenceAttribute: accessor.isEntityReferenceAttribute?.bind(accessor),
    getAttributeXsdTypes: accessor.getAttributeXsdTypes?.bind(accessor),
    getSchemaVersion: accessor.getSchemaVersion?.bind(accessor),
    getTypeEntityType: accessor.getTypeEntityType?.bind(accessor),
    getEntitiesByType: (t) => accessor.getEntitiesByType(t),
    getAllEntityIds: () => accessor.getAllEntityIds(),
    getPropertyValue: (id, p, k) => accessor.getPropertyValue(id, p, k),
    getPropertySets: (id) => accessor.getPropertySets(id),
    getClassifications: (id) => accessor.getClassifications(id),
    getMaterials: (id) => accessor.getMaterials(id),
    getParent: (id, r) => accessor.getParent(id, r),
    getAncestors: accessor.getAncestors?.bind(accessor),
    getAttribute: (id, a) => accessor.getAttribute(id, a),
  };
}

/** Normalize timestamp while preserving exact specificationResults and entityResults order. */
function normalizeReport(report: IDSValidationReport): unknown {
  return {
    ...report,
    timestamp: 0,
  };
}

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, {
    disableWorkerScan: true,
  });
}

function wrapStep(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3_ADD2', body: string): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('test.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function makeIdsDoc(specsXml: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">',
    '<info><title>Broadphase Test</title></info>',
    `<specifications>${specsXml}</specifications>`,
    '</ids>',
  ].join('\n');
}

/** Build a large-population IFC4 model where only 5 walls have partOf/props/class/mat,
 *  alongside `fillerPoints` unrelated IfcCartesianPoint entities. */
function buildWorkCountModel(fillerPoints: number): string {
  const lines: string[] = [
    "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
    "#2=IFCSITE('0000000000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
    "#3=IFCBUILDING('0000000000000000000003',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);",
    "#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
    "#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));",
    "#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));",
    "#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));",
    "#10=IFCWALL('0000000000000000000010',$,'W1',$,$,$,$,$,.STANDARD.);",
    "#11=IFCWALL('0000000000000000000011',$,'W2',$,$,$,$,$,.STANDARD.);",
    "#12=IFCWALL('0000000000000000000012',$,'W3',$,$,$,$,$,.STANDARD.);",
    "#13=IFCWALL('0000000000000000000013',$,'W4',$,$,$,$,$,.STANDARD.);",
    "#14=IFCWALL('0000000000000000000014',$,'W5',$,$,$,$,$,.STANDARD.);",
    "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000020',$,$,$,(#10,#11,#12,#13,#14),#4);",
    "#30=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI90'),$);",
    "#31=IFCPROPERTYSET('0000000000000000000031',$,'Pset_WallCommon',$,(#30));",
    "#32=IFCRELDEFINESBYPROPERTIES('0000000000000000000032',$,$,$,(#10,#11,#12,#13,#14),#31);",
    "#40=IFCCLASSIFICATION('Src','1.0',$,'Uniclass',$,$,$);",
    "#41=IFCCLASSIFICATIONREFERENCE($,'Ss_25_10','Walls',#40,$,$);",
    "#42=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000042',$,$,$,(#10,#11,#12,#13,#14),#41);",
    "#50=IFCMATERIAL('Concrete',$,'Structural');",
    "#51=IFCRELASSOCIATESMATERIAL('0000000000000000000051',$,$,$,(#10,#11,#12,#13,#14),#50);",
  ];
  for (let i = 0; i < fillerPoints; i++) {
    lines.push(`#${1000 + i}=IFCCARTESIANPOINT((${i}.,0.,0.));`);
  }
  return wrapStep('IFC4', lines.join('\n'));
}

/** Rich IFC4 model exercising every matching mechanism in a single file. */
function buildRichIfc4Model(): string {
  return wrapStep(
    'IFC4',
    [
      // Spatial hierarchy + group + nesting + void/fill + cycle
      "#1=IFCPROJECT('0000000000000000000101',$,'Proj',$,$,$,$,$,$);",
      "#2=IFCSITE('0000000000000000000102',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
      "#3=IFCBUILDING('0000000000000000000103',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#4=IFCBUILDINGSTOREY('0000000000000000000104',$,'Storey 1',$,$,$,$,$,.ELEMENT.,0.);",
      "#5=IFCRELAGGREGATES('0000000000000000000105',$,$,$,#1,(#2));",
      "#6=IFCRELAGGREGATES('0000000000000000000106',$,$,$,#2,(#3));",
      "#7=IFCRELAGGREGATES('0000000000000000000107',$,$,$,#3,(#4));",
      // Curtain wall -> mullion (aggregate) + wall -> opening (void) -> window (fill) + nested assembly
      "#10=IFCWALL('0000000000000000000110',$,'WallDirect',$,$,$,$,$,.STANDARD.);",
      "#11=IFCWALL('0000000000000000000111',$,'WallTyped',$,$,$,$,$,.STANDARD.);",
      "#12=IFCOPENINGELEMENT('0000000000000000000112',$,'Opening1',$,$,$,$,$,.OPENING.);",
      "#13=IFCWINDOW('0000000000000000000113',$,'Window1',$,$,$,$,$,1.2,1.5,.WINDOW.,$,$);",
      "#14=IFCDOOR('0000000000000000000114',$,'Door1',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);",
      "#15=IFCCURTAINWALL('0000000000000000000115',$,'CW1',$,$,$,$,$,$);",
      "#16=IFCMEMBER('0000000000000000000116',$,'Mullion1',$,$,$,$,$,.MULLION.);",
      "#17=IFCBUILDINGELEMENTPROXY('0000000000000000000117',$,'NestedChild',$,$,$,$,$,$);",
      "#18=IFCGROUP('0000000000000000000118',$,'FireZoneA',$,$);",
      "#19=IFCSLAB('0000000000000000000119',$,'SlabConstituent',$,$,$,$,$,.FLOOR.);",
      "#20=IFCBEAM('0000000000000000000120',$,'BeamProfile',$,$,$,$,$,.BEAM.);",
      "#21=IFCCOLUMN('0000000000000000000121',$,'ColList',$,$,$,$,$,.COLUMN.);",
      // Cycle pair in IfcRelAggregates (must not loop or drop)
      "#22=IFCBUILDINGELEMENTPROXY('0000000000000000000122',$,'CycleA',$,$,$,$,$,$);",
      "#23=IFCBUILDINGELEMENTPROXY('0000000000000000000123',$,'CycleB',$,$,$,$,$,$);",
      "#24=IFCRELAGGREGATES('0000000000000000000124',$,$,$,#22,(#23));",
      "#25=IFCRELAGGREGATES('0000000000000000000125',$,$,$,#23,(#22));",
      // Relationships: containment, aggregate, nest, group, void, fill, duplicate rel
      "#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000130',$,$,$,(#10,#11,#14,#15,#19,#20,#21),#4);",
      "#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000131',$,$,$,(#10),#4);",
      "#32=IFCRELAGGREGATES('0000000000000000000132',$,$,$,#15,(#16));",
      "#33=IFCRELNESTS('0000000000000000000133',$,$,$,#10,(#17));",
      "#34=IFCRELASSIGNSTOGROUP('0000000000000000000134',$,$,$,(#10,#14),$,#18);",
      "#35=IFCRELVOIDSELEMENT('0000000000000000000135',$,$,$,#10,#12);",
      "#36=IFCRELFILLSELEMENT('0000000000000000000136',$,$,$,#12,#13);",
      // Type objects with own HasPropertySets, Qto, predefined sets, classifications, materials
      "#40=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);",
      "#41=IFCPROPERTYSET('0000000000000000000141',$,'Pset_WallCommon',$,(#40));",
      "#42=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);",
      "#43=IFCPROPERTYSET('0000000000000000000143',$,'Pset_WallCommon',$,(#42));",
      "#44=IFCQUANTITYAREA('NetSideArea',$,$,12.5,$);",
      "#45=IFCELEMENTQUANTITY('0000000000000000000145',$,'Qto_WallBaseQuantities',$,$,(#44));",
      "#46=IFCQUANTITYVOLUME('NetVolume',$,$,3.2,$);",
      "#47=IFCELEMENTQUANTITY('0000000000000000000147',$,'Qto_WallBaseQuantities',$,$,(#46));",
      "#48=IFCDOORLININGPROPERTIES('0000000000000000000148',$,'Pset_DoorLining',$,0.05,0.04,$,$,$,$,$,$,$,$,$,$,$);",
      "#49=IFCWINDOWLININGPROPERTIES('0000000000000000000149',$,'Pset_WindowLining',$,0.06,0.05,$,$,$,$,$,$,$,$,$,$);",
      "#50=IFCWALLTYPE('0000000000000000000150',$,'WallTypeA',$,$,(#43,#47),$,$,$,.STANDARD.);",
      "#51=IFCDOORTYPE('0000000000000000000151',$,'DoorTypeA',$,$,(#48),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);",
      "#52=IFCRELDEFINESBYTYPE('0000000000000000000152',$,$,$,(#11),#50);",
      "#53=IFCRELDEFINESBYTYPE('0000000000000000000153',$,$,$,(#14),#51);",
      "#54=IFCRELDEFINESBYPROPERTIES('0000000000000000000154',$,$,$,(#10),#41);",
      "#55=IFCRELDEFINESBYPROPERTIES('0000000000000000000155',$,$,$,(#10),#45);",
      "#56=IFCRELDEFINESBYPROPERTIES('0000000000000000000156',$,$,$,(#13),#49);",
      // Classifications: direct, type-inherited, parent reference chain, and IfcExternalReferenceRelationship
      "#60=IFCCLASSIFICATION('NBS','2015',$,'Uniclass 2015',$,$,$);",
      "#61=IFCCLASSIFICATIONREFERENCE($,'EF_25','WallsAndBarriers',#60,$,$);",
      "#62=IFCCLASSIFICATIONREFERENCE($,'EF_25_10','Walls',#61,$,$);",
      "#63=IFCCLASSIFICATIONREFERENCE($,'Pr_30_59','Doors',#60,$,$);",
      "#64=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000164',$,$,$,(#10),#62);",
      "#65=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000165',$,$,$,(#50),#62);",
      // Materials: single, layer set + usage, constituent set, profile set + usage, material list, material props, external ref rel
      "#70=IFCMATERIAL('Concrete',$,'Masonry');",
      "#71=IFCMATERIAL('Steel',$,'Metal');",
      "#72=IFCMATERIAL('Timber',$,'Wood');",
      "#73=IFCMATERIALLAYER(#70,0.2,.F.,'Core',$,'Structural',1);",
      "#74=IFCMATERIALLAYERSET((#73),'WallLayerSet',$);",
      "#75=IFCMATERIALLAYERSETUSAGE(#74,.AXIS2.,.POSITIVE.,0.,$);",
      "#76=IFCMATERIALCONSTITUENT('SlabCore',$,#70,0.9,'Structural');",
      "#77=IFCMATERIALCONSTITUENTSET('SlabConstituentSet',$,(#76));",
      "#78=IFCRECTANGLEPROFILEDEF(.AREA.,'Rect',$,0.2,0.4);",
      "#79=IFCMATERIALPROFILE('BeamSteel',$,#71,#78,1,'Structural');",
      "#80=IFCMATERIALPROFILESET('BeamProfileSet',$,(#79),$);",
      "#81=IFCMATERIALPROFILESETUSAGE(#80,5,$);",
      "#82=IFCMATERIALLIST((#72));",
      "#83=IFCRELASSOCIATESMATERIAL('0000000000000000000183',$,$,$,(#10),#75);",
      "#84=IFCRELASSOCIATESMATERIAL('0000000000000000000184',$,$,$,(#50),#70);",
      "#85=IFCRELASSOCIATESMATERIAL('0000000000000000000185',$,$,$,(#19),#77);",
      "#86=IFCRELASSOCIATESMATERIAL('0000000000000000000186',$,$,$,(#20),#81);",
      "#87=IFCRELASSOCIATESMATERIAL('0000000000000000000187',$,$,$,(#21),#82);",
      // Material own properties (IfcMaterialProperties)
      "#88=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCREAL(2400.),$);",
      "#89=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#88),#70);",
      // External reference relationship classifying non-rooted resource (#70 IfcMaterial, #78 IfcRectangleProfileDef)
      "#90=IFCEXTERNALREFERENCERELATIONSHIP('MatClass',$,#63,(#70,#78));",
      // Dangling relationship reference (#9999 does not exist)
      "#91=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000191',$,$,$,(#9999),#4);",
      // Unrelated geometry atoms
      "#200=IFCCARTESIANPOINT((0.,0.,0.));",
      "#201=IFCDIRECTION((0.,0.,1.));",
    ].join('\n'),
  );
}

describe('IDS applicability broadphase — work-count regressions', () => {
  it('partOf-only spec confirms only entities with the relation, not all entities', async () => {
    const store = await parseStep(buildWorkCountModel(2000));
    const base = createDataAccessor(store);
    let getAncestorsCalls = 0;
    const counting: IFCDataAccessor = {
      ...base,
      getAncestors: base.getAncestors
        ? (id, rel) => {
            getAncestorsCalls++;
            return base.getAncestors!(id, rel);
          }
        : undefined,
    };

    const doc = parseIDS(
      makeIdsDoc(`
        <specification name="PartOfOnly" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
              <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
            </partOf>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );

    const report = await validateIDS(doc, counting, {
      modelId: 'm1',
      schemaVersion: 'IFC4',
      entityCount: store.entityCount,
    });

    expect(report.specificationResults[0].applicableCount).toBe(5);
    expect(report.specificationResults[0].status).toBe('pass');
    // Without broadphase this scans all ~2020 entities. With broadphase it only
    // checks the 5 entities carrying an inverse ContainsElements edge.
    expect(getAncestorsCalls).toBeLessThanOrEqual(20);
  });

  it('classification-only, material-only, and property-only specs avoid scanning unrelated entities', async () => {
    const store = await parseStep(buildWorkCountModel(2000));
    const base = createDataAccessor(store);
    let classCalls = 0;
    let matCalls = 0;
    let propCalls = 0;
    const counting: IFCDataAccessor = {
      ...base,
      getClassifications: (id) => {
        classCalls++;
        return base.getClassifications(id);
      },
      getMaterials: (id) => {
        matCalls++;
        return base.getMaterials(id);
      },
      getPropertySets: (id) => {
        propCalls++;
        return base.getPropertySets(id);
      },
    };

    const doc = parseIDS(
      makeIdsDoc(`
        <specification name="ClassOnly" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <classification>
              <system><simpleValue>Uniclass</simpleValue></system>
              <value><simpleValue>Ss_25_10</simpleValue></value>
            </classification>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="MatOnly" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <material><value><simpleValue>Concrete</simpleValue></value></material>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="PropOnly" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
              <baseName><simpleValue>FireRating</simpleValue></baseName>
              <value><simpleValue>REI90</simpleValue></value>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );

    const report = await validateIDS(doc, counting, {
      modelId: 'm1',
      schemaVersion: 'IFC4',
      entityCount: store.entityCount,
    });

    expect(report.specificationResults.map((r) => r.applicableCount)).toEqual([5, 5, 5]);
    expect(classCalls).toBeLessThanOrEqual(20);
    expect(matCalls).toBeLessThanOrEqual(20);
    expect(propCalls).toBeLessThanOrEqual(20);
  });

  it('builds no list over the whole file for a spec that names an entity type', async () => {
    const store = await parseStep(buildWorkCountModel(20));
    const base = createDataAccessor(store);
    let lists = 0;
    const counted = <A extends unknown[], R>(list: ((...args: A) => R) | undefined) =>
      list && ((...args: A): R => { lists++; return list(...args); });
    const counting: IFCDataAccessor = {
      ...base,
      getEntitiesWithProperties: counted(base.getEntitiesWithProperties),
      getEntitiesWithMaterials: counted(base.getEntitiesWithMaterials),
    };
    const spec = (facets: string) => makeIdsDoc(`
      <specification name="S" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          ${facets}
          <property>
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
          <material><value><simpleValue>Concrete</simpleValue></value></material>
        </applicability>
        <requirements/>
      </specification>
    `);
    const run = async (facets: string) => {
      lists = 0;
      const report = await validateIDS(parseIDS(spec(facets)), counting, { modelId: 'm1', schemaVersion: 'IFC4', entityCount: store.entityCount });
      return [report.specificationResults[0].applicableCount, lists];
    };
    const [walls] = await run('<entity><name><simpleValue>IFCWALL</simpleValue></name></entity>');
    expect(lists).toBe(0);
    expect(await run('')).toEqual([walls, 2]);
    expect(walls).toBeGreaterThan(0);
  });
});

describe('IDS applicability broadphase — differential parity & order preservation', () => {
  it('matches unnarrowed baseline across direct, type-inherited, type-own, predefined pset, Qto, materials, classifications, external ref rel, all partOf relations, and cardinalities', async () => {
    const store = await parseStep(buildRichIfc4Model());
    const idsXml = makeIdsDoc(`
      <!-- Direct + type-inherited + type-own property -->
      <specification name="PropDirectAndType" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>IsExternal</simpleValue></baseName>
          </property>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Predefined property sets on door type + window occurrence -->
      <specification name="PredefinedDoorLining" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Pset_DoorLining</simpleValue></propertySet>
            <baseName><simpleValue>LiningDepth</simpleValue></baseName>
          </property>
        </applicability>
        <requirements>
          <attribute cardinality="optional"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PredefinedWindowLining" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Pset_WindowLining</simpleValue></propertySet>
            <baseName><simpleValue>LiningDepth</simpleValue></baseName>
          </property>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Quantities direct + type-inherited + type-own -->
      <specification name="Quantities" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Qto_WallBaseQuantities</simpleValue></propertySet>
            <baseName><xs:restriction base="xs:string"><xs:pattern value="Net.*"/></xs:restriction></baseName>
          </property>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Material-owned property set on IfcMaterial -->
      <specification name="MaterialOwnProp" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Pset_MaterialCommon</simpleValue></propertySet>
            <baseName><simpleValue>MassDensity</simpleValue></baseName>
          </property>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Classification parent reference chain (direct + type + type object) -->
      <specification name="ClassParentChain" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <classification>
            <system><simpleValue>Uniclass 2015</simpleValue></system>
            <value><simpleValue>EF_25</simpleValue></value>
          </classification>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Classification via IfcExternalReferenceRelationship (IfcMaterial + IfcRectangleProfileDef) -->
      <specification name="ClassExternalRef" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <classification>
            <system><simpleValue>Uniclass 2015</simpleValue></system>
            <value><simpleValue>Pr_30_59</simpleValue></value>
          </classification>
        </applicability>
        <requirements>
          <attribute cardinality="optional"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Materials: layer set usage, type-inherited, constituent set, profile set usage, material list -->
      <specification name="MatConcrete" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <material><value><simpleValue>Concrete</simpleValue></value></material>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="MatSteelProfile" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <material><value><simpleValue>Steel</simpleValue></value></material>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="MatTimberList" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <material><value><simpleValue>Timber</simpleValue></value></material>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- PartOf: all relations + indirect/nested + void/fill + anyRelation -->
      <specification name="PartOfContained" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PartOfAggregatesTransitive" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELAGGREGATES">
            <entity><name><simpleValue>IFCPROJECT</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PartOfNests" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELNESTS">
            <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PartOfGroup" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELASSIGNSTOGROUP">
            <entity><name><simpleValue>IFCGROUP</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PartOfVoidFill" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELVOIDSELEMENT IFCRELFILLSELEMENT">
            <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="PartOfAnyRelationMixedChain" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf>
            <entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <!-- Prohibited specification (maxOccurs=0) and prohibited requirement -->
      <specification name="ProhibitedPartOfSpec" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="0">
          <partOf relation="IFCRELNESTS">
            <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements />
      </specification>
      <specification name="ProhibitedReqOnMat" ifcVersion="IFC4">
        <applicability minOccurs="1" maxOccurs="unbounded">
          <material><value><simpleValue>Concrete</simpleValue></value></material>
        </applicability>
        <requirements>
          <property cardinality="prohibited">
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
        </requirements>
      </specification>
      <!-- Multi-facet combinations (with and without entity enumeration order) -->
      <specification name="MultiNonEntity" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
          <material><value><simpleValue>Concrete</simpleValue></value></material>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
      <specification name="MultiEntityEnumOrder" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <entity>
            <name>
              <xs:restriction base="xs:string">
                <xs:enumeration value="IFCSLAB"/>
                <xs:enumeration value="IFCWALL"/>
              </xs:restriction>
            </name>
          </entity>
          <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
        </applicability>
        <requirements>
          <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
        </requirements>
      </specification>
    `);

    const doc = parseIDS(idsXml);
    const info = { modelId: 'rich', schemaVersion: 'IFC4', entityCount: store.entityCount };
    const narrowed = await validateIDS(doc, createDataAccessor(store), info);
    const baseline = await validateIDS(doc, withoutBroadphase(createDataAccessor(store)), info);

    expect(normalizeReport(narrowed)).toEqual(normalizeReport(baseline));
    // Non-vacuous check: ensure every category actually matched entities
    const counts = Object.fromEntries(
      narrowed.specificationResults.map((r) => [r.specification.name, r.applicableCount]),
    );
    expect(counts.PropDirectAndType).toBe(2); // #11 (via type) + #50 (type itself)
    expect(counts.PredefinedDoorLining).toBe(2); // #14 (via type) + #51 (type itself)
    expect(counts.PredefinedWindowLining).toBe(1); // #13
    expect(counts.Quantities).toBe(3); // #10, #11, #50
    expect(counts.MaterialOwnProp).toBe(1); // #70 IfcMaterial
    expect(counts.ClassParentChain).toBe(3); // #10, #11, #50
    expect(counts.ClassExternalRef).toBe(2); // #70 IfcMaterial + #78 IfcRectangleProfileDef
    expect(counts.MatConcrete).toBe(4); // #10, #11, #19, #50
    expect(counts.MatSteelProfile).toBe(1); // #20
    expect(counts.MatTimberList).toBe(1); // #21
    expect(counts.PartOfContained).toBe(7);
    expect(counts.PartOfAggregatesTransitive).toBe(3); // #2, #3, #4
    expect(counts.PartOfNests).toBe(1); // #17
    expect(counts.PartOfGroup).toBe(2); // #10, #14
    expect(counts.PartOfVoidFill).toBe(2); // #12 opening + #13 window
    expect(counts.PartOfAnyRelationMixedChain).toBeGreaterThanOrEqual(11); // includes mullion, opening, window, nested child
    expect(counts.ProhibitedPartOfSpec).toBe(1);
    expect(counts.MultiEntityEnumOrder).toBe(3);
    // Exact entity enumeration order preserved (IFCSLAB #19 before IFCWALL #10, #11)
    const enumResult = narrowed.specificationResults.find((r) => r.specification.name === 'MultiEntityEnumOrder')!;
    expect(enumResult.entityResults.map((e) => e.expressId)).toEqual([19, 10, 11]);
  });

  it('handles unsaved property overlays, tombstones, added entities, and retypes identically to full scan', async () => {
    const store = await parseStep(buildRichIfc4Model());
    // Add property to #200 (previously property-less) and #900 (overlay-created wall),
    // tombstone #10, retype #11, and add an overlay IfcExternalReferenceRelationship targeting #900.
    const overrides = new Map<number, PropertyOverride[]>([
      [200, [{ psetName: 'Pset_Added', propName: 'TagCode', value: 'ADDED_200' }]],
      [900, [{ psetName: 'Pset_Added', propName: 'TagCode', value: 'ADDED_900' }]],
    ]);
    const visibility: EntityVisibilityView = {
      isDeleted: (id) => id === 10,
      getNewEntities: () => [
        { expressId: 900, type: 'IfcWall', attributes: ['0000000000000000000900', '$', 'NewWall'] },
        { expressId: 901, type: 'IfcExternalReferenceRelationship', attributes: ['AddedExt', '$', '#63', ['#900']] },
      ],
      getTypeMutations: () => new Map([[11, { newType: 'IfcSlab' }]]),
    };

    const doc = parseIDS(
      makeIdsDoc(`
        <specification name="OverlayProp" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_Added</simpleValue></propertySet>
              <baseName><simpleValue>TagCode</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <property cardinality="required">
              <propertySet><simpleValue>Pset_Added</simpleValue></propertySet>
              <baseName><simpleValue>TagCode</simpleValue></baseName>
            </property>
          </requirements>
        </specification>
        <specification name="OverlayExtClass" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <classification>
              <system><simpleValue>Uniclass 2015</simpleValue></system>
              <value><simpleValue>Pr_30_59</simpleValue></value>
            </classification>
          </applicability>
          <requirements>
            <attribute cardinality="optional"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="TombstonePartOf" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
              <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
            </partOf>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );

    const info = { modelId: 'overlay', schemaVersion: 'IFC4', entityCount: store.entityCount };
    const acc = createDataAccessor(store, (id) => overrides.get(id), visibility);
    const narrowed = await validateIDS(doc, acc, info);
    const baseline = await validateIDS(doc, withoutBroadphase(acc), info);

    expect(normalizeReport(narrowed)).toEqual(normalizeReport(baseline));
    // #200 and #900 both found via property overlay
    expect(narrowed.specificationResults[0].entityResults.map((e) => e.expressId)).toEqual([200, 900]);
    // #900 found via added IfcExternalReferenceRelationship
    expect(narrowed.specificationResults[1].entityResults.map((e) => e.expressId)).toContain(900);
    // #10 tombstoned, #11 retyped but still in original source order
    expect(narrowed.specificationResults[2].entityResults.map((e) => e.expressId)).not.toContain(10);
    expect(narrowed.specificationResults[2].entityResults.map((e) => e.expressId)).toContain(11);
  });

  it('matches unnarrowed baseline on IFC2X3 (IfcDoorStyle + IfcExtendedMaterialProperties) and IFC4X3', async () => {
    const ifc2x3 = await parseStep(
      wrapStep(
        'IFC2X3',
        [
          "#1=IFCPROJECT('0000000000000000000201',$,'Proj2x3',$,$,$,$,$,$);",
          "#2=IFCBUILDINGSTOREY('0000000000000000000202',$,'L1',$,$,$,$,$,.ELEMENT.,0.);",
          "#3=IFCDOOR('0000000000000000000203',$,'D1',$,$,$,$,$,2.1,0.9);",
          "#4=IFCDOORLININGPROPERTIES('0000000000000000000204',$,'Pset_DoorLining',$,0.05,0.04,$,$,$,$,$,$,$);",
          "#5=IFCDOORSTYLE('0000000000000000000205',$,'DoorStyle1',$,$,(#4),$,$,.SINGLE_SWING_LEFT.,.NOTDEFINED.,.F.,.F.);",
          "#6=IFCRELDEFINESBYTYPE('0000000000000000000206',$,$,$,(#3),#5);",
          "#7=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000207',$,$,$,(#3),#2);",
          "#8=IFCMATERIAL('Brick');",
          "#9=IFCPROPERTYSINGLEVALUE('ThermalConductivity',$,IFCREAL(0.7),$);",
          "#10=IFCEXTENDEDMATERIALPROPERTIES(#8,(#9),$,'Pset_Mat2x3');",
          "#11=IFCRELASSOCIATESMATERIAL('0000000000000000000211',$,$,$,(#5),#8);",
        ].join('\n'),
      ),
    );
    const doc2x3 = parseIDS(
      makeIdsDoc(`
        <specification name="DoorStylePredefined" ifcVersion="IFC2X3">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_DoorLining</simpleValue></propertySet>
              <baseName><simpleValue>LiningDepth</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="ExtMatProp" ifcVersion="IFC2X3">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_Mat2x3</simpleValue></propertySet>
              <baseName><simpleValue>ThermalConductivity</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="TypeMat2x3" ifcVersion="IFC2X3">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <material><value><simpleValue>Brick</simpleValue></value></material>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );
    const info2x3 = { modelId: 'm2x3', schemaVersion: 'IFC2X3', entityCount: ifc2x3.entityCount };
    const n2x3 = await validateIDS(doc2x3, createDataAccessor(ifc2x3), info2x3);
    const b2x3 = await validateIDS(doc2x3, withoutBroadphase(createDataAccessor(ifc2x3)), info2x3);
    expect(normalizeReport(n2x3)).toEqual(normalizeReport(b2x3));
    expect(n2x3.specificationResults.map((r) => r.applicableCount)).toEqual([2, 1, 2]);

    const ifc4x3 = await parseStep(
      wrapStep(
        'IFC4X3_ADD2',
        [
          "#1=IFCPROJECT('0000000000000000000301',$,'Proj4x3',$,$,$,$,$,$);",
          "#2=IFCROAD('0000000000000000000302',$,'MainRoad',$,$,$,$,$,.ELEMENT.,$);",
          "#3=IFCRELAGGREGATES('0000000000000000000303',$,$,$,#1,(#2));",
          "#4=IFCPAVEMENT('0000000000000000000304',$,'AsphaltDeck',$,$,$,$,$,.FLEXIBLE.);",
          "#5=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000305',$,$,$,(#4),#2);",
          "#6=IFCMATERIAL('Asphalt',$,'Bituminous');",
          "#7=IFCRELASSOCIATESMATERIAL('0000000000000000000307',$,$,$,(#4),#6);",
          "#8=IFCPROPERTYSINGLEVALUE('SurfaceClass',$,IFCLABEL('A1'),$);",
          "#9=IFCPROPERTYSET('0000000000000000000309',$,'Pset_PavementCommon',$,(#8));",
          "#10=IFCRELDEFINESBYPROPERTIES('0000000000000000000310',$,$,$,(#4),#9);",
        ].join('\n'),
      ),
    );
    const doc4x3 = parseIDS(
      makeIdsDoc(`
        <specification name="RoadPartOf" ifcVersion="IFC4X3_ADD2">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
              <entity><name><simpleValue>IFCROAD</simpleValue></name></entity>
            </partOf>
          </applicability>
          <requirements>
            <material cardinality="required"><value><simpleValue>Asphalt</simpleValue></value></material>
          </requirements>
        </specification>
        <specification name="RoadProp" ifcVersion="IFC4X3_ADD2">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_PavementCommon</simpleValue></propertySet>
              <baseName><simpleValue>SurfaceClass</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );
    const info4x3 = { modelId: 'm4x3', schemaVersion: 'IFC4X3_ADD2', entityCount: ifc4x3.entityCount };
    const n4x3 = await validateIDS(doc4x3, createDataAccessor(ifc4x3), info4x3);
    const b4x3 = await validateIDS(doc4x3, withoutBroadphase(createDataAccessor(ifc4x3)), info4x3);
    expect(normalizeReport(n4x3)).toEqual(normalizeReport(b4x3));
    expect(n4x3.specificationResults.map((r) => r.applicableCount)).toEqual([1, 1]);
  });

  it('matches unnarrowed baseline on tabular IFCX (IFC5) store', async () => {
    const strings = new StringTable();
    const entBuilder = new EntityTableBuilder(4, strings);
    entBuilder.add(1, 'IfcBuildingStorey', 'g1', 'Level 1', '', '', false, false);
    entBuilder.add(2, 'IfcWallType', 'g2', 'WT1', '', '', false, true);
    entBuilder.add(3, 'IfcWall', 'g3', 'Wall1', '', '', true, false);
    entBuilder.add(4, 'IfcWall', 'g4', 'Wall2', '', '', true, false);
    const entities = entBuilder.build();

    const propBuilder = new PropertyTableBuilder(strings);
    propBuilder.add({ entityId: 2, psetName: 'Pset_WallCommon', psetGlobalId: 'pg1', propName: 'FireRating', propType: PropertyValueType.Label, value: 'REI90' });
    const properties = propBuilder.build();

    const quantBuilder = new QuantityTableBuilder(strings);
    quantBuilder.add({ entityId: 4, qsetName: 'Qto_WallBaseQuantities', quantityName: 'NetVolume', quantityType: QuantityType.Volume, value: 4.5 });
    const quantities = quantBuilder.build();

    const relBuilder = new RelationshipGraphBuilder();
    relBuilder.addEdge(1, 3, RelationshipType.ContainsElements, 100);
    relBuilder.addEdge(1, 4, RelationshipType.ContainsElements, 101);
    relBuilder.addEdge(2, 3, RelationshipType.DefinesByType, 102);

    const ifcxStore: IfcDataStore = {
      sourceKind: 'tabular',
      schemaVersion: 'IFC5',
      source: new Uint8Array(0),
      entityCount: 4,
      strings,
      entities,
      properties,
      quantities,
      relationships: relBuilder.build(),
      entityIndex: { byId: new Map(), byType: new Map() },
    } as unknown as IfcDataStore;

    const doc = parseIDS(
      makeIdsDoc(`
        <specification name="IfcxPartOf" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
              <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
            </partOf>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="IfcxInheritedProp" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
              <baseName><simpleValue>FireRating</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
        <specification name="IfcxQuantity" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Qto_WallBaseQuantities</simpleValue></propertySet>
              <baseName><simpleValue>NetVolume</simpleValue></baseName>
            </property>
          </applicability>
          <requirements>
            <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
          </requirements>
        </specification>
      `),
    );

    const info = { modelId: 'ifcx', schemaVersion: 'IFC5', entityCount: 4 };
    const narrowed = await validateIDS(doc, createDataAccessor(ifcxStore), info);
    const baseline = await validateIDS(doc, withoutBroadphase(createDataAccessor(ifcxStore)), info);
    expect(normalizeReport(narrowed)).toEqual(normalizeReport(baseline));
    expect(narrowed.specificationResults.map((r) => r.applicableCount)).toEqual([2, 2, 1]);
  });

  it('handles empty model, single entity, and source-empty server-shaped store cleanly', async () => {
    // Empty model
    const empty = await parseStep(wrapStep('IFC4', ''));
    const doc = parseIDS(
      makeIdsDoc(`
        <specification name="EmptyPartOf" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
              <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
            </partOf>
          </applicability>
          <requirements />
        </specification>
      `),
    );
    const emptyInfo = { modelId: 'empty', schemaVersion: 'IFC4', entityCount: 0 };
    expect(normalizeReport(await validateIDS(doc, createDataAccessor(empty), emptyInfo)))
      .toEqual(normalizeReport(await validateIDS(doc, withoutBroadphase(createDataAccessor(empty)), emptyInfo)));

    // Source-empty server-shaped store with closure-only properties (count: 0, empty entityIndex)
    const rels = new RelationshipGraphBuilder();
    rels.addEdge(300, 10, RelationshipType.AssociatesClassification, 200);
    const serverStore: IfcDataStore = {
      schemaVersion: 'IFC4',
      source: new Uint8Array(0),
      entityCount: 1,
      entities: {
        getTypeName: (id: number) => (id === 10 ? 'IfcWall' : undefined),
        getName: (id: number) => (id === 10 ? 'W1' : undefined),
        getGlobalId: () => undefined,
        getDescription: () => undefined,
        getObjectType: () => undefined,
      },
      entityIndex: {
        byId: new Map([[10, { expressId: 10, type: 'IfcWall', byteOffset: 0, byteLength: 0, lineNumber: 1 }]]),
        byType: new Map([['IFCWALL', [10]]]),
      },
      relationships: rels.build(),
      properties: {
        count: 0,
        entityIndex: new Map(),
        getForEntity: (id: number) =>
          id === 10 ? [{ name: 'Pset_WallCommon', globalId: '', properties: [{ name: 'FireRating', type: 0, value: 'REI90' }] }] : [],
      },
      quantities: { count: 0, entityIndex: new Map(), getForEntity: () => [] },
    } as unknown as IfcDataStore;

    const serverDoc = parseIDS(
      makeIdsDoc(`
        <specification name="ServerProp" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <property>
              <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
              <baseName><simpleValue>FireRating</simpleValue></baseName>
            </property>
          </applicability>
          <requirements />
        </specification>
        <specification name="ServerClass" ifcVersion="IFC4">
          <applicability minOccurs="0" maxOccurs="unbounded">
            <classification />
          </applicability>
          <requirements />
        </specification>
      `),
    );
    const serverInfo = { modelId: 'srv', schemaVersion: 'IFC4', entityCount: 1 };
    for (const maps of [{}, { onDemandPropertyMap: new Map() }, { onDemandQuantityMap: new Map() }]) {
      const store = { ...serverStore, ...maps };
      const sn = await validateIDS(serverDoc, createDataAccessor(store), serverInfo);
      const sb = await validateIDS(serverDoc, withoutBroadphase(createDataAccessor(store)), serverInfo);
      expect(normalizeReport(sn)).toEqual(normalizeReport(sb));
      expect(sn.specificationResults.map((r) => r.applicableCount)).toEqual([1, 1]);
    }
  });

  /** Applicable ids of `specs`, asserted equal to the full scan's, order and repeats included. */
  async function applicableIds(step: string, specs: string): Promise<number[][]> {
    const store = await parseStep(step);
    const doc = parseIDS(makeIdsDoc(specs));
    const info = { modelId: 'm', schemaVersion: 'IFC4', entityCount: store.entityCount };
    const narrowed = await validateIDS(doc, createDataAccessor(store), info);
    const baseline = await validateIDS(doc, withoutBroadphase(createDataAccessor(store)), info);
    expect(normalizeReport(narrowed)).toEqual(normalizeReport(baseline));
    return narrowed.specificationResults.map((r) => r.entityResults.map((e) => e.expressId));
  }
  const nameRequired = '<requirements><attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute></requirements>';

  it('lists an entity once per record when the file repeats its record number, as the full scan does', async () => {
    const repeated = buildWorkCountModel(5).replace(
      '#10=IFCWALL',
      "#10=IFCDOOR('0000000000000000000099',$,'First record',$,$,$,$,$,$,$,.DOOR.,$,$);\n#10=IFCWALL",
    );
    const [ids] = await applicableIds(repeated, `
      <specification name="Contained" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
            <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
          </partOf>
        </applicability>
        ${nameRequired}
      </specification>`);
    expect([...ids].sort((a, b) => a - b)).toEqual([10, 10, 11, 12, 13, 14]);
  });

  it('keeps entities that are neither type objects nor occurrences but list property sets', async () => {
    const step = buildWorkCountModel(5).replace(
      '#40=IFCCLASS',
      [
        "#33=IFCRELDECLARES('0000000000000000000033',$,'Declared',$,#1,(#31));",
        "#34=IFCVENDORWALLTYPE('0000000000000000000034',$,'Vendor type',$,$,(#31),$,$,$,.STANDARD.);",
        '#40=IFCCLASS',
      ].join('\n'),
    );
    const [ids] = await applicableIds(step, `
      <specification name="HasFireRating" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <property>
            <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
            <baseName><simpleValue>FireRating</simpleValue></baseName>
          </property>
        </applicability>
        ${nameRequired}
      </specification>`);
    expect(ids).toEqual(expect.arrayContaining([10, 11, 12, 13, 14, 33, 34]));
  });

  it.each([
    ['a relationship that lists its definitions', "#35=IFCRELDEFINESBYPROPERTIES('0000000000000000000035',$,'R',$,(#10),(#31));", true],
    ['a relationship of another kind', "#35=IFCRELCOVERSBLDGELEMENTS('0000000000000000000035',$,'R',$,#10,(#31));", true],
    ['an element with a list where its placement belongs', "#35=IFCWALL('0000000000000000000035',$,'W',$,$,(#31),$,$,$);", true],
    ['a typed number that names the set', "#35=IFCWALL('0000000000000000000035',$,'W',$,$,IFCINTEGER(31),$,$,$);", false],
    ['commas, quotes and brackets in strings', "#35=IFCWALL('0000000000000000000035',$,'a,(''b,',$,'),',(#31),$,$,$);", true],
    ['an escaped quote', "#35=IFCWALL('0000000000000000000035',$,'a\\S\\',$,$'')',$,$,(#31),$,$,$);", true],
    ['a comment between the attributes', "#35=IFCWALL('0000000000000000000035',$,'W',/* , */$,$,\n (#31),$,$,$);", true],
    ['a comment before the attributes', "#35=IFCWALL/* ( , , , , , $ */('0000000000000000000035',$,'W',$,$,(#31),$,$,$);", true],
  ])('selects the same entities as the full scan: %s', async (_what, record, expects35) => {
    const step = buildWorkCountModel(5).replace('#40=IFCCLASS', () => `${record}\n#40=IFCCLASS`);
    const bytes = new TextEncoder().encode(step);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const accessor = createDataAccessor(store);
    const candidates = accessor.getEntitiesWithProperties?.();
    const withSets = accessor.getAllEntityIds().filter((id) => accessor.getPropertySets(id).length > 0);
    if (expects35) expect(withSets).toEqual(expect.arrayContaining([10, 35]));
    else expect(withSets).not.toContain(35);
    expect(candidates).toEqual(accessor.getAllEntityIds().filter((id) => candidates?.includes(id)));
    expect(candidates).toEqual(expect.arrayContaining(withSets));
  });

  it.each([
    ['a value', '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction base="xs:string"><xs:pattern value="(a+)+b"/></xs:restriction></value></attribute>'],
    ['a name', '<attribute><name><xs:restriction base="xs:string"><xs:pattern value="(a+)+b"/></xs:restriction></name></attribute>'],
    ['a second restriction on a value', '<attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction base="xs:string"><xs:enumeration value="Wall A"/><xs:pattern value="(a+)+b"/></xs:restriction></value></attribute>'],
  ])('still fails a specification with a refused pattern in %s when another facet matches nothing', async (_what, facet) => {
    const step = buildWorkCountModel(5).replace(/^#10=IFCWALL\('([^']*)',\$,'[^']*'/m, "#10=IFCWALL('$1',$,'Wall A'");
    const bytes = new TextEncoder().encode(step);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const doc = parseIDS(makeIdsDoc(`
      <specification name="Refused" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          ${facet}
          <material><value><simpleValue>No such material</simpleValue></value></material>
        </applicability>
        ${nameRequired}
      </specification>`));
    const info = { modelId: 'm', schemaVersion: 'IFC4', entityCount: store.entityCount };
    const accessor: IFCDataAccessor = { ...createDataAccessor(store), getEntitiesWithMaterials: () => [] };
    const [result] = (await validateIDS(doc, accessor, info)).specificationResults;
    expect(result.status).toBe('fail');
    expect(result.error).toMatch(/could not be evaluated.*unsafe regex pattern/);
  });

  it.each(['Error', 'AbortError'])('still reports an %s of the property lookup when another facet matches nothing', async (name) => {
    const bytes = new TextEncoder().encode(buildWorkCountModel(5));
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const doc = parseIDS(makeIdsDoc(`
      <specification name="Edited" ifcVersion="IFC4">
        <applicability minOccurs="0" maxOccurs="unbounded">
          <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
          <property><propertySet><simpleValue>Pset_A</simpleValue></propertySet><baseName><simpleValue>B</simpleValue></baseName></property>
          <material><value><simpleValue>No such material</simpleValue></value></material>
        </applicability>
        ${nameRequired}
      </specification>`));
    const accessor: IFCDataAccessor = {
      ...createDataAccessor(store, () => { throw Object.assign(new Error('edits unavailable'), { name }); }),
      getEntitiesWithMaterials: () => [],
    };
    const outcome = (used: IFCDataAccessor) => validateIDS(doc, used, { modelId: 'm', schemaVersion: 'IFC4', entityCount: store.entityCount })
      .then(({ specificationResults: [result] }) => `${result.status} ${result.error}`, String);
    const expected = await outcome(withoutBroadphase(accessor));
    expect(expected).toContain('edits unavailable');
    expect(await outcome(accessor)).toBe(expected);
  });

  const fzkPath = resolve(process.cwd(), '../../tests/models/ara3d/AC20-FZK-Haus.ifc');
  it.skipIf(!existsSync(fzkPath))(
    'produces byte-identical report including entityResults order on real fixture AC20-FZK-Haus.ifc',
    async () => {
      const bytes = readFileSync(fzkPath);
      const store = await new IfcParser().parseColumnar(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        { disableWorkerScan: true },
      );
      const doc = parseIDS(
        makeIdsDoc(`
          <specification name="FzkPartOfStorey" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <partOf relation="IFCRELCONTAINEDINSPATIALSTRUCTURE">
                <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
              </partOf>
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
          <specification name="FzkPartOfAny" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <partOf>
                <entity><name><simpleValue>IFCBUILDING</simpleValue></name></entity>
              </partOf>
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
          <specification name="FzkPartOfVoidFill" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <partOf relation="IFCRELVOIDSELEMENT IFCRELFILLSELEMENT">
                <entity><name><simpleValue>IFCWALLSTANDARDCASE</simpleValue></name></entity>
              </partOf>
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
          <specification name="FzkProp" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <property>
                <propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>
                <baseName><simpleValue>IsExternal</simpleValue></baseName>
              </property>
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
          <specification name="FzkMat" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <material />
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
          <specification name="FzkClass" ifcVersion="IFC4">
            <applicability minOccurs="0" maxOccurs="unbounded">
              <classification />
            </applicability>
            <requirements>
              <attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>
            </requirements>
          </specification>
        `),
      );
      const info = { modelId: 'fzk', schemaVersion: String(store.schemaVersion ?? 'IFC4'), entityCount: store.entityCount };
      const narrowed = await validateIDS(doc, createDataAccessor(store), info);
      const baseline = await validateIDS(doc, withoutBroadphase(createDataAccessor(store)), info);

      expect(JSON.stringify(normalizeReport(narrowed))).toBe(JSON.stringify(normalizeReport(baseline)));
      expect(narrowed.specificationResults[0].applicableCount).toBeGreaterThan(50);
    },
  );
});
