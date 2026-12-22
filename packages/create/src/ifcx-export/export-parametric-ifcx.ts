/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 and IFC4.3 export of IFCX files with ifcx-param data: types, occurrences, stored geometry and placements,
 * from the file alone. The rules are the export mapping of ifcx-param (docs/export-ifc4.md).
 */

import { fileSchemaIdentifier, generateHeader } from '@ifc-lite/data';
import {
  readExportScene, type ExportElement, type ExportIssue, type ExportScene, type ExportType, type IfcxFile,
} from '@ifc-lite/ifcx';
import { append } from './append.js';
import { frameOf, inMirroredParent, Placements, type Frame } from './frames.js';
import { nodeGuid, roleGuid } from './identity.js';
import { targetSchema, type ExportSchemaName, type TargetSchema } from './schema.js';
import { isTooLong, statedValues, typeDefaults, type AttributeResult } from './settable-attributes.js';
import { shapesKey, shapesOf, ShapeWriter } from './shapes.js';
import { DERIVED, enumeration, list, str, StepRecords, type StepToken } from './step-records.js';
import { nameOf, SpatialStructure } from './structure.js';

export interface ParametricIfcxExportOptions {
  /** `IFC4` is IFC4 ADD2 TC1, and `IFC4X3` is IFC4.3 ADD2. */
  schema: ExportSchemaName;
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

/** An occurrence that will be written, with the parts of its record that are settled. */
interface Occurrence {
  element: ExportElement;
  entityName: string;
  host: Occurrence | undefined;
  type: WrittenType | undefined;
  frame: Frame;
  attributes: Record<string, StepToken>;
  shapes: ReturnType<typeof shapesOf>;
}

interface WrittenType {
  type: ExportType;
  entityName: string;
  attributes: Record<string, StepToken>;
  occurrences: Occurrence[];
  /** Set when the occurrences share the maps of the type. */
  mapped: boolean;
}

type Fault = { code: ExportIssue['code']; message: string };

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

function headerOf({ header, projectPath, issues }: ExportScene, schema: TargetSchema): string {
  const { id, author = '' } = header;
  let { timestamp } = header;
  if (timestamp === undefined || !isDateTime(timestamp)) {
    // The validation service refuses an empty one, and the time of the export would make two exports differ.
    timestamp = '1970-01-01T00:00:00Z';
    issues.push({ path: projectPath, code: 'notMapped', message: `The time stamp of the file is no date and time, and is written as ${timestamp}`, effect: 'loss' });
  }
  if (id === undefined) {
    issues.push({ path: projectPath, code: 'notMapped', message: 'The header of the file has no id, so the project has no name', effect: 'notice' });
  }
  return generateHeader({
    description: schema.name === 'IFC4' ? 'ViewDefinition [ReferenceView_V1.2]' : 'ViewDefinition [ReferenceView]',
    schema: fileSchemaIdentifier(schema.name),
    filename: `${id ?? 'model'}.ifc`, author, timeStamp: timestamp,
    preprocessorVersion: `${APPLICATION} ${VERSION}`, originatingSystem: `LTplus AG - ${APPLICATION} - ${VERSION}`,
  });
}

/** Decide what is written before anything is, since a type that fails takes its occurrences with it. */
function plan(scene: ExportScene, schema: TargetSchema): { types: WrittenType[]; occurrences: Occurrence[] } {
  const drop = (path: string, { code, message }: Fault): void => { scene.issues.push({ path, code, message, effect: 'dropped' }); };
  const lose = (path: string, code: ExportIssue['code'], message: string): void => { scene.issues.push({ path, code, message, effect: 'loss' }); };

  /** Report what a written type or occurrence has not, or has as something else than the file states. */
  const settle = (path: string, className: string, { skipped, deprecated }: AttributeResult): void => {
    const as = schema.writtenForDeprecated(className);
    const written = [...as === undefined ? [] : [{ name: className, as: as === className ? undefined : as }], ...deprecated];
    for (const { name, as: other } of written) {
      scene.issues.push({ path, code: 'deprecated', message: `${name} is deprecated in ${schema.name} and written as ${other ?? 'it is'}`, effect: other === undefined ? 'notice' : 'loss' });
    }
    for (const message of skipped) lose(path, 'attribute', message);
  };

  const types = new Map<string, WrittenType>();
  for (const type of scene.types) {
    const entity = schema.typeEntity(type.className);
    if (!entity) {
      drop(type.path, { code: 'classNotInSchema', message: `${type.className} has no type entity in ${schema.name}, or is deprecated there` });
      continue;
    }
    const stated = statedValues(schema, type.className, 'type', type.attributes);
    const { values, fault } = stated;
    const tooLong = [type.name, type.tag ?? ''].some(isTooLong);
    if (fault || tooLong) {
      drop(type.path, fault ?? { code: 'stringLength', message: 'The name or article number has more than 255 characters' });
      continue;
    }
    settle(type.path, type.className, stated);
    types.set(type.path, {
      type, entityName: entity.name, occurrences: [], mapped: false, attributes: { ...typeDefaults(schema, entity.name), ...values },
    });
  }

  const written = new Map<ExportElement, Occurrence>();
  for (const element of scene.elements) {
    const { path, className, typePath } = element;
    const host = element.host && written.get(element.host);
    const frame = frameOf(host?.frame.mirrored ? inMirroredParent(element.matrix) : element.matrix);
    const type = typePath === undefined ? undefined : types.get(typePath);
    // By the entities that are written, so that a class and the one that replaces it still match.
    const mistyped = type && schema.typeEntity(className)?.name !== type.entityName;
    const stated = statedValues(schema, className, 'occurrence', element.attributes, type?.attributes);
    const entity = schema.occurrenceEntity(className);
    const problem = ((): Fault | undefined => {
      if (element.host && !host) return { code: 'notInProject', message: `${element.host.path}, which it belongs to, is not written` };
      if (!entity) return { code: 'classNotInSchema', message: `${className} is not in ${schema.name}, or abstract or deprecated there` };
      if (element.fault) return element.fault;
      if (typePath !== undefined && !types.has(typePath)) return { code: 'typeNotWritten', message: `The type ${typePath} is not written` };
      if (mistyped) return { code: 'typeNotWritten', message: `Its class is ${className} and that of its type ${types.get(typePath!)!.type.className}, and IFC types an occurrence by its own class alone` };
      if (!frame) return { code: 'placement', message: 'The transform is no rotation, mirror and translation' };
      if (isTooLong(element.name)) return { code: 'stringLength', message: 'The name has more than 255 characters' };
      return stated.fault;
    })();
    if (problem || !frame || !entity) {
      if (problem) drop(path, problem);
      continue;
    }
    settle(path, className, stated);
    const shapes = shapesOf(element, (code, message) => lose(path, code, message));
    const occurrence: Occurrence = { element, entityName: entity.name, host, type, frame, attributes: stated.values, shapes };
    written.set(element, occurrence);
    type?.occurrences.push(occurrence);
  }
  for (const type of types.values()) {
    const [first] = type.occurrences;
    type.mapped = !!first?.shapes.length
      && type.occurrences.every(({ frame, shapes }) => !frame.mirrored && shapesKey(shapes) === shapesKey(first.shapes));
  }
  return { types: [...types.values()], occurrences: [...written.values()] };
}

/** Metre, radian, square metre and cubic metre. */
function siUnits(records: StepRecords): StepToken {
  const units = [['LENGTHUNIT', 'METRE'], ['PLANEANGLEUNIT', 'RADIAN'], ['AREAUNIT', 'SQUARE_METRE'], ['VOLUMEUNIT', 'CUBIC_METRE']];
  return records.add('IfcUnitAssignment', {
    Units: list(units.map(([UnitType, Name]) => records.add('IfcSIUnit', {
      Dimensions: DERIVED, UnitType: enumeration(UnitType), Name: enumeration(Name),
    }))),
  });
}

/**
 * Write the layers of one IFCX model, the weakest first, as an IFC4 or IFC4.3 STEP file. Nothing is evaluated: the
 * geometry is what the file stores, and only where its digest matches. An instance whose stored geometry and values
 * can disagree is left out. `issues` names everything that is.
 *
 * The result is a promise because tables of the target schema load on demand. It rejects when the file has no
 * `IfcProject`, or a spatial node with a transform IFC cannot hold, and when two entities would have one GlobalId.
 */
export async function exportParametricIfcx(
  layers: readonly IfcxFile[], { schema: name }: ParametricIfcxExportOptions,
): Promise<ParametricIfcxExportResult> {
  const schema = targetSchema(name);
  const scene = readExportScene(layers);
  const { types, occurrences } = plan(scene, schema);

  const records = new StepRecords(schema);
  const placements = new Placements(records);
  const shapes = new ShapeWriter(records, placements);
  const report = (path: string, code: ExportIssue['code'], message: string): void => {
    scene.issues.push({ path, code, message, effect: 'loss' });
  };
  const project = records.add('IfcProject', {
    GlobalId: nodeGuid(scene.projectPath), Name: scene.header.id === undefined ? undefined : nameOf(scene.header.id, scene.projectPath, report),
    RepresentationContexts: list([shapes.context]), UnitsInContext: siUnits(records),
  });
  const structure = new SpatialStructure(records, placements, project, scene, report);

  const typeEntities = new Map<WrittenType, StepToken>();
  const maps = new Map<WrittenType, ReturnType<ShapeWriter['maps']>>();
  for (const written of types) {
    const { type, entityName, attributes, occurrences: [first], mapped } = written;
    if (mapped) maps.set(written, shapes.maps(first.shapes, first.element.envelopeKinds));
    const typeMaps = maps.get(written)?.map(({ map }) => map);
    typeEntities.set(written, records.add(entityName, {
      ...attributes, GlobalId: nodeGuid(type.path), Name: str(type.name),
      Tag: type.tag === undefined ? undefined : str(type.tag), RepresentationMaps: typeMaps && list(typeMaps),
    }));
  }
  if (typeEntities.size) {
    records.add('IfcRelDeclares', {
      GlobalId: roleGuid(scene.projectPath, '#declares'), RelatingContext: project, RelatedDefinitions: list([...typeEntities.values()]),
    });
  }

  const entities = new Map<Occurrence, { entity: StepToken; placement: StepToken }>();
  const generated = new Map<Occurrence, StepToken[]>();
  for (const occurrence of occurrences) {
    const { element, host, type, frame, attributes } = occurrence;
    const typeMaps = type && maps.get(type);
    const placement = placements.local(host ? entities.get(host)?.placement : structure.placementOf(element.spatial), frame.matrix);
    const entity = records.add(occurrence.entityName, {
      ...attributes, GlobalId: nodeGuid(element.path), Name: str(element.name), ObjectPlacement: placement,
      Representation: typeMaps ? shapes.mapped(typeMaps) : shapes.own(occurrence.shapes, frame.mirrored, element.envelopeKinds),
    });
    entities.set(occurrence, { entity, placement });
    if (host && element.generated) append(generated, host, entity);
    else structure.contain(entity, element.spatial);
  }
  for (const [host, children] of generated) {
    records.add('IfcRelAggregates', {
      GlobalId: roleGuid(host.element.path, '#aggregates'), RelatingObject: entities.get(host)!.entity, RelatedObjects: list(children),
    });
  }
  for (const [written, entity] of typeEntities) {
    if (!written.occurrences.length) continue;
    records.add('IfcRelDefinesByType', {
      GlobalId: roleGuid(written.type.path, '#definesByType'), RelatingType: entity,
      RelatedObjects: list(written.occurrences.map(occurrence => entities.get(occurrence)!.entity)),
    });
  }
  structure.finish();

  return {
    content: `${headerOf(scene, schema)}DATA;\n${records.data()}\nENDSEC;\nEND-ISO-10303-21;\n`,
    entityCount: records.count,
    issues: scene.issues,
  };
}
