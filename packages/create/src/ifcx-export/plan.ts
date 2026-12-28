/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What an export writes. It is settled before the first record, so whatever keeps an entity out takes nothing else with it. */

import type { ExportAccessory, ExportElement, ExportIssue, ExportScene, ExportType } from '@ifc-lite/ifcx';
import { frameOf, inMirroredParent, type Frame } from './frames.js';
import { Materials, type MaterialUse } from './materials.js';
import { settlePorts, type PlannedPort } from './ports.js';
import { catalogSets, settleValues, type Fault, type PropertySet } from './properties.js';
import { referenceFault } from './references.js';
import type { TargetSchema } from './schema.js';
import { isTooLong, statedValues, typeDefaults, type AttributeResult } from './settable-attributes.js';
import { shapesKey, shapesOf } from './shapes.js';
import type { StandardSets } from './standard-sets.js';
import type { StepToken } from './step-records.js';

/** An occurrence that will be written, with the parts of its record that are settled. */
export interface Occurrence {
  element: ExportElement;
  entityName: string;
  host: Occurrence | undefined;
  type: WrittenType | undefined;
  frame: Frame;
  attributes: Record<string, StepToken>;
  shapes: ReturnType<typeof shapesOf>;
  sets: PropertySet[];
  ports: PlannedPort[];
  materials: MaterialUse[];
}

export interface PlannedAccessory extends Pick<ExportAccessory, 'id' | 'articleNumber'> {
  sets: PropertySet[];
}

export interface WrittenType {
  type: ExportType;
  entityName: string;
  attributes: Record<string, StepToken>;
  sets: PropertySet[];
  accessories: PlannedAccessory[];
  occurrences: Occurrence[];
  /** Set when the occurrences share the maps of the type. */
  mapped: boolean;
  /** Set when the type has the ports of its occurrences too. */
  ported: boolean;
  /** What the type is made of, `undefined` when its occurrences say so themselves. */
  materials: MaterialUse[] | undefined;
}

export interface Plan {
  types: WrittenType[];
  occurrences: Occurrence[];
  materials: Materials;
}

export function planExport(scene: ExportScene, schema: TargetSchema, standards: StandardSets): Plan {
  const drop = (path: string, { code, message }: Fault): void => { scene.issues.push({ path, code, message, effect: 'dropped' }); };
  const materials = new Materials(scene.materials, (path, message) => { scene.issues.push({ path, code: 'notMapped', message, effect: 'loss' }); });

  /** Collect what a written type or occurrence has not, or has as something else than the file states. */
  const settle = (issues: ExportIssue[], path: string, className: string, { skipped, deprecated }: AttributeResult, unfit: readonly string[]): void => {
    const as = schema.writtenForDeprecated(className);
    const written = [...as === undefined ? [] : [{ name: className, as: as === className ? undefined : as }], ...deprecated];
    for (const { name, as: other } of written) {
      issues.push({ path, code: 'deprecated', message: `${name} is deprecated in ${schema.name} and written as ${other ?? 'it is'}`, effect: other === undefined ? 'notice' : 'loss' });
    }
    for (const message of skipped) issues.push({ path, code: 'attribute', message, effect: 'loss' });
    // The value is in the output, though not where the definition puts it.
    for (const message of unfit) issues.push({ path, code: 'value', message, effect: 'loss' });
  };

  const typeIssues = new Map<WrittenType, ExportIssue[]>();
  const planType = (type: ExportType): WrittenType | Fault => {
    const { className, catalog, row } = type;
    const entity = schema.typeEntity(className);
    if (!entity) return { code: 'classNotInSchema', message: `${className} has no type entity in ${schema.name}, or is deprecated there` };
    if (type.fault) return type.fault;
    const stated = statedValues(schema, className, 'type', type.attributes);
    const objectType = stated.values.ElementType && typeof type.attributes.ElementType === 'string' ? type.attributes.ElementType : undefined;
    const target = { className: entity.name.replace(/Type$/, ''), member: 'type', predefinedType: stated.values.PredefinedType, objectType } as const;
    const catalogLosses: string[] = [];
    const catalogProperties = catalogSets(catalog, row, schema.name, message => catalogLosses.push(message));
    const { sets, fault, unfit } = settleValues(type.values, catalogProperties, target, standards);
    const long = [type.name, catalog.articleNumber ?? ''].some(isTooLong) ? 'The name or article number'
      : catalog.accessories.some(({ id, articleNumber = '' }) => isTooLong(id) || isTooLong(articleNumber)) ? 'The id or article number of an accessory' : undefined;
    const problem = stated.fault ?? (long === undefined ? undefined : { code: 'stringLength', message: `${long} has more than 255 characters` } as const)
      ?? fault ?? referenceFault(type.library, type.classifications);
    if (problem) return problem;
    const issues: ExportIssue[] = [];
    settle(issues, type.path, className, stated, [...catalogLosses, ...unfit]);
    const planned: WrittenType = {
      type, entityName: entity.name, attributes: { ...typeDefaults(schema, entity.name), ...stated.values }, sets, occurrences: [], mapped: false, ported: false, materials: undefined,
      accessories: catalog.accessories.map(({ id, articleNumber, gtin, text }) =>
        ({ id, articleNumber, sets: catalogSets({ manufacturer: catalog.manufacturer, articleNumber, gtin, text }, undefined, schema.name,
          message => issues.push({ path: type.path, code: 'value', message: `Accessory ${id}: ${message}`, effect: 'loss' })) })),
    };
    typeIssues.set(planned, issues);
    return planned;
  };

  const types = new Map<string, WrittenType>();
  for (const type of scene.types) {
    const planned = planType(type);
    if ('code' in planned) drop(type.path, planned);
    else types.set(type.path, planned);
  }

  const written = new Map<ExportElement, Occurrence>();
  const occurrenceIssues = new Map<Occurrence, ExportIssue[]>();
  const occurrenceMaterialLosses = new Map<Occurrence, [string, string][]>();
  for (const element of scene.elements) {
    const { path, className, typePath } = element;
    const host = element.host && written.get(element.host);
    const frame = frameOf(host?.frame.mirrored ? inMirroredParent(element.matrix) : element.matrix);
    const type = typePath === undefined ? undefined : types.get(typePath);
    // By the entities that are written, so that a class and the one that replaces it still match.
    const mistyped = type && schema.typeEntity(className)?.name !== type.entityName;
    const stated = statedValues(schema, className, 'occurrence', element.attributes, type?.attributes);
    const entity = schema.occurrenceEntity(className);
    const predefinedType = stated.values.PredefinedType ?? type?.attributes.PredefinedType;
    const objectType = stated.values.ObjectType && typeof element.attributes.ObjectType === 'string' ? element.attributes.ObjectType
      : type?.attributes.ElementType && typeof type.type.attributes.ElementType === 'string' ? type.type.attributes.ElementType : undefined;
    const settled = settleValues(element.values, [], { className: entity?.name ?? className, member: 'occurrence', predefinedType, objectType }, standards);
    const ports = settlePorts(element.ports, schema);
    const problem = ((): Fault | undefined => {
      if (element.host && !host) return { code: 'notInProject', message: `${element.host.path}, which it belongs to, is not written` };
      if (!entity) return { code: 'classNotInSchema', message: `${className} is not in ${schema.name}, or abstract or deprecated there` };
      if (element.fault) return element.fault;
      if (typePath !== undefined && !types.has(typePath)) return { code: 'typeNotWritten', message: `The type ${typePath} is not written` };
      if (mistyped) return { code: 'typeNotWritten', message: `Its class is ${className} and that of its type ${types.get(typePath!)!.type.className}, and IFC types an occurrence by its own class alone` };
      if (!frame) return { code: 'placement', message: 'The transform is no rotation, mirror and translation' };
      if (isTooLong(element.name)) return { code: 'stringLength', message: 'The name has more than 255 characters' };
      return stated.fault ?? settled.fault ?? ports.fault ?? referenceFault(element.library);
    })();
    if (problem || !frame || !entity) {
      if (problem) drop(path, problem);
      continue;
    }
    const issues: ExportIssue[] = [];
    const materialLosses: [string, string][] = [];
    settle(issues, path, className, stated, settled.unfit);
    for (const message of ports.lost) issues.push({ path, code: 'port', message, effect: 'loss' });
    const shapes = shapesOf(element, (code, message) => issues.push({ path, code, message, effect: 'loss' }));
    const occurrence: Occurrence = {
      element, entityName: entity.name, host, type, frame, attributes: stated.values, shapes, sets: settled.sets, ports: ports.ports,
      materials: materials.of(element, shapes, type?.type, (at, message) => materialLosses.push([at, message])),
    };
    written.set(element, occurrence);
    occurrenceIssues.set(occurrence, issues);
    occurrenceMaterialLosses.set(occurrence, materialLosses);
    type?.occurrences.push(occurrence);
  }

  const faulty = new Map<ExportElement, Fault>();
  for (const [path, planned] of types) {
    const fault = shareMaterials(planned, materials);
    if (!fault) continue;
    drop(path, fault);
    types.delete(path);
    for (const { element } of planned.occurrences) faulty.set(element, { code: 'typeNotWritten', message: `The type ${path} is not written` });
  }
  // Hosts stand before what they host.
  for (const { element, host, type, materials: uses } of written.values()) {
    const fault = faulty.get(element) ?? (type?.materials ? undefined : materials.fault(uses))
      ?? (host && !written.has(host.element) ? { code: 'notInProject', message: `${host.element.path}, which it belongs to, is not written` } as const : undefined);
    if (!fault) continue;
    drop(element.path, fault);
    written.delete(element);
  }
  for (const [path, type] of types) {
    type.occurrences = type.occurrences.filter(({ element }) => written.has(element));
    type.materials = undefined;
    const materialLosses: [string, string][] = [];
    const fault = shareMaterials(type, materials, (at, message) => materialLosses.push([at, message]));
    if (fault) {
      drop(path, fault);
      types.delete(path);
      continue;
    }
    scene.issues.push(...typeIssues.get(type) ?? []);
    for (const [at, message] of materialLosses) materials.lose(at, message);
    const [first] = type.occurrences;
    const isSame = (key: (occurrence: Occurrence) => string): boolean =>
      type.occurrences.every(occurrence => !occurrence.frame.mirrored && key(occurrence) === key(first));
    type.mapped = !!first?.shapes.length && isSame(({ shapes }) => shapesKey(shapes));
    type.ported = !!first?.ports.length && isSame(({ ports }) => JSON.stringify(ports));
  }
  for (const occurrence of written.values()) {
    scene.issues.push(...occurrenceIssues.get(occurrence) ?? []);
    for (const [at, message] of occurrenceMaterialLosses.get(occurrence) ?? []) materials.lose(at, message);
  }
  return { types: [...types.values()], occurrences: [...written.values()], materials };
}

/** Give the type what all its occurrences are made of. Returns why the type may then not be written. */
function shareMaterials(planned: WrittenType, materials: Materials, lose?: (path: string, message: string) => void): Fault | undefined {
  const { type, occurrences } = planned;
  const own = materials.usable(type.path, type.material, lose);
  const [first] = occurrences;
  const key = (uses: readonly MaterialUse[]): string => JSON.stringify(uses.map(({ part, path }) => [part, path]));
  if (!first) planned.materials = own === undefined ? [] : [{ part: undefined, path: own }];
  else if (occurrences.every(occurrence => key(occurrence.materials) === key(first.materials))) planned.materials = first.materials;
  if (first && own !== undefined && !occurrences.every(({ materials: uses }) => uses.length && uses.every(({ path }) => path === own))) {
    lose?.(type.path, `Its material ${materials.name(own)} is not written, since not everything of its occurrences is made of it`);
  }
  return planned.materials && materials.fault(planned.materials);
}
