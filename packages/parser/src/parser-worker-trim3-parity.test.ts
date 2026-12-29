/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exhaustive parity and static import-graph guard for parser-worker bundle trim.
 *
 * Imports only modules that exist on main so the revert oracle loads cleanly:
 * - The AST static import-graph test fails RED on main (where `parser.worker.ts`
 *   statically pulls in all three 487 KB generated schema registries, `ifc-schema.ts`,
 *   `index-exceptional-relationships.ts`, `worker-georeference.ts`, and
 *   `columnar-parser-root-attributes.ts`).
 * - The behavioral parity tests compare every worker-side schema lookup against
 *   the full EXPRESS registries (`ifc-schema.ts` and `getSchemaRegistryForVersion`)
 *   across all 1,006 entities of IFC2X3, IFC4, and IFC4X3.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { RelationshipGraphBuilder, StringTable } from '@ifc-lite/data';
import { createDescriptionReader } from './columnar-description.js';
import { prepareColumnarEntities } from './columnar-entity-preparation.js';
import { buildColumnarEntitiesAndHierarchy } from './columnar-entity-table.js';
import {
  ASSOCIATION_REL_TYPES,
  GEOMETRY_TYPES,
  PROPERTY_ENTITY_TYPES,
  PROPERTY_REL_TYPES,
  SPATIAL_TYPES,
  getHierarchyRelTypes,
  isIfcTypeLikeEntity,
} from './columnar-parser-indexes.js';
import {
  extractRootAttributesFromEntity,
  getRootAttrIndices,
  pickLongName,
} from './columnar-parser-root-attributes.js';
import { buildColumnarStore } from './columnar-store-builder.js';
import { ColumnarParser } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import {
  getSchemaRegistryForVersion,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from './generated/schema-registry-by-version.js';
import {
  ENTITY_NAME_ALIASES,
  getAttributeNames,
  getAttributeNamesAcrossSchemas,
  getInheritanceChain,
  isKnownType,
  resolveAttributeNamesForSchema,
} from './ifc-schema.js';
import {
  getAllConcreteRelationshipTypes,
  getConcreteRelationshipTypes,
  getRelationshipReadPlan,
  getRelationshipSlotPlan,
} from './relationship-schema-slots.js';
import { newSelectionRelationshipIndex } from './selection-relationship-index.js';
import { extractLongName } from './spatial-hierarchy-attributes.js';
import { StepTokenizer } from './tokenizer.js';
import type { EntityRef } from './types.js';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_ENTRY = resolve(SRC_DIR, 'parser.worker.ts');
const VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC2X3', 'IFC4', 'IFC4X3'];

const FORBIDDEN_WORKER_STATIC_MODULES = new Set([
  'generated/schema-registry.ts',
  'generated/ifc2x3/schema-registry.ts',
  'generated/ifc4x3/schema-registry.ts',
  'generated/schema-registry-by-version.ts',
  'ifc-schema.ts',
  'index-exceptional-relationships.ts',
  'worker-georeference.ts',
  'on-demand-georeferencing.ts',
  'columnar-parser-root-attributes.ts',
  'effective-entity-record.ts',
]);

function runtimeSpecifiers(filePath: string): string[] {
  const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const specs: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const isTypeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly)));
      if (!isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const isTypeOnly =
        node.isTypeOnly ||
        (node.exportClause !== undefined &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((el) => el.isTypeOnly));
      if (!isTypeOnly) {
        specs.push(node.moduleSpecifier.text);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return specs;
}

function allSchemaEntityNamesUpper(): string[] {
  const names = new Set<string>();
  for (const version of VERSIONS) {
    const reg = getSchemaRegistryForVersion(version);
    for (const entityName of Object.keys(reg.entities)) {
      names.add(entityName.toUpperCase());
    }
  }
  return [...names].sort();
}

function oracleComputeReadPlan(registry: SchemaRegistry, entityName: string) {
  const ROOT_ATTR_COUNT = 4;
  const meta = registry.entities[entityName];
  const allAttrs = meta?.allAttributes;
  if (!allAttrs || allAttrs.length <= ROOT_ATTR_COUNT) return undefined;

  const isReferenceType = (typeName: string): boolean => {
    if (Object.prototype.hasOwnProperty.call(registry.selects, typeName)) return true;
    if (Object.prototype.hasOwnProperty.call(registry.enums, typeName)) return false;
    if (Object.prototype.hasOwnProperty.call(registry.types, typeName)) return false;
    return true;
  };
  const resolvesToAggregate = (typeName: string, depth = 0): boolean => {
    if (depth > 4) return false;
    if (Object.prototype.hasOwnProperty.call(registry.selects, typeName)) {
      return registry.selects[typeName].some((alt) => resolvesToAggregate(alt, depth + 1));
    }
    if (Object.prototype.hasOwnProperty.call(registry.enums, typeName)) return false;
    if (Object.prototype.hasOwnProperty.call(registry.types, typeName)) {
      return /^\s*(LIST|SET|ARRAY|BAG)\b/i.test(registry.types[typeName]);
    }
    return false;
  };

  const relatingCandidates: Array<{ index: number; isList: boolean }> = [];
  const relatedCandidates: Array<{ index: number; isList: boolean }> = [];
  for (let i = ROOT_ATTR_COUNT; i < allAttrs.length; i++) {
    const attr = allAttrs[i];
    if (!isReferenceType(attr.type)) continue;
    const slot = {
      index: i - ROOT_ATTR_COUNT,
      isList: attr.isList || attr.isSet || attr.isArray || resolvesToAggregate(attr.type),
    };
    if (attr.name.startsWith('Relating')) relatingCandidates.push(slot);
    else if (attr.name.startsWith('Related')) relatedCandidates.push(slot);
  }
  let relating = relatingCandidates[0];
  let related = relatedCandidates[0];
  if (!relating && relatedCandidates.length >= 2) {
    [relating, related] = relatedCandidates;
  }
  if (!relating || !related) return undefined;
  const relatingRead = { ...relating, relating: true };
  const relatedRead = { ...related, relating: false };
  return {
    slots: { relating, related },
    order: relatingRead.index < relatedRead.index ? [relatingRead, relatedRead] : [relatedRead, relatingRead],
    lastIndex: allAttrs.length - 1 - ROOT_ATTR_COUNT,
  };
}

describe('parser.worker static module graph excludes full registries, georef, and exceptional-rel modules', () => {
  it('does not statically reach full schema registries, ifc-schema, georef, or exceptional relationship readers', () => {
    const visited = new Map<string, string[]>();
    const queue: Array<{ file: string; chain: string[] }> = [{ file: WORKER_ENTRY, chain: ['parser.worker.ts'] }];

    while (queue.length > 0) {
      const next = queue.shift()!;
      if (visited.has(next.file)) continue;
      visited.set(next.file, next.chain);
      if (!existsSync(next.file)) continue;

      for (const spec of runtimeSpecifiers(next.file)) {
        if (!spec.startsWith('.')) continue;
        const target = resolve(dirname(next.file), spec.replace(/\.js$/, '.ts'));
        if (!visited.has(target)) {
          queue.push({ file: target, chain: [...next.chain, relative(SRC_DIR, target).replace(/\\/g, '/')] });
        }
      }
    }

    // Non-vacuity: the walk traversed the real columnar worker pipeline.
    expect(visited.has(resolve(SRC_DIR, 'columnar-store-builder.ts'))).toBe(true);
    expect(visited.has(resolve(SRC_DIR, 'columnar-entity-preparation.ts'))).toBe(true);
    expect(visited.has(resolve(SRC_DIR, 'relationship-schema-slots.ts'))).toBe(true);

    const hits: string[] = [];
    for (const [file, chain] of visited) {
      const rel = relative(SRC_DIR, file).replace(/\\/g, '/');
      if (FORBIDDEN_WORKER_STATIC_MODULES.has(rel)) {
        hits.push(`${rel}: ${chain.join(' -> ')}`);
      }
    }
    expect(hits, `parser.worker.ts statically reaches trimmed modules:\n${hits.join('\n')}`).toEqual([]);
  });
});

describe('worker schema facts parity against full EXPRESS registries', () => {
  it('matches prepareColumnarEntities dropCensus (category, knownInSchema, isRootDescendant) for every entity across IFC2X3/IFC4/IFC4X3', async () => {
    const extraTypes = [
      ...Object.keys(ENTITY_NAME_ALIASES),
      'IFCLENGTHMEASURE',
      'IFCVENDOREXTENSIONCUSTOM',
      'IFCRELVENDORCUSTOM',
      'CONSTRUCTOR',
      '__PROTO__',
    ];
    const allTypes = [...allSchemaEntityNamesUpper(), ...extraTypes];
    expect(allTypes.length).toBeGreaterThan(1000);

    const refs: EntityRef[] = allTypes.map((type, i) => ({
      expressId: i + 1,
      type,
      byteOffset: 0,
      byteLength: 10,
      lineNumber: i + 1,
    }));

    const prepared = await prepareColumnarEntities(refs, false, async () => {});
    const censusByType = new Map(prepared.dropCensus.byClass.map((entry) => [entry.type, entry]));
    const hierarchyRelTypes = getHierarchyRelTypes();
    const relevantHelpers = new Set([
      'IFCGEOMETRICREPRESENTATIONCONTEXT', 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
      'IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT',
      'IFCDERIVEDUNIT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT',
      'IFCDIMENSIONALEXPONENTS',
      'IFCMAPCONVERSION', 'IFCPROJECTEDCRS',
      'IFCMATERIALLAYER', 'IFCMATERIALLAYERSET', 'IFCMATERIALLAYERSETUSAGE',
      'IFCMATERIALCONSTITUENTSET', 'IFCMATERIALCONSTITUENT',
      'IFCMATERIALPROFILESET', 'IFCMATERIALPROFILE', 'IFCMATERIAL',
      'IFCCLASSIFICATION', 'IFCCLASSIFICATIONREFERENCE',
      'IFCDOCUMENTINFORMATION', 'IFCDOCUMENTREFERENCE',
    ]);

    const isSubOf = (upper: string, set: ReadonlySet<string>): boolean =>
      getInheritanceChain(upper).some((ancestor) => set.has(ancestor.toUpperCase()));

    for (const upper of allTypes) {
      const entry = censusByType.get(upper);
      expect(entry, upper).toBeDefined();
      expect(entry!.knownInSchema, `knownInSchema:${upper}`).toBe(isKnownType(upper));

      const expectedRoot = getInheritanceChain(upper).some((a) => a.toUpperCase() === 'IFCROOT');
      expect(entry!.isRootDescendant, `isRootDescendant:${upper}`).toBe(expectedRoot);

      let expectedCategory: string;
      if (SPATIAL_TYPES.has(upper) || isSubOf(upper, SPATIAL_TYPES)) expectedCategory = 'spatial';
      else if (GEOMETRY_TYPES.has(upper) || isSubOf(upper, GEOMETRY_TYPES)) expectedCategory = 'geometry';
      else if (hierarchyRelTypes.has(upper)) expectedCategory = 'hierarchy-rel';
      else if (PROPERTY_REL_TYPES.has(upper)) expectedCategory = 'property-rel';
      else if (PROPERTY_ENTITY_TYPES.has(upper)) expectedCategory = 'property-entity';
      else if (ASSOCIATION_REL_TYPES.has(upper)) expectedCategory = 'association-rel';
      else if (isIfcTypeLikeEntity(upper)) expectedCategory = 'type-object';
      else if (isSubOf(upper, new Set(['IFCGROUP']))) expectedCategory = 'group';
      else if (relevantHelpers.has(upper) || expectedRoot || upper.startsWith('IFCREL')) expectedCategory = 'relevant';
      else expectedCategory = 'skip';

      expect(entry!.category, `category:${upper}`).toBe(expectedCategory);
    }
  });

  it.each([undefined, 'IFC2X3', 'IFC2X3_TC1', 'IFC4', 'IFC4X3', 'IFC4X3_ADD2', 'IFC5'] as const)(
    'matches createDescriptionReader slot for every entity under schema=%s',
    (schema) => {
      const reader = createDescriptionReader(schema);
      const recordBytes = new TextEncoder().encode("#1=X('S0','S1','S2','S3','S4','S5','S6','S7','S8');");
      const allTypes = [
        ...allSchemaEntityNamesUpper(),
        ...Object.keys(ENTITY_NAME_ALIASES),
        'IFCLENGTHMEASURE',
        'IFCVENDORUNKNOWN',
      ];

      for (const upper of allTypes) {
        const expectedIdx = resolveAttributeNamesForSchema(upper, schema)?.indexOf('Description') ?? 3;
        const expected = expectedIdx >= 0 && expectedIdx <= 8 ? `S${expectedIdx}` : '';
        expect(reader(upper, recordBytes, 0, recordBytes.byteLength), `${String(schema)}:${upper}`).toBe(expected);
      }
    },
  );

  it('matches getRootAttrIndices, extractRootAttributesFromEntity, and pickLongName for every entity', () => {
    const allTypes = [
      ...allSchemaEntityNamesUpper(),
      ...Object.keys(ENTITY_NAME_ALIASES),
      'IFCVENDORUNKNOWN',
    ];
    const syntheticAttrs = Array.from({ length: 14 }, (_, i) => `A${i}`);

    for (const upper of allTypes) {
      const names = getAttributeNames(upper);
      const expected = {
        known: names.length > 0,
        globalId: names.indexOf('GlobalId'),
        name: names.indexOf('Name'),
        description: names.indexOf('Description'),
        objectType: names.indexOf('ObjectType'),
        tag: names.indexOf('Tag'),
        longName: names.indexOf('LongName'),
      };
      expect(getRootAttrIndices(upper), upper).toEqual(expected);

      const entity = { expressId: 1, type: upper, attributes: syntheticAttrs };
      const pickExpected = (schemaIdx: number, fallbackIdx: number) => {
        const idx = expected.known ? schemaIdx : fallbackIdx;
        return idx >= 0 ? syntheticAttrs[idx] : '';
      };
      expect(extractRootAttributesFromEntity(entity), `extract:${upper}`).toEqual({
        globalId: pickExpected(expected.globalId, 0),
        name: pickExpected(expected.name, 2),
        description: pickExpected(expected.description, 3),
        objectType: pickExpected(expected.objectType, 4),
        tag: pickExpected(expected.tag, 7),
      });
      expect(pickLongName(entity), `longName:${upper}`).toBe(
        expected.known && expected.longName >= 0 ? syntheticAttrs[expected.longName] : '',
      );
    }
  });

  it('matches extractLongName for every entity across IFC2X3/IFC4/IFC4X3', () => {
    const allTypes = [...allSchemaEntityNamesUpper(), ...Object.keys(ENTITY_NAME_ALIASES), 'IFCVENDORUNKNOWN'];
    const payload = "('L0','L1','L2','L3','L4','L5','L6','L7','L8','L9','L10','L11');";
    for (const upper of allTypes) {
      const line = `#1=${upper}${payload}`;
      const bytes = new TextEncoder().encode(line);
      const ref: EntityRef = { expressId: 1, type: upper, byteOffset: 0, byteLength: bytes.byteLength, lineNumber: 1 };
      const byId = new Map<number, EntityRef>([[1, ref]]);
      const actual = extractLongName(1, { source: bytes, entityIndex: { byId }, lengthUnitScale: 1 }, new EntityExtractor(bytes));
      const expectedIdx = getAttributeNamesAcrossSchemas(upper).indexOf('LongName');
      const expected = expectedIdx >= 0 ? `L${expectedIdx}` : undefined;
      expect(actual, upper).toBe(expected);
    }
  });

  it('matches hasRepresentation slot-6 check in buildColumnarEntitiesAndHierarchy', async () => {
    const types = [
      'IFCWALL',
      'IFCSITE',
      'IFCSPACE',
      'IFCROAD',
      'IFCSOLIDSTRATUM',
      'IFCTASK',
      'IFCACTOR',
      'IFCPROJECT',
      'IFCZONE',
      'IFCMATERIAL',
    ];
    const lines = types.map((t, i) => `#${i + 1}=${t}('G${i}',$,'N${i}','D${i}','OT${i}',#99,#100,'T${i}');`);
    const text = lines.join('\n');
    const bytes = new TextEncoder().encode(text);
    const refs: EntityRef[] = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      const len = new TextEncoder().encode(lines[i]).byteLength;
      refs.push({ expressId: i + 1, type: types[i], byteOffset: offset, byteLength: len, lineNumber: i + 1 });
      offset += len + 1;
    }

    const prepared = await prepareColumnarEntities(refs, false, async () => {});
    const { entityTable } = await buildColumnarEntitiesAndHierarchy({
      byteReader: bytes,
      strings: new StringTable(),
      prepared,
      relationshipGraphBuilder: new RelationshipGraphBuilder(),
      selectionRelationshipIndex: newSelectionRelationshipIndex(),
      relationshipSchemaVersion: 'IFC4X3',
      yieldIfNeeded: async () => {},
      logPhase: () => {},
    });

    for (let i = 0; i < types.length; i++) {
      const expectedHasGeom = getAttributeNamesAcrossSchemas(types[i])[6] === 'Representation';
      expect(entityTable.hasGeometry(i + 1), types[i]).toBe(expectedHasGeom);
    }
  });

  it('matches relationship-schema-slots plans and concrete lists against all 3 decoded registries', () => {
    const allEntityNames = allSchemaEntityNamesUpper();
    const versionOrder: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];

    for (const version of VERSIONS) {
      const reg = getSchemaRegistryForVersion(version);
      const byUpper = new Map(Object.keys(reg.entities).map((name) => [name.toUpperCase(), name]));
      for (const upper of allEntityNames) {
        const canonical = byUpper.get(upper);
        const expected = canonical ? oracleComputeReadPlan(reg, canonical) : undefined;
        expect(getRelationshipReadPlan(upper, version), `${version}:${upper}`).toEqual(expected);
        expect(getRelationshipSlotPlan(upper, version), `slot:${version}:${upper}`).toEqual(expected?.slots);
      }
      expect(getConcreteRelationshipTypes(version).size).toBeGreaterThan(40);
    }

    for (const upper of allEntityNames) {
      let expected: ReturnType<typeof oracleComputeReadPlan>;
      for (const version of versionOrder) {
        const reg = getSchemaRegistryForVersion(version);
        const canonical = Object.keys(reg.entities).find((name) => name.toUpperCase() === upper);
        if (!canonical) continue;
        const plan = oracleComputeReadPlan(reg, canonical);
        if (plan) {
          expected = plan;
          break;
        }
      }
      expect(getRelationshipReadPlan(upper), `union:${upper}`).toEqual(expected);
    }
    expect(getAllConcreteRelationshipTypes().size).toBeGreaterThan(50);
  });

  it('indexes both clean and exceptional relationship rows identically through lazy buildColumnarStore loading', async () => {
    const cleanIfc = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('t','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W',$,$,$,$,$,$);",
      "#3=IFCWALLTYPE('0000000000000000000003',$,'WT',$,$,$,$,$,$,.STANDARD.);",
      "#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#2),#3);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const cleanBytes = new TextEncoder().encode(cleanIfc);
    const cleanRefs = Array.from(new StepTokenizer(cleanBytes).scanEntitiesFast()).map((ref) => ({
      expressId: ref.expressId, type: ref.type, byteOffset: ref.offset, byteLength: ref.length, lineNumber: ref.line,
    }));
    const cleanStore = await buildColumnarStore(cleanBytes.buffer.slice(0), cleanRefs);
    expect(cleanStore.selectionRelationshipIndex?.unverifiedTypeRows).toEqual([]);
    expect(cleanStore.selectionRelationshipIndex?.missing).toEqual([]);

    // Lenient / malformed IfcRelDefinesByType (missing parens on RelatedObjects) triggers exceptional indexing.
    const exceptionalIfc = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('t','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W',$,$,$,$,$,$);",
      "#3=IFCWALLTYPE('0000000000000000000003',$,'WT',$,$,$,$,$,$,.STANDARD.);",
      "#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#2,'bad'),#3);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const excBytes = new TextEncoder().encode(exceptionalIfc);
    const excRefs = Array.from(new StepTokenizer(excBytes).scanEntitiesFast()).map((ref) => ({
      expressId: ref.expressId, type: ref.type, byteOffset: ref.offset, byteLength: ref.length, lineNumber: ref.line,
    }));
    const excStore = await buildColumnarStore(excBytes.buffer.slice(0), excRefs);
    expect(excStore.selectionRelationshipIndex?.unverifiedTypeRows).toEqual([4]);
    expect(excStore.selectionRelationshipIndex?.missing).toEqual([4]);
    expect(excStore.selectionRelationshipIndex?.exceptionalSubjects.get(2)).toEqual([4]);
  });

  it('preserves exact mixed-case pinned-registry semantics in getRootAttrIndices and extractRootAttributesFromEntity', () => {
    const cases = [
      'IfcMaterial',
      'IFCMATERIAL',
      'ifcmaterial',
      'Ifcmaterial',
      'IfcMATERIAL',
      'IfcWall',
      'IFCWALL',
      'ifcwall',
      'Ifcwall',
      'IfcWALL',
      'IfcBuildingStorey',
      'IfcBUILDINGSTOREY',
      'Wall',
    ];
    const attrs = Array.from({ length: 12 }, (_, i) => `V${i}`);
    for (const candidate of cases) {
      const names = getAttributeNames(candidate);
      const expected = {
        known: names.length > 0,
        globalId: names.indexOf('GlobalId'),
        name: names.indexOf('Name'),
        description: names.indexOf('Description'),
        objectType: names.indexOf('ObjectType'),
        tag: names.indexOf('Tag'),
        longName: names.indexOf('LongName'),
      };
      expect(getRootAttrIndices(candidate), candidate).toEqual(expected);

      const entity = { expressId: 1, type: candidate, attributes: attrs };
      const pick = (schemaIdx: number, fallbackIdx: number) => {
        const idx = expected.known ? schemaIdx : fallbackIdx;
        return idx >= 0 ? attrs[idx] : '';
      };
      expect(extractRootAttributesFromEntity(entity), `extract:${candidate}`).toEqual({
        globalId: pick(expected.globalId, 0),
        name: pick(expected.name, 2),
        description: pick(expected.description, 3),
        objectType: pick(expected.objectType, 4),
        tag: pick(expected.tag, 7),
      });
    }
    // Mixed-case `IfcMATERIAL` starts with `Ifc[A-Z]` so it misses the pinned registry and uses fallback positions.
    expect(getRootAttrIndices('IfcMaterial').known).toBe(true);
    expect(getRootAttrIndices('IfcMaterial').name).toBe(0);
    expect(getRootAttrIndices('IfcMATERIAL').known).toBe(false);
    expect(extractRootAttributesFromEntity({ expressId: 1, type: 'IfcMATERIAL', attributes: attrs })).toEqual({
      globalId: 'V0',
      name: 'V2',
      description: 'V3',
      objectType: 'V4',
      tag: 'V7',
    });
  });

  it('observes runtime-registered custom IFC4 subclasses of IfcWall on the main thread', async () => {
    const registry = getSchemaRegistryForVersion('IFC4');
    const wallMeta = registry.entities.IfcWall;
    const customName = 'IfcCustomWallTrim3';
    const customUpper = customName.toUpperCase();
    expect(registry.entities[customName]).toBeUndefined();

    try {
      registry.entities[customName] = {
        ...wallMeta,
        name: customName,
        parent: 'IfcWall',
        inheritanceChain: [...(wallMeta.inheritanceChain ?? []), customName],
      };

      const step = [
        'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('t','',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
        "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
        `#2=${customUpper}('0000000000000000000002',$,'CustomWall','CustomDesc','CustomObj',#99,#100,'CW-1');`,
        'ENDSEC;', 'END-ISO-10303-21;',
      ].join('\n');
      const bytes = new TextEncoder().encode(step);
      const refs: EntityRef[] = Array.from(new StepTokenizer(bytes).scanEntitiesFast()).map((ref) => ({
        expressId: ref.expressId, type: ref.type, byteOffset: ref.offset, byteLength: ref.length, lineNumber: ref.line,
      }));

      const prepared = await prepareColumnarEntities(refs, false, async () => {});
      const census = prepared.dropCensus.byClass.find((entry) => entry.type === customUpper);
      expect(census?.category).toBe('geometry');
      expect(census?.knownInSchema).toBe(true);
      expect(census?.isRootDescendant).toBe(true);

      const store = await new ColumnarParser().parseLite(bytes.buffer.slice(0), refs);
      expect(store.entities.getGlobalId(2)).toBe('0000000000000000000002');
      expect(store.entities.getName(2)).toBe('CustomWall');
      expect(store.entities.getDescription(2)).toBe('CustomDesc');
      expect(store.entities.hasGeometry(2)).toBe(true);

      expect(getRootAttrIndices(customUpper).known).toBe(true);
      expect(getRootAttrIndices(customName).known).toBe(true);
      expect(getRootAttrIndices('IfcCUSTOMWALLTRIM3').known).toBe(false);
    } finally {
      delete registry.entities[customName];
    }

    // Deleting the runtime class is observed immediately without stale cache entries.
    expect(getRootAttrIndices(customUpper).known).toBe(false);

    // An entity present in another bundled schema (e.g. IfcRoad in IFC4X3) must also fall through
    // to the live IFC4 registry rather than caching an IFC4 miss when registered on IFC4 at runtime.
    expect(getRootAttrIndices('IFCROAD').known).toBe(false);
    try {
      registry.entities.IfcRoad = { ...wallMeta, name: 'IfcRoad' };
      expect(getRootAttrIndices('IFCROAD').known).toBe(true);
      expect(getRootAttrIndices('IfcRoad').known).toBe(true);
    } finally {
      delete registry.entities.IfcRoad;
    }
    expect(getRootAttrIndices('IFCROAD').known).toBe(false);
  });
});
