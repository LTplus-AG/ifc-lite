/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcEntityInfo } from '@ifc-lite/data';
import type { StatedAttributes } from '@ifc-lite/ifcx';
import type { TargetSchema } from './schema.js';
import { bool, enumeration, int, real, str, type StepToken } from './step-records.js';

/**
 * The IFC attributes a file may set through `ifcxparam::ifc`, as ifcx-param lists them (spec/settable-attributes.md).
 * The list is closed. A class has them when the target schema can write it and its type, and every attribute below is
 * settable wherever the schema gives it to such a class. settable-attributes.test.ts compares this with the list.
 */
type Kind = 'label' | 'text' | 'boolean' | 'integer' | 'positive' | 'number' | 'ratio' | readonly string[];

export type Member = 'type' | 'occurrence';

const DOOR_OPERATIONS = [
  'SINGLE_SWING_LEFT', 'SINGLE_SWING_RIGHT', 'DOUBLE_DOOR_SINGLE_SWING', 'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT',
  'DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT', 'DOUBLE_SWING_LEFT', 'DOUBLE_SWING_RIGHT', 'DOUBLE_DOOR_DOUBLE_SWING',
  'SLIDING_TO_LEFT', 'SLIDING_TO_RIGHT', 'DOUBLE_DOOR_SLIDING', 'FOLDING_TO_LEFT', 'FOLDING_TO_RIGHT',
  'DOUBLE_DOOR_FOLDING', 'REVOLVING', 'ROLLINGUP', 'SWING_FIXED_LEFT', 'SWING_FIXED_RIGHT', 'USERDEFINED', 'NOTDEFINED',
];
const DOOR_OPERATIONS_4X3 = [
  ...DOOR_OPERATIONS, 'DOUBLE_DOOR_LIFTING_VERTICAL', 'LIFTING_HORIZONTAL', 'LIFTING_VERTICAL_LEFT',
  'LIFTING_VERTICAL_RIGHT', 'REVOLVING_VERTICAL',
];
const PARTITIONINGS = [
  'SINGLE_PANEL', 'DOUBLE_PANEL_VERTICAL', 'DOUBLE_PANEL_HORIZONTAL', 'TRIPLE_PANEL_VERTICAL', 'TRIPLE_PANEL_BOTTOM',
  'TRIPLE_PANEL_TOP', 'TRIPLE_PANEL_LEFT', 'TRIPLE_PANEL_RIGHT', 'TRIPLE_PANEL_HORIZONTAL', 'USERDEFINED', 'NOTDEFINED',
];

const KINDS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ['Description', 'text'],
  ...['ElementType', 'ObjectType', 'UserDefinedOperationType', 'UserDefinedPartitioningType', 'BendingShapeCode', 'SteelGrade']
    .map(name => [name, 'label'] as const),
  ['ParameterTakesPrecedence', 'boolean'],
  ['NumberOfRisers', 'integer'], ['NumberOfTreads', 'integer'],
  ...[
    'OverallHeight', 'OverallWidth', 'NominalDiameter', 'NominalLength', 'BarLength', 'MeshLength', 'MeshWidth',
    'LongitudinalBarNominalDiameter', 'TransverseBarNominalDiameter', 'LongitudinalBarSpacing', 'TransverseBarSpacing',
    'SheathDiameter', 'RiserHeight', 'TreadLength', 'AnchorageSlip', 'MinCurvatureRadius',
  ].map(name => [name, 'positive'] as const),
  ...['CrossSectionArea', 'LongitudinalBarCrossSectionArea', 'TransverseBarCrossSectionArea', 'PreStress']
    .map(name => [name, 'number'] as const),
  ['FrictionCoefficient', 'ratio'],
  ['PartitioningType', PARTITIONINGS],
  ['AssemblyPlace', ['SITE', 'FACTORY', 'NOTDEFINED']],
  ['ConstructionType', ['CAST_IN_PLACE', 'COMPOSITE', 'PRECAST_CONCRETE', 'PREFAB_STEEL', 'USERDEFINED', 'NOTDEFINED']],
  ['BarSurface', ['PLAIN', 'TEXTURED']],
]);

/**
 * What the documentation of a schema or rule IFC102 of the buildingSMART validation service calls deprecated, of the
 * attributes and values above. Such an attribute is left out. A value is refused, or written as another of the same
 * enumeration when the documentation names that one instead, or written as it is when the service takes it.
 */
const DEPRECATED: Record<TargetSchema['name'], {
  attributes: RegExp; values: RegExp; replacements: ReadonlyMap<string, string>; tolerated: RegExp;
}> = {
  IFC4: {
    attributes: /^IfcTendon(?:Type)?\.(?!Description|ElementType|ObjectType|PredefinedType|Tag)/,
    values: /^IfcWall(?:Type)?\.(?:POLYGONAL|STANDARD|ELEMENTEDWALL)$/,
    replacements: new Map(),
    tolerated: /^IfcBuildingElementProxy\.(?:COMPLEX|ELEMENT|PARTIAL)$|^IfcSanitaryTerminal\.WCSEAT$/,
  },
  IFC4X3: {
    attributes: /^IfcTendon\.(?:NominalDiameter|CrossSectionArea)$/,
    values: new RegExp(`^(?:${[
      'IfcWall(?:Type)?\\.(?:POLYGONAL|STANDARD)', 'IfcBuildingElementProxy(?:Type)?\\.PROVISIONFOR(?:SPACE|VOID)',
      'IfcFireSuppressionTerminal(?:Type)?\\.SPRINKLERDEFLECTOR', 'IfcGeographicElement(?:Type)?\\.SOIL_BORING_POINT',
    ].join('|')})$`),
    replacements: new Map([
      ['IfcCableCarrierFitting.TEE', 'JUNCTION'], ['IfcCableCarrierFitting.CROSS', 'JUNCTION'],
      ['IfcCableCarrierFitting.REDUCER', 'TRANSITION'],
    ]),
    tolerated: /^IfcBuildingElementProxy\.(?:COMPLEX|ELEMENT|PARTIAL)$|^IfcSanitaryTerminal\.WCSEAT$|^IfcFooting\.CAISSON_FOUNDATION$/,
  },
};

/** The same in both schemas. The types of bars, meshes and fasteners keep their sizes. */
const DEPRECATED_ATTRIBUTES = new RegExp(`^Ifc(?:${[
  '.*\\.SteelGrade', 'StairFlight\\.(?:Number|Riser|Tread).*', 'Pile\\.ConstructionType',
  'ReinforcingBar\\.(?:NominalDiameter|BarLength|BarSurface)', 'ReinforcingMesh\\.(?:Mesh|Longitudinal|Transverse).*',
  'MechanicalFastener\\.Nominal(?:Diameter|Length)',
].join('|')})$`);

const entityOf = (schema: TargetSchema, className: string, member: Member): IfcEntityInfo | undefined => {
  const type = schema.typeEntity(className);
  return member === 'type' ? type : type && schema.occurrenceEntity(className);
};

/** Kind of an attribute that a file may set on an entity, `undefined` when it may not. */
export function settableKind(schema: TargetSchema, className: string, member: Member, attribute: string): Kind | undefined {
  const entity = entityOf(schema, className, member);
  if (!entity?.attributes.includes(attribute)) return undefined;
  if (attribute === 'PredefinedType') return entity.predefinedTypes;
  if (attribute === 'OperationType') return schema.name === 'IFC4' ? DOOR_OPERATIONS : DOOR_OPERATIONS_4X3;
  // On a type, `Tag` is the article number of the catalog entry.
  if (attribute === 'Tag') return member === 'occurrence' ? 'label' : undefined;
  return KINDS.get(attribute);
}

const LABEL_LENGTH = 255;

/** Whether the string is too long for `IfcLabel` and `IfcIdentifier`, which count code points. */
export function isTooLong(value: string): boolean {
  // Measured as it is written: a few characters are longer in NFC.
  const written = value.normalize('NFC');
  return written.length > LABEL_LENGTH && [...written].length > LABEL_LENGTH;
}

function encode(kind: Kind, value: unknown): StepToken | undefined {
  if (typeof kind !== 'string') return typeof value === 'string' && kind.includes(value) ? enumeration(value) : undefined;
  switch (kind) {
    case 'label':
    case 'text': return typeof value === 'string' ? str(value) : undefined;
    case 'boolean': return typeof value === 'boolean' ? bool(value) : undefined;
    case 'integer': return Number.isSafeInteger(value) ? int(value as number) : undefined;
    default:
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
      if (kind === 'positive' && value <= 0) return undefined;
      return kind === 'ratio' && (value < 0 || value > 1) ? undefined : real(value);
  }
}

export interface AttributeResult {
  values: Record<string, StepToken>;
  /** Attributes left out, with the reason. */
  skipped: string[];
  /** Deprecated values that are written, with the other one that stands in the output, if one does. */
  deprecated: { name: string; as: string | undefined }[];
  /** Why the entity may not be written at all. */
  fault: { code: 'enumeration' | 'stringLength'; message: string } | undefined;
}

/** The attributes that belong to the type once an occurrence has one. */
const BY_TYPE = ['PredefinedType', 'OperationType', 'UserDefinedOperationType', 'PartitioningType', 'UserDefinedPartitioningType'];

/**
 * The stated attributes of an entity as STEP values. `typedBy` holds those written on the type of an occurrence.
 */
export function statedValues(
  schema: TargetSchema, className: string, member: Member, stated: StatedAttributes, typedBy?: Readonly<Record<string, StepToken>>,
): AttributeResult {
  const result: AttributeResult = { values: {}, skipped: [], deprecated: [], fault: undefined };
  const entity = entityOf(schema, className, member);
  const deprecated = DEPRECATED[schema.name];
  for (const [name, statedValue] of Object.entries(stated)) {
    let value = statedValue;
    const kind = settableKind(schema, className, member, name);
    if (!entity || kind === undefined) {
      result.skipped.push(`${name} may not be set on ${className}`);
      continue;
    }
    if (deprecated.attributes.test(`${entity.name}.${name}`) || DEPRECATED_ATTRIBUTES.test(`${entity.name}.${name}`)) {
      result.skipped.push(`${name} of ${entity.name} is deprecated in ${schema.name}`);
      continue;
    }
    if (kind === 'label' && typeof value === 'string' && isTooLong(value)) {
      result.fault ??= { code: 'stringLength', message: `${name} has more than ${LABEL_LENGTH} characters` };
      continue;
    }
    // Before the value becomes a string: a list of one member would pass for the member.
    if (typeof kind !== 'string' && typeof value !== 'string') {
      result.skipped.push(`${name} has a value its IFC type does not take`);
      continue;
    }
    const key = typeof kind !== 'string' && `${entity.name.replace(/Type$/, '')}.${String(value)}`;
    const replacement = key && deprecated.replacements.get(key);
    if (replacement || (key && deprecated.tolerated.test(key))) {
      result.deprecated.push({ name: `${name} ${String(value)}`, as: replacement || undefined });
      value = replacement || value;
    }
    const encoded = encode(kind, value);
    if (typeof kind !== 'string' && deprecated.values.test(`${entity.name}.${String(value)}`)) {
      result.fault ??= { code: 'enumeration', message: `${name} ${String(value)} is deprecated in ${schema.name}` };
    } else if (encoded !== undefined) result.values[name] = encoded;
    else if (typeof kind !== 'string' && typeof value === 'string') {
      result.fault ??= { code: 'enumeration', message: `${name} ${value} is not in ${schema.name}` };
    } else result.skipped.push(`${name} has a value its IFC type does not take`);
  }
  const { values } = result;
  const userDefined = enumeration('USERDEFINED');
  for (const kind of ['OperationType', 'PartitioningType']) {
    if (!values[`UserDefined${kind}`] || values[kind] === userDefined) continue;
    delete values[`UserDefined${kind}`];
    result.skipped.push(`UserDefined${kind} needs ${kind} USERDEFINED`);
  }
  for (const name of typedBy ? BY_TYPE : []) {
    const type = typedBy?.[name];
    if (!values[name] || (name === 'PredefinedType' && (type ?? enumeration('NOTDEFINED')) === enumeration('NOTDEFINED'))) continue;
    if (values[name] !== type) result.skipped.push(`${name} ${values[name]} differs from ${type ?? 'none'} of the type, which decides it`);
    delete values[name];
  }
  const label = member === 'type' ? 'ElementType' : 'ObjectType';
  if (values.PredefinedType === userDefined && !values[label]) {
    result.fault ??= { code: 'enumeration', message: `PredefinedType USERDEFINED needs ${label}` };
  }
  return result;
}

/** Enumerations a type entity must have, which the export sets when the file does not. */
export function typeDefaults(schema: TargetSchema, typeEntity: string): Record<string, StepToken> {
  const has = (name: string): boolean => !!schema.entity(typeEntity)?.attributes.includes(name);
  const undefinedMember = enumeration('NOTDEFINED');
  return {
    // Optional on the two furniture types alone.
    ...(has('PredefinedType') && !/^Ifc(?:System)?Furniture(?:Element)?Type$/.test(typeEntity) && { PredefinedType: undefinedMember }),
    ...(has('OperationType') && { OperationType: undefinedMember }),
    ...(has('PartitioningType') && { PartitioningType: undefinedMember }),
    ...(has('AssemblyPlace') && { AssemblyPlace: undefinedMember }),
    ...(has('ParameterTakesPrecedence') && { ParameterTakesPrecedence: bool(false) }),
  };
}
