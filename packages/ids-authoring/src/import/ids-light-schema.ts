/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { XsdBase } from '../ops/types.js';

/**
 * IDS-Light: the compact YAML/JSON authoring format of the IDS-Light
 * editor, one `rule` per specification. This is its JSON Schema, in the
 * subset `validateJson` reads, and the TypeScript shape it guarantees.
 */

import type { JsonSchema } from '../ops/json-schema-lite.js';

const IDS_LIGHT_DATATYPES = [
  'string', 'boolean', 'integer', 'number', 'length', 'area', 'volume', 'count', 'date', 'datetime', 'time',
  'thermaltransmittance', 'volumetricflowrate', 'power', 'electricvoltage',
] as const;
export type IdsLightDatatype = (typeof IDS_LIGHT_DATATYPES)[number];

const IDS_LIGHT_RELATIONS = [
  'IFCRELAGGREGATES', 'IFCRELASSIGNSTOGROUP', 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 'IFCRELNESTS',
  'IFCRELVOIDSELEMENT IFCRELFILLSELEMENT',
] as const;

const IDS_LIGHT_PRESENCE = ['required', 'optional', 'prohibited'] as const;
export type IdsLightPresence = (typeof IDS_LIGHT_PRESENCE)[number];

const IDS_LIGHT_VERSIONS = ['IFC2X3', 'IFC4', 'IFC4X3', 'IFC4X3_ADD2'] as const;

export interface IdsLightRequirement {
  name: string;
  datatype?: IdsLightDatatype;
  presence?: IdsLightPresence;
  allowed_values?: (string | number | boolean)[];
  pattern?: string;
  uri?: string;
  instructions?: string;
}

export interface IdsLightPartOf {
  entity: string;
  predefinedType?: string;
  relation?: (typeof IDS_LIGHT_RELATIONS)[number];
  instructions?: string;
}

export interface IdsLightClassification {
  system: string;
  value?: string;
  uri?: string;
  instructions?: string;
}

export interface IdsLightMaterial {
  value?: string;
  uri?: string;
  instructions?: string;
}

export interface IdsLightRule {
  name?: string;
  entity: string;
  predefinedType?: string;
  partOf?: IdsLightPartOf[];
  classifications?: IdsLightClassification[];
  materials?: IdsLightMaterial[];
  attributes?: IdsLightRequirement[];
  properties?: IdsLightRequirement[];
  quantities?: IdsLightRequirement[];
  requiredPartOf?: IdsLightPartOf[];
  requiredClassifications?: IdsLightClassification[];
  requiredMaterials?: IdsLightMaterial[];
  /** Legacy single classification; read as one more `classifications` entry. */
  classification?: IdsLightClassification;
}

export interface IdsLight {
  ids: {
    title?: string;
    description?: string;
    author?: string;
    date?: string;
    ifcVersion: (typeof IDS_LIGHT_VERSIONS)[number];
    rules: IdsLightRule[];
  };
}

/** xs:boolean lexical forms, read case-blind: `TRUE` under a boolean datatype means true. */
export const BOOLEAN = new Map([['true', 'true'], ['false', 'false'], ['1', 'true'], ['0', 'false']]);

/** XSD base of each IDS-Light datatype that is not text. */
export const XSD_BASE: Partial<Record<IdsLightDatatype, XsdBase>> = {
  boolean: 'xs:boolean',
  integer: 'xs:integer',
  number: 'xs:double',
  length: 'xs:double',
  area: 'xs:double',
  volume: 'xs:double',
  // IFCCOUNTMEASURE is an xs:integer in IDS.
  count: 'xs:integer',
  thermaltransmittance: 'xs:double',
  volumetricflowrate: 'xs:double',
  power: 'xs:double',
  electricvoltage: 'xs:double',
  date: 'xs:date',
  datetime: 'xs:dateTime',
  time: 'xs:time',
};

/** IDS-Light datatypes as IFC types; sheets read the same words. */
export const IFC_TYPE: Record<IdsLightDatatype, string> = {
  string: 'IFCLABEL',
  boolean: 'IFCBOOLEAN',
  integer: 'IFCINTEGER',
  number: 'IFCREAL',
  length: 'IFCLENGTHMEASURE',
  area: 'IFCAREAMEASURE',
  volume: 'IFCVOLUMEMEASURE',
  count: 'IFCCOUNTMEASURE',
  date: 'IFCDATE',
  datetime: 'IFCDATETIME',
  time: 'IFCTIME',
  thermaltransmittance: 'IFCTHERMALTRANSMITTANCEMEASURE',
  volumetricflowrate: 'IFCVOLUMETRICFLOWRATEMEASURE',
  power: 'IFCPOWERMEASURE',
  electricvoltage: 'IFCELECTRICVOLTAGEMEASURE',
};

const str: JsonSchema = { type: 'string' };
/** An empty name, value, type or pattern would match any or none: refused rather than dropped. */
const nonEmpty: JsonSchema = { type: 'string', minLength: 1 };
const list = (ref: string): JsonSchema => ({ type: 'array', minItems: 1, items: { $ref: `#/$defs/${ref}` } });

export const IDS_LIGHT_DEFS: Record<string, JsonSchema> = {
  requirement: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      name: nonEmpty,
      datatype: { enum: IDS_LIGHT_DATATYPES },
      presence: { enum: IDS_LIGHT_PRESENCE },
      allowed_values: { type: 'array', minItems: 1, items: { type: ['string', 'number', 'boolean'] } },
      pattern: nonEmpty,
      uri: str,
      instructions: str,
    },
  },
  partOf: {
    type: 'object',
    required: ['entity'],
    additionalProperties: false,
    properties: { entity: { type: 'string', minLength: 3 }, predefinedType: nonEmpty, relation: { enum: IDS_LIGHT_RELATIONS }, instructions: str },
  },
  classification: {
    type: 'object',
    required: ['system'],
    additionalProperties: false,
    properties: { system: nonEmpty, value: nonEmpty, uri: str, instructions: str },
  },
  material: {
    type: 'object',
    additionalProperties: false,
    properties: { value: nonEmpty, uri: str, instructions: str },
  },
  rule: {
    type: 'object',
    required: ['entity'],
    additionalProperties: false,
    properties: {
      name: str,
      entity: { type: 'string', minLength: 3 },
      predefinedType: nonEmpty,
      partOf: list('partOf'),
      classifications: list('classification'),
      materials: list('material'),
      attributes: list('requirement'),
      properties: list('requirement'),
      quantities: list('requirement'),
      requiredPartOf: list('partOf'),
      requiredClassifications: list('classification'),
      requiredMaterials: list('material'),
      classification: { $ref: '#/$defs/classification' },
    },
  },
};

export const IDS_LIGHT_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['ids'],
  additionalProperties: false,
  properties: {
    ids: {
      type: 'object',
      required: ['ifcVersion', 'rules'],
      additionalProperties: false,
      properties: {
        title: str,
        description: str,
        author: str,
        date: str,
        ifcVersion: { enum: IDS_LIGHT_VERSIONS },
        rules: list('rule'),
      },
    },
  },
};
