/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 and IFC4.3 export of IFCX files with ifcx-param data: types, occurrences, stored geometry, placements, values,
 * catalog entries, ports and materials, from the file alone, or with solids from an evaluator. The rules are the
 * export mapping of ifcx-param (docs/export-ifc4.md).
 */

import { fileSchemaIdentifier, generateHeader } from '@ifc-lite/data';
import { readEvaluatedExportScene, readExportScene, type DefinitionEvaluator, type ExportIssue, type ExportScene, type IfcxFile } from '@ifc-lite/ifcx';
import { append } from './append.js';
import { Placements } from './frames.js';
import { nodeGuid, roleGuid } from './identity.js';
import { MaterialWriter } from './materials.js';
import { planExport, type Occurrence, type PlannedAccessory, type WrittenType } from './plan.js';
import { writePorts } from './ports.js';
import { VALUES_SET, writeSets } from './properties.js';
import { ReferenceWriter } from './references.js';
import { targetSchema, type ExportSchemaName, type TargetSchema } from './schema.js';
import { ShapeWriter } from './shapes.js';
import { StandardSets } from './standard-sets.js';
import { enumeration, list, str, StepRecords, type StepToken } from './step-records.js';
import { nameOf, SpatialStructure } from './structure.js';
import { Units } from './units.js';

export interface ParametricIfcxExportOptions {
  /** `IFC4` is IFC4 ADD2 TC1, and `IFC4X3` is IFC4.3 ADD2. */
  schema: ExportSchemaName;
  /**
   * Write extruded and revolved solids where the definitions make them, and not the triangles that the file stores.
   * `ifcxParamEvaluator` of `@ifc-lite/ifcx` makes one of the package `ifcx-param`. Everything but the geometry stays
   * the same, except that an instance whose evaluation has another `sourceHash` than its record is left out too.
   */
  evaluator?: DefinitionEvaluator;
}

export interface ParametricIfcxExportResult {
  /** The STEP file. */
  content: string;
  entityCount: number;
  /**
   * Every node, value and edge that is not in the file, except for what says how the file was made, such as embedded
   * definitions and bake stamps. An empty list means that nothing else was left out.
   */
  issues: ExportIssue[];
}

/** `<company> - <application> - <version>`, where the first two have no dash. The version is that of the mapping. */
const APPLICATION = 'ifclite ifcx export';
const VERSION = '1.0.0';

const DATE_TIME = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-][01]\d:?[0-5]\d)?$/;

/** Whether the text is a date and time by ISO 8601 of a day that exists. */
function isDateTime(value: string): boolean {
  const day = DATE_TIME.exec(value)?.[1];
  const date = new Date(`${day}T00:00:00Z`);
  // A day such as 30 February parses, as one in March.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

/** The name of a project whose file has no id, since IFC requires one. */
const NO_ID = 'model';

function headerOf({ header, projectPath, issues }: ExportScene, schema: TargetSchema): string {
  const { id = NO_ID, author = '' } = header;
  let { timestamp } = header;
  if (timestamp === undefined || !isDateTime(timestamp)) {
    // The validation service refuses an empty one, and the time of the export would make two exports differ.
    timestamp = '1970-01-01T00:00:00Z';
    issues.push({ path: projectPath, code: 'notMapped', message: `The time stamp of the file is no date and time, and is written as ${timestamp}`, effect: 'loss' });
  }
  if (header.id === undefined) {
    issues.push({ path: projectPath, code: 'notMapped', message: `The header of the file has no id, so the project and the file are named ${id}`, effect: 'loss' });
  }
  return generateHeader({
    description: schema.name === 'IFC4' ? 'ViewDefinition [ReferenceView_V1.2]' : 'ViewDefinition [ReferenceView]',
    schema: fileSchemaIdentifier(schema.name),
    filename: `${id}.ifc`, author, timeStamp: timestamp,
    preprocessorVersion: `${APPLICATION} ${VERSION}`, originatingSystem: `LTplus AG - ${APPLICATION} - ${VERSION}`,
  });
}

/**
 * Write the layers of one IFCX model, the weakest first, as an IFC4 or IFC4.3 STEP file. Without an `evaluator` the
 * geometry is what the file stores, and only where its digest matches. An instance whose stored geometry and values can
 * disagree is left out. `issues` names everything that is.
 *
 * The result is a promise because tables of the target schema load on demand. It rejects when the file has no
 * `IfcProject`, or a spatial node with a transform IFC cannot hold, and when two entities would have one GlobalId.
 */
export async function exportParametricIfcx(
  layers: readonly IfcxFile[], { schema: name, evaluator }: ParametricIfcxExportOptions,
): Promise<ParametricIfcxExportResult> {
  const schema = targetSchema(name);
  const scene = evaluator ? await readEvaluatedExportScene(layers, evaluator) : readExportScene(layers);
  const { types, occurrences, materials } = planExport(scene, schema, await StandardSets.load(schema));

  const records = new StepRecords(schema);
  const units = new Units(records);
  const placements = new Placements(records);
  const shapes = new ShapeWriter(records, placements);
  const report = (path: string, code: ExportIssue['code'], message: string, effect: ExportIssue['effect'] = 'loss'): void => {
    scene.issues.push({ path, code, message, effect });
  };
  const madeOf = new MaterialWriter(records, scene.materials, (path, message) => report(path, 'notMapped', message));
  const references = new ReferenceWriter(records);
  const project = records.add('IfcProject', {
    GlobalId: nodeGuid(scene.projectPath), Name: nameOf(scene.header.id ?? NO_ID, scene.projectPath, report),
    RepresentationContexts: list([shapes.context]), UnitsInContext: units.reference,
  });
  const structure = new SpatialStructure(records, placements, project, scene, report);

  /** The attributes of a node as it states them. One of them is a pressure. */
  const attributesOf = ({ attributes }: Pick<WrittenType, 'attributes'>): Record<string, StepToken> => {
    if (attributes.PreStress) units.use('IfcPressureMeasure');
    return attributes;
  };

  const declared: StepToken[] = [];
  const typeEntities = new Map<WrittenType, StepToken>();
  const maps = new Map<WrittenType, ReturnType<ShapeWriter['maps']>>();
  const accessoryTypes = new Map<PlannedAccessory, StepToken>();
  for (const written of types) {
    const { type, entityName, sets, accessories, occurrences: [first], mapped } = written;
    const { path, library, catalog: { articleNumber } } = type;
    if (mapped) maps.set(written, shapes.maps(first.shapes, first.element.envelopeKinds));
    const typeMaps = maps.get(written)?.map(({ map }) => map);
    const propertySets = writeSets(records, units, path, sets).map(set => set.entity);
    const entity = records.add(entityName, {
      ...attributesOf(written), GlobalId: nodeGuid(path), Name: str(type.name), HasPropertySets: propertySets.length ? list(propertySets) : undefined,
      Tag: articleNumber === undefined ? undefined : str(articleNumber), RepresentationMaps: typeMaps && list(typeMaps),
    });
    typeEntities.set(written, entity);
    declared.push(entity);
    if (written.ported) writePorts(records, units, placements, first.ports, { anchor: path, entity, mirrored: false });
    if (written.materials) madeOf.associate(path, entity, entityName, written.materials);
    references.classify(path, entity, type.classifications);
    if (library) references.library(path, entity, library);
    for (const accessory of accessories) {
      const { id, articleNumber: tag } = accessory;
      const accessoryType = records.add('IfcDiscreteAccessoryType', {
        GlobalId: roleGuid(path, `#accessory/${id}`), Name: str(id), Tag: tag === undefined ? undefined : str(tag), PredefinedType: enumeration('NOTDEFINED'),
        HasPropertySets: accessory.sets.length ? list(writeSets(records, units, path, accessory.sets, `#accessory/${id}`).map(set => set.entity)) : undefined,
      });
      accessoryTypes.set(accessory, accessoryType);
      declared.push(accessoryType);
    }
  }
  if (declared.length) {
    records.add('IfcRelDeclares', {
      GlobalId: roleGuid(scene.projectPath, '#declares'), RelatingContext: project, RelatedDefinitions: list(declared),
    });
  }

  const entities = new Map<Occurrence, { entity: StepToken; placement: StepToken }>();
  const generated = new Map<Occurrence, StepToken[]>();
  for (const occurrence of occurrences) {
    const { element, host, type, frame, sets, ports } = occurrence;
    const { path, library } = element;
    const typeMaps = type && maps.get(type);
    const placement = placements.local(host ? entities.get(host)?.placement : structure.placementOf(element.spatial), frame.matrix);
    const entity = records.add(occurrence.entityName, {
      ...attributesOf(occurrence), GlobalId: nodeGuid(path), Name: str(element.name), ObjectPlacement: placement,
      Representation: typeMaps ? shapes.mapped(typeMaps) : shapes.own(occurrence.shapes, frame.mirrored, element.envelopeKinds),
    });
    entities.set(occurrence, { entity, placement });
    if (host && element.generated) append(generated, host, entity);
    else structure.contain(entity, element);
    for (const { name: set, entity: definition } of writeSets(records, units, path, sets)) {
      records.add('IfcRelDefinesByProperties', {
        GlobalId: roleGuid(path, set === VALUES_SET ? '#definesByProperties' : `#pset/${set}/definesByProperties`),
        RelatedObjects: list([entity]), RelatingPropertyDefinition: definition,
      });
    }
    writePorts(records, units, placements, ports, { anchor: path, entity, placement, mirrored: frame.mirrored });
    if (!type?.materials) madeOf.associate(path, entity, occurrence.entityName, occurrence.materials);
    if (library) references.library(path, entity, library);
  }

  const accessories = new Map<PlannedAccessory, StepToken[]>();
  for (const occurrence of occurrences) {
    const { entity, placement } = entities.get(occurrence)!;
    const { path } = occurrence.element;
    const parts = generated.get(occurrence) ?? [];
    for (const accessory of occurrence.type?.accessories ?? []) {
      const part = records.add('IfcDiscreteAccessory', {
        GlobalId: roleGuid(path, `#accessory/${accessory.id}`), Name: str(accessory.id), ObjectPlacement: placements.local(placement),
      });
      append(accessories, accessory, part);
      parts.push(part);
    }
    if (parts.length) records.add('IfcRelAggregates', { GlobalId: roleGuid(path, '#aggregates'), RelatingObject: entity, RelatedObjects: list(parts) });
  }
  for (const [written, entity] of typeEntities) {
    const { type: { path }, occurrences: typed } = written;
    if (!typed.length) continue;
    records.add('IfcRelDefinesByType', {
      GlobalId: roleGuid(path, '#definesByType'), RelatingType: entity, RelatedObjects: list(typed.map(occurrence => entities.get(occurrence)!.entity)),
    });
    for (const accessory of written.accessories) {
      records.add('IfcRelDefinesByType', {
        GlobalId: roleGuid(path, `#accessory/${accessory.id}/definesByType`), RelatingType: accessoryTypes.get(accessory),
        RelatedObjects: list(accessories.get(accessory)!),
      });
    }
  }
  structure.finish();
  materials.finish(madeOf.written);
  units.finish();

  return {
    content: `${headerOf(scene, schema)}DATA;\n${records.data()}\nENDSEC;\nEND-ISO-10303-21;\n`,
    entityCount: records.count,
    issues: scene.issues,
  };
}
