/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression for #16136: the legacy batch extractors silently returned empty
 * results for the maps `IfcParser.parse()` produces.
 *
 * Verifies that the legacy batch extractors (`extractMaterials`,
 * `extractClassifications`, `extractGeoreferencing`, and
 * `extractGeoreferenceCandidates`) accept the uppercase STEP entity maps
 * returned directly by `IfcParser.parse()` as well as PascalCase EXPRESS maps,
 * produce deeply equal results for both spellings, and neither drop nor
 * duplicate IDs when both spellings appear in the same `entitiesByType` map.
 */

import { describe, it, expect } from 'vitest';
import { IfcParser } from '../src/ifc-parser.js';
import { normalizeIfcTypeName } from '../src/ifc-schema.js';
import type { IfcEntity } from '../src/entity-extractor.js';
import {
  extractMaterials,
  getMaterialForElement,
  getMaterialNameForElement,
} from '../src/material-extractor.js';
import {
  extractClassifications,
  getClassificationsForElement,
  getClassificationCodeForElement,
  getClassificationPath,
  groupElementsByClassification,
} from '../src/classification-extractor.js';
import { extractGeoreferencing } from '../src/georef-extractor.js';
import { extractGeoreferenceCandidates } from '../src/georef-candidates.js';

const SAMPLE_IFC4 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('sample.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#3=IFCUNITASSIGNMENT((#4));
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCRECTANGLEPROFILEDEF(.AREA.,'Web profile',$,0.02,0.3);
#10=IFCMATERIAL('Concrete','C30/37','Structural');
#11=IFCMATERIAL('Insulation','Mineral wool','Thermal');
#12=IFCMATERIAL('Steel','S355','Structural');
#13=IFCMATERIALLAYER(#10,0.25,.F.,'Core',$,$,1);
#14=IFCMATERIALLAYER(#11,0.125,.F.,'Outer',$,$,2);
#15=IFCMATERIALLAYERSET((#13,#14),'Exterior Wall Assembly','Two-layer wall');
#16=IFCMATERIALPROFILE('Web','Steel web',#12,#7,1,'Structural');
#17=IFCMATERIALPROFILESET('Steel Frame','Primary frame',(#16),$);
#18=IFCMATERIALCONSTITUENT('Binder','Concrete binder',#10,0.6,'Structural');
#19=IFCMATERIALCONSTITUENTSET('Composite Slab','Composite deck',(#18));
#20=IFCWALL('0000000000000000000020',$,'Wall-01',$,$,$,$,$,.STANDARD.);
#21=IFCBEAM('0000000000000000000021',$,'Beam-01',$,$,$,$,$,.BEAM.);
#22=IFCSLAB('0000000000000000000022',$,'Slab-01',$,$,$,$,$,.FLOOR.);
#23=IFCCOLUMN('0000000000000000000023',$,'Column-01',$,$,$,$,$,.COLUMN.);
#24=IFCRELASSOCIATESMATERIAL('0000000000000000000024',$,'WallMat',$,(#20),#15);
#25=IFCRELASSOCIATESMATERIAL('0000000000000000000025',$,'BeamMat',$,(#21),#17);
#26=IFCRELASSOCIATESMATERIAL('0000000000000000000026',$,'SlabMat',$,(#22),#19);
#27=IFCRELASSOCIATESMATERIAL('0000000000000000000027',$,'ColMat',$,(#23),#10);
#30=IFCCLASSIFICATION('BuildingSmart','2.0','2015-01-01','Uniclass 2015','UK classification','https://uniclass.thenbs.com',('Pr','EF'));
#31=IFCCLASSIFICATIONREFERENCE('https://uniclass.thenbs.com/Pr_60_10_32','Pr_60_10_32','External wall',#30,'Load-bearing external wall',$);
#32=IFCRELASSOCIATESCLASSIFICATION('0000000000000000000032',$,'WallClass',$,(#20),#31);
#40=IFCPROJECTEDCRS('EPSG:32610','WGS 84 / UTM zone 10N','WGS84',$,'UTM','10N',#4);
#41=IFCMAPCONVERSION(#2,#40,500000.,4000000.,100.,1.,0.,1.);
ENDSEC;
END-ISO-10303-21;`;

function encodeStep(step: string): ArrayBuffer {
  return new TextEncoder().encode(step).buffer;
}

function toPascalCaseMaps(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
): { entities: Map<number, IfcEntity>; entitiesByType: Map<string, number[]> } {
  const pascalEntities = new Map<number, IfcEntity>();
  for (const [id, entity] of entities) {
    pascalEntities.set(id, { ...entity, type: normalizeIfcTypeName(entity.type) });
  }
  const pascalByType = new Map<string, number[]>();
  for (const [type, ids] of entitiesByType) {
    pascalByType.set(normalizeIfcTypeName(type), [...ids]);
  }
  return { entities: pascalEntities, entitiesByType: pascalByType };
}

describe('batch extractors with IfcParser.parse() uppercase STEP maps', () => {
  it('extractMaterials reads parsed STEP maps directly and matches PascalCase output', async () => {
    const parseResult = await new IfcParser().parse(encodeStep(SAMPLE_IFC4));

    // Confirm the parser really produces uppercase STEP keys and entity types.
    expect(parseResult.entityIndex.byType.has('IFCMATERIAL')).toBe(true);
    expect(parseResult.entityIndex.byType.has('IfcMaterial')).toBe(false);
    expect(parseResult.entities.get(15)?.type).toBe('IFCMATERIALLAYERSET');

    const fromStep = extractMaterials(parseResult.entities, parseResult.entityIndex.byType);

    expect(fromStep.materials.size).toBe(3);
    expect(fromStep.materialLayers.size).toBe(2);
    expect(fromStep.materialLayerSets.size).toBe(1);
    expect(fromStep.materialLayerSets.get(15)).toEqual({
      id: 15,
      name: 'Exterior Wall Assembly',
      description: 'Two-layer wall',
      layers: [13, 14],
      totalThickness: 0.375,
    });
    expect(fromStep.materialProfiles.size).toBe(1);
    expect(fromStep.materialProfileSets.size).toBe(1);
    expect(fromStep.materialConstituents.size).toBe(1);
    expect(fromStep.materialConstituentSets.size).toBe(1);
    expect(fromStep.associations).toEqual([
      { relationshipId: 24, relatingMaterialId: 15, materialType: 'LayerSet', relatedObjects: [20] },
      { relationshipId: 25, relatingMaterialId: 17, materialType: 'ProfileSet', relatedObjects: [21] },
      { relationshipId: 26, relatingMaterialId: 19, materialType: 'ConstituentSet', relatedObjects: [22] },
      { relationshipId: 27, relatingMaterialId: 10, materialType: 'Material', relatedObjects: [23] },
    ]);

    // Downstream element-lookup helpers continue to resolve the four supported material shapes.
    expect(getMaterialForElement(20, fromStep)).toBe(15);
    expect(getMaterialNameForElement(20, fromStep)).toBe('Exterior Wall Assembly');
    expect(getMaterialNameForElement(21, fromStep)).toBe('Steel Frame');
    expect(getMaterialNameForElement(22, fromStep)).toBe('Composite Slab');
    expect(getMaterialNameForElement(23, fromStep)).toBe('Concrete');

    const pascal = toPascalCaseMaps(parseResult.entities, parseResult.entityIndex.byType);
    const fromPascal = extractMaterials(pascal.entities, pascal.entitiesByType);
    expect(fromStep).toEqual(fromPascal);
  });

  it('extractClassifications reads parsed STEP maps directly and matches PascalCase output', async () => {
    const parseResult = await new IfcParser().parse(encodeStep(SAMPLE_IFC4));

    expect(parseResult.entityIndex.byType.has('IFCCLASSIFICATION')).toBe(true);
    expect(parseResult.entityIndex.byType.has('IfcClassification')).toBe(false);

    const fromStep = extractClassifications(parseResult.entities, parseResult.entityIndex.byType);

    expect(fromStep.classifications.size).toBe(1);
    expect(fromStep.classifications.get(30)?.name).toBe('Uniclass 2015');
    expect(fromStep.classificationReferences.size).toBe(1);
    expect(fromStep.classificationReferences.get(31)?.identification).toBe('Pr_60_10_32');
    expect(fromStep.associations).toEqual([
      { relationshipId: 32, classificationId: 31, relatedObjects: [20] },
    ]);

    expect(getClassificationsForElement(20, fromStep)).toHaveLength(1);
    expect(getClassificationCodeForElement(20, fromStep)).toBe('Pr_60_10_32');
    expect(getClassificationPath(31, fromStep)).toEqual(['Uniclass 2015', 'Pr_60_10_32']);
    expect(groupElementsByClassification(fromStep).get('Pr_60_10_32')).toEqual([20]);

    const pascal = toPascalCaseMaps(parseResult.entities, parseResult.entityIndex.byType);
    const fromPascal = extractClassifications(pascal.entities, pascal.entitiesByType);
    expect(fromStep).toEqual(fromPascal);
  });

  it('extractGeoreferencing reads parsed STEP maps directly and matches PascalCase output', async () => {
    const parseResult = await new IfcParser().parse(encodeStep(SAMPLE_IFC4));

    expect(parseResult.entityIndex.byType.has('IFCMAPCONVERSION')).toBe(true);
    expect(parseResult.entityIndex.byType.has('IfcMapConversion')).toBe(false);

    const fromStep = extractGeoreferencing(parseResult.entities, parseResult.entityIndex.byType);

    expect(fromStep.hasGeoreference).toBe(true);
    expect(fromStep.source).toBe('mapConversion');
    expect(fromStep.projectedCRS?.name).toBe('EPSG:32610');
    expect(fromStep.projectedCRS?.mapUnit).toBe('METRE');
    expect(fromStep.projectedCRS?.mapUnitScale).toBe(1);
    expect(fromStep.mapConversion?.eastings).toBe(500000);
    expect(fromStep.mapConversion?.northings).toBe(4000000);
    expect(fromStep.mapConversion?.orthogonalHeight).toBe(100);
    expect(fromStep.transformMatrix).toHaveLength(16);

    const pascal = toPascalCaseMaps(parseResult.entities, parseResult.entityIndex.byType);
    const fromPascal = extractGeoreferencing(pascal.entities, pascal.entitiesByType);
    expect(fromStep).toEqual(fromPascal);

    const candidatesStep = extractGeoreferenceCandidates(parseResult.entities, parseResult.entityIndex.byType);
    const candidatesPascal = extractGeoreferenceCandidates(pascal.entities, pascal.entitiesByType);
    expect(candidatesStep.counts).toEqual({
      mapConversion: 1,
      rigidOperation: 0,
      projectedCRS: 1,
      geographicCRS: 0,
    });
    expect(candidatesStep).toEqual(candidatesPascal);
  });

  it('extractGeoreferencing handles scaled conversion, rigid operation, ePSet, and site fallback from IfcParser.parse()', async () => {
    const scaledIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('scaled.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#2),$);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);
#3=IFCPROJECTEDCRS('EPSG:25833','ETRS89 / UTM 33N','ETRS89',$,$,'33N',$);
#4=IFCMAPCONVERSIONSCALED(#2,#3,545991.5,4184941.25,10.,1.,0.,1.,1.0001,1.0002,1.);
ENDSEC;
END-ISO-10303-21;`;
    const scaledParsed = await new IfcParser().parse(encodeStep(scaledIfc));
    const scaledStep = extractGeoreferencing(scaledParsed.entities, scaledParsed.entityIndex.byType);
    const scaledPascalMaps = toPascalCaseMaps(scaledParsed.entities, scaledParsed.entityIndex.byType);
    expect(scaledStep.hasGeoreference).toBe(true);
    expect(scaledStep.source).toBe('mapConversion');
    expect(scaledStep.mapConversion?.factorX).toBe(1.0001);
    expect(scaledStep.mapConversion?.factorY).toBe(1.0002);
    expect(scaledStep.mapConversion?.factorZ).toBe(1);
    expect(scaledStep).toEqual(extractGeoreferencing(scaledPascalMaps.entities, scaledPascalMaps.entitiesByType));

    const rigidIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('rigid.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#2),#5);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,$,$);
#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#4=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#3);
#5=IFCUNITASSIGNMENT((#6));
#6=IFCCONVERSIONBASEDUNIT(#7,.PLANEANGLEUNIT.,'DEGREE',#4);
#7=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#8=IFCGEOGRAPHICCRS('EPSG:4326','WGS 84','WGS84',$,$,$);
#9=IFCRIGIDOPERATION(#2,#8,IFCPLANEANGLEMEASURE(13.3),IFCPLANEANGLEMEASURE(52.4),12.);
#10=IFCWELLKNOWNTEXT('GEOGCRS["WGS 84"]',#8);
ENDSEC;
END-ISO-10303-21;`;
    const rigidParsed = await new IfcParser().parse(encodeStep(rigidIfc));
    const rigidStep = extractGeoreferencing(rigidParsed.entities, rigidParsed.entityIndex.byType);
    const rigidPascalMaps = toPascalCaseMaps(rigidParsed.entities, rigidParsed.entityIndex.byType);
    expect(rigidStep.hasGeoreference).toBe(true);
    expect(rigidStep.source).toBe('rigidOperation');
    expect(rigidStep.projectedCRS?.kind).toBe('geographic');
    expect(rigidStep.projectedCRS?.wellKnownText).toBe('GEOGCRS["WGS 84"]');
    expect(rigidStep.mapConversion?.eastings).toBeCloseTo(13.3, 10);
    expect(rigidStep.mapConversion?.northings).toBeCloseTo(52.4, 10);
    expect(rigidStep).toEqual(extractGeoreferencing(rigidPascalMaps.entities, rigidPascalMaps.entitiesByType));

    const epsetIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('epset.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1000.5),$);
#3=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.25),$);
#4=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(42.),$);
#5=IFCPROPERTYSET('0000000000000000000005',$,'ePSet_MapConversion',$,(#2,#3,#4));
#6=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:28992'),$);
#7=IFCPROPERTYSET('0000000000000000000007',$,'ePSet_ProjectedCRS',$,(#6));
ENDSEC;
END-ISO-10303-21;`;
    const epsetParsed = await new IfcParser().parse(encodeStep(epsetIfc));
    const epsetStep = extractGeoreferencing(epsetParsed.entities, epsetParsed.entityIndex.byType);
    const epsetPascalMaps = toPascalCaseMaps(epsetParsed.entities, epsetParsed.entityIndex.byType);
    expect(epsetStep.hasGeoreference).toBe(true);
    expect(epsetStep.source).toBe('ePSetMapConversion');
    expect(epsetStep.projectedCRS?.name).toBe('EPSG:28992');
    expect(epsetStep.mapConversion?.eastings).toBeCloseTo(1000.5, 9);
    expect(epsetStep).toEqual(extractGeoreferencing(epsetPascalMaps.entities, epsetPascalMaps.entitiesByType));

    const siteIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('site.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,(50,30,0),(14,15,0),245.,$,$);
ENDSEC;
END-ISO-10303-21;`;
    const siteParsed = await new IfcParser().parse(encodeStep(siteIfc));
    const siteStep = extractGeoreferencing(siteParsed.entities, siteParsed.entityIndex.byType);
    const sitePascalMaps = toPascalCaseMaps(siteParsed.entities, siteParsed.entityIndex.byType);
    expect(siteStep.hasGeoreference).toBe(true);
    expect(siteStep.source).toBe('siteLocation');
    expect(siteStep.mapConversion?.northings).toBeCloseTo(50.5, 9);
    expect(siteStep.mapConversion?.eastings).toBeCloseTo(14.25, 9);
    expect(siteStep.mapConversion?.orthogonalHeight).toBe(245);
    expect(siteStep).toEqual(extractGeoreferencing(sitePascalMaps.entities, sitePascalMaps.entitiesByType));
  });

  it('merges mixed PascalCase and uppercase keys in one map without dropping or duplicating IDs', () => {
    const entities = new Map<number, IfcEntity>([
      [10, { expressId: 10, type: 'IfcMaterial', attributes: ['Concrete', null, null] }],
      [11, { expressId: 11, type: 'IFCMATERIAL', attributes: ['Steel', null, null] }],
      [12, { expressId: 12, type: 'IFCMATERIAL', attributes: ['Timber', null, null] }],
      [24, { expressId: 24, type: 'IfcRelAssociatesMaterial', attributes: ['R1', null, null, null, ['#500'], '#10'] }],
      [25, { expressId: 25, type: 'IFCRELASSOCIATESMATERIAL', attributes: ['R2', null, null, null, ['#501'], '#11'] }],
      [30, { expressId: 30, type: 'IfcClassification', attributes: [null, null, null, 'Uniclass', null, null, null] }],
      [31, { expressId: 31, type: 'IfcClassificationReference', attributes: [null, 'Pr_10', 'Wall', '#30', null, null] }],
      [32, { expressId: 32, type: 'IFCCLASSIFICATIONREFERENCE', attributes: [null, 'Pr_20', 'Slab', '#30', null, null] }],
      [33, { expressId: 33, type: 'IFCRELASSOCIATESCLASSIFICATION', attributes: ['C1', null, null, null, ['#500'], '#31'] }],
      [40, { expressId: 40, type: 'IFCPROJECTEDCRS', attributes: ['EPSG:32610', null, 'WGS84', null, null, null, null] }],
      [41, { expressId: 41, type: 'IFCMAPCONVERSION', attributes: ['#1', '#40', 100, 200, 5, 1, 0, 1] }],
    ]);

    const entitiesByType = new Map<string, number[]>([
      ['IfcMaterial', [10, 11]],
      ['IFCMATERIAL', [11, 12]],
      ['IfcRelAssociatesMaterial', [24]],
      ['IFCRELASSOCIATESMATERIAL', [24, 25]],
      ['IfcClassification', []],
      ['IFCCLASSIFICATION', [30]],
      ['IfcClassificationReference', [31]],
      ['IFCCLASSIFICATIONREFERENCE', [31, 32]],
      ['IfcRelAssociatesClassification', [33]],
      ['IFCRELASSOCIATESCLASSIFICATION', [33]],
      ['IfcProjectedCRS', [40]],
      ['IFCPROJECTEDCRS', [40]],
      ['IfcMapConversion', [41]],
      ['IFCMAPCONVERSION', [41]],
    ]);

    const materials = extractMaterials(entities, entitiesByType);
    expect([...materials.materials.keys()]).toEqual([10, 11, 12]);
    expect(materials.associations.map((a) => a.relationshipId)).toEqual([24, 25]);

    const classifications = extractClassifications(entities, entitiesByType);
    expect([...classifications.classifications.keys()]).toEqual([30]);
    expect([...classifications.classificationReferences.keys()]).toEqual([31, 32]);
    expect(classifications.associations.map((a) => a.relationshipId)).toEqual([33]);

    const candidates = extractGeoreferenceCandidates(entities, entitiesByType);
    expect(candidates.counts.mapConversion).toBe(1);
    expect(candidates.counts.projectedCRS).toBe(1);
    expect(candidates.mapConversions).toHaveLength(1);
    expect(candidates.entities.hasGeoreference).toBe(true);
    expect(candidates.entities.mapConversion?.eastings).toBe(100);
  });
});
