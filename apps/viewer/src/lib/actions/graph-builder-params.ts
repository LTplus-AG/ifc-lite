/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The reviewed Cost and Structural proposals' resolved params, narrowed to the
 * canonical builders' typed inputs. The proposal parsers bound and check JSON
 * types; this adds the closed vocabularies each builder's type names. Every
 * vocabulary is a record keyed by the builder's own union, so the compiler
 * keeps it complete. Schema-specific rules (MODULO, integer measures, USERDEFINED
 * ObjectType, IFC enumerations) stay with the builders and the structural writer.
 */
import type {
  CostItemParams, CostQuantityParams, CostScheduleParams, CostValueParams,
  StructuralCurveMemberInStoreParams, StructuralLoadGroupInStoreParams, StructuralPointConnectionInStoreParams,
} from '@ifc-lite/create';
import { isRecord } from '@/lib/check-authoring/proposal-json';

type Params = Readonly<Record<string, unknown>>;
type Vocabulary<T extends string> = Readonly<Record<T, true>>;

const fail = (key: string, value: unknown, detail: string): never => {
  throw new Error(`${key} '${typeof value === 'string' ? value : JSON.stringify(value)}' ${detail}`);
};
const oneOf = <T extends string>(vocabulary: Vocabulary<T>) => (value: unknown, key: string): T | undefined => {
  const member = (item: unknown): item is T => typeof item === 'string' && Object.hasOwn(vocabulary, item);
  return value === undefined || member(value) ? value : fail(key, value, `is not one of ${Object.keys(vocabulary).join(', ')}`);
};
const text = (value: unknown, key: string): string | undefined => value === undefined || typeof value === 'string' ? value : fail(key, value, 'is not native text');
const number = (value: unknown, key: string): number | undefined =>
  value === undefined || (typeof value === 'number' && Number.isFinite(value)) ? value : fail(key, value, 'is not a finite number');
const ids = (value: unknown, key: string): number[] | undefined => value === undefined
  || (Array.isArray(value) && value.every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) ? value : fail(key, value, 'is not a list of resolved expressIds');
const point = (value: unknown, key: string): [number, number, number] => Array.isArray(value) && value.length === 3
  && value.every(component => typeof component === 'number' && Number.isFinite(component)) ? [value[0], value[1], value[2]] : fail(key, value, 'is not three finite components');
const required = <T>(value: T | undefined, key: string): T => value ?? fail(key, value, 'is required');
/** Builders read absent and undefined alike, but the params stay exactly the keys the proposal supplied. */
const defined = <T extends object>(params: T): T => {
  const copy = { ...params };
  for (const [key, value] of Object.entries(copy)) if (value === undefined) Reflect.deleteProperty(copy, key);
  return copy;
};

const costScheduleType = oneOf<NonNullable<CostScheduleParams['PredefinedType']>>({ BUDGET: true, COSTPLAN: true, ESTIMATE: true, TENDER: true,
  PRICEDBILLOFQUANTITIES: true, UNPRICEDBILLOFQUANTITIES: true, SCHEDULEOFRATES: true, USERDEFINED: true, NOTDEFINED: true });
const costItemType = oneOf<NonNullable<CostItemParams['PredefinedType']>>({ USERDEFINED: true, NOTDEFINED: true });
const arithmeticOperator = oneOf<NonNullable<CostValueParams['ArithmeticOperator']>>({ ADD: true, DIVIDE: true, MODULO: true, MULTIPLY: true, SUBTRACT: true });
const measureType = oneOf<NonNullable<CostValueParams['AppliedValue']>['Type']>({ IfcMonetaryMeasure: true, IfcAreaMeasure: true, IfcVolumeMeasure: true,
  IfcLengthMeasure: true, IfcMassMeasure: true, IfcTimeMeasure: true, IfcCountMeasure: true, IfcNumericMeasure: true, IfcRatioMeasure: true, IfcReal: true, IfcInteger: true });
const quantityKind = oneOf<CostQuantityParams['Kind']>({ IfcQuantityLength: true, IfcQuantityArea: true, IfcQuantityVolume: true, IfcQuantityWeight: true,
  IfcQuantityTime: true, IfcQuantityCount: true, IfcQuantityNumber: true });

const rooted = (p: Params) => ({ Description: text(p.Description, 'Description'), ObjectType: text(p.ObjectType, 'ObjectType') });

export function costScheduleParams(p: Params): CostScheduleParams {
  return defined({ ...rooted(p), Name: required(text(p.Name, 'Name'), 'Name'), Identification: text(p.Identification, 'Identification'),
    PredefinedType: costScheduleType(p.PredefinedType, 'PredefinedType'), Status: text(p.Status, 'Status'),
    SubmittedOn: text(p.SubmittedOn, 'SubmittedOn'), UpdateDate: text(p.UpdateDate, 'UpdateDate') });
}

export function costItemParams(p: Params): CostItemParams {
  return defined({ ...rooted(p), Name: required(text(p.Name, 'Name'), 'Name'), Identification: text(p.Identification, 'Identification'),
    PredefinedType: costItemType(p.PredefinedType, 'PredefinedType'), CostValues: ids(p.CostValues, 'CostValues'), CostQuantities: ids(p.CostQuantities, 'CostQuantities') });
}

export function costValueParams(p: Params): CostValueParams {
  const applied = p.AppliedValue;
  if (applied !== undefined && !isRecord(applied)) fail('AppliedValue', applied, 'is not a typed measure');
  return defined({ Name: text(p.Name, 'Name'), Description: text(p.Description, 'Description'),
    AppliedValue: isRecord(applied) ? { Type: required(measureType(applied.Type, 'AppliedValue.Type'), 'AppliedValue.Type'),
      Value: required(number(applied.Value, 'AppliedValue.Value'), 'AppliedValue.Value') } : undefined,
    AppliedValueRef: number(p.AppliedValueRef, 'AppliedValueRef'), UnitBasis: number(p.UnitBasis, 'UnitBasis'),
    ApplicableDate: text(p.ApplicableDate, 'ApplicableDate'), FixedUntilDate: text(p.FixedUntilDate, 'FixedUntilDate'),
    Category: text(p.Category, 'Category'), Condition: text(p.Condition, 'Condition'),
    ArithmeticOperator: arithmeticOperator(p.ArithmeticOperator, 'ArithmeticOperator'), Components: ids(p.Components, 'Components') });
}

export function costQuantityParams(p: Params): CostQuantityParams {
  return defined({ Kind: required(quantityKind(p.Kind, 'Kind'), 'Kind'), Name: required(text(p.Name, 'Name'), 'Name'), Value: required(number(p.Value, 'Value'), 'Value'),
    Description: text(p.Description, 'Description'), Unit: number(p.Unit, 'Unit'), Formula: text(p.Formula, 'Formula') });
}

const memberType = oneOf<NonNullable<StructuralCurveMemberInStoreParams['PredefinedType']>>({ RIGID_JOINED_MEMBER: true, PIN_JOINED_MEMBER: true,
  CABLE: true, TENSION_MEMBER: true, COMPRESSION_MEMBER: true, USERDEFINED: true, NOTDEFINED: true });
const loadGroupType = oneOf<NonNullable<StructuralLoadGroupInStoreParams['PredefinedType']>>({ LOAD_GROUP: true, LOAD_CASE: true, LOAD_COMBINATION: true,
  USERDEFINED: true, NOTDEFINED: true });
const actionType = oneOf<StructuralLoadGroupInStoreParams['ActionType']>({ PERMANENT_G: true, VARIABLE_Q: true, EXTRAORDINARY_A: true, USERDEFINED: true, NOTDEFINED: true });
const actionSource = oneOf<StructuralLoadGroupInStoreParams['ActionSource']>({ DEAD_LOAD_G: true, COMPLETION_G1: true, LIVE_LOAD_Q: true, SNOW_S: true,
  WIND_W: true, PRESTRESSING_P: true, SETTLEMENT_U: true, TEMPERATURE_T: true, EARTHQUAKE_E: true, FIRE: true, IMPULSE: true, IMPACT: true,
  TRANSPORT: true, ERECTION: true, PROPPING: true, SYSTEM_IMPERFECTION: true, SHRINKAGE: true, CREEP: true, LACK_OF_FIT: true, BUOYANCY: true,
  ICE: true, CURRENT: true, WAVE: true, RAIN: true, BRAKES: true, USERDEFINED: true, NOTDEFINED: true });
const structural = (p: Params) => ({ ...rooted(p), Name: text(p.Name, 'Name'), GlobalId: text(p.GlobalId, 'GlobalId') });
const stiffness = (value: unknown, key: string): boolean | number | undefined => typeof value === 'boolean' ? value : number(value, key);

export function structuralCurveMemberParams(p: Params): StructuralCurveMemberInStoreParams {
  return defined({ ...structural(p), Start: point(p.Start, 'Start'), End: point(p.End, 'End'), PredefinedType: memberType(p.PredefinedType, 'PredefinedType') });
}

export function structuralPointConnectionParams(p: Params): StructuralPointConnectionInStoreParams {
  const condition = p.BoundaryCondition;
  if (condition !== undefined && !isRecord(condition)) fail('BoundaryCondition', condition, 'is not a native boundary condition');
  const field = (key: string) => isRecord(condition) ? condition[key] : undefined;
  return defined({ ...structural(p), Position: point(p.Position, 'Position'), BoundaryCondition: isRecord(condition) ? defined({ Name: text(field('Name'), 'BoundaryCondition.Name'),
    TranslationalStiffnessX: stiffness(field('TranslationalStiffnessX'), 'TranslationalStiffnessX'),
    TranslationalStiffnessY: stiffness(field('TranslationalStiffnessY'), 'TranslationalStiffnessY'),
    TranslationalStiffnessZ: stiffness(field('TranslationalStiffnessZ'), 'TranslationalStiffnessZ'),
    RotationalStiffnessX: stiffness(field('RotationalStiffnessX'), 'RotationalStiffnessX'),
    RotationalStiffnessY: stiffness(field('RotationalStiffnessY'), 'RotationalStiffnessY'),
    RotationalStiffnessZ: stiffness(field('RotationalStiffnessZ'), 'RotationalStiffnessZ') }) : undefined });
}

export function structuralLoadGroupParams(p: Params): StructuralLoadGroupInStoreParams {
  const weights = p.SelfWeightCoefficients === undefined ? undefined : point(p.SelfWeightCoefficients, 'SelfWeightCoefficients');
  return defined({ ...structural(p), PredefinedType: loadGroupType(p.PredefinedType, 'PredefinedType'),
    ActionType: required(actionType(p.ActionType, 'ActionType'), 'ActionType'), ActionSource: required(actionSource(p.ActionSource, 'ActionSource'), 'ActionSource'),
    Coefficient: number(p.Coefficient, 'Coefficient'), Purpose: text(p.Purpose, 'Purpose'), SelfWeightCoefficients: weights });
}
