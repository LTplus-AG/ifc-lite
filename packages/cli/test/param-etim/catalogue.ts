/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Invented xChange files for the importer tests. No maker, product or number in them is real. */

import { readFileSync } from 'node:fs';
import type { ImportRequest } from '../../src/param-etim/import.js';
import { gtin, type Kind } from '../param/package.js';

export const MAKER = 'Muster Testwerke';

type Values = Record<string, string | boolean>;
export interface TestFeature extends Record<string, unknown> { EtimFeatureCode: string }
export interface TestProduct {
  ProductIdentification: Record<string, unknown>;
  ProductDetails: Record<string, unknown>;
  ProductRelations?: unknown[];
  EtimClassification: {
    EtimReleaseVersion: string; EtimClassCode: string; EtimClassVersion: number; EtimFeatures: TestFeature[];
    EtimModellingClassCode: string; EtimModellingClassVersion: number;
    EtimModellingPorts: { EtimModellingPortcode: number; EtimModellingConnectionTypeCode?: string; EtimModellingFeatures: TestFeature[] }[];
  }[];
}

const feature = (code: string, values: Values): TestFeature => ({ EtimFeatureCode: code, ...values });
const num = (code: string, value: string) => feature(code, { EtimValueNumeric: value });
const val = (code: string, value: string) => feature(code, { EtimValueCode: value });
const range = (code: string, lower: string, upper: string) => feature(code, { EtimValueRangeLower: lower, EtimValueRangeUpper: upper });
export const point = (x: string, y: string, z: string) => feature('EF010979', { EtimValueCoordinateX: x, EtimValueCoordinateY: y, EtimValueCoordinateZ: z });

const CLASSES: Record<Kind, [string, number, string, number]> = {
  'charging-device': ['EC002883', 4, 'MC000481', 1],
  'duct-valve': ['EC011281', 4, 'MC000092', 3],
  'expansion-vessel': ['EC010958', 6, 'MC000037', 2],
};

const FEATURES: Record<Kind, () => [TestFeature[], Record<number, TestFeature[]>]> = {
  'charging-device': () => [
    [range('EF003840', '380', '415'), val('EF002991', 'EV000460'), val('EF025053', 'EV007010'), range('EF008200', '2.5', '10'), num('EF002136', '11')],
    { 0: [num('EF000008', '310'), num('EF000040', '455.5'), num('EF000049', '150'), point('-60', '-37.5', '0')] },
  ],
  'duct-valve': () => {
    const end = (length: string, working: string) => [val('EF000443', 'EV020338'), num('EF020311', '180'), num('EF020279', '45'), num('EF010038', '3'), num(length, '95'), num(working, '50')];
    return [[], { 0: [num('EF000015', '180'), num('EF006112', '0.6')], 1: end('EF020151', 'EF020153'), 2: end('EF020152', 'EF020154') }];
  },
  'expansion-vessel': () => [
    [num('EF000880', '90'), num('EF020449', '6'), num('EF020016', '1.5')],
    {
      0: [num('EF000040', '960'), num('EF000551', '510'), feature('EF022185', { EtimValueLogical: true })],
      1: [val('EF000443', 'EV020238'), val('EF022359', 'EV020211'), num('EF022360', '33.7'), num('EF022519', '32')],
    },
  ],
};

export function product(kind: Kind, article: string, serial: number, change?: (p: TestProduct) => void): TestProduct {
  const [ec, ecVersion, mc, mcVersion] = CLASSES[kind];
  const [own, ports] = FEATURES[kind]();
  const out: TestProduct = {
    ProductIdentification: { ManufacturerName: MAKER, ManufacturerProductNumber: article, ProductGtin: [gtin(serial)] },
    ProductDetails: { ProductStatus: 'ACTIVE', ProductDescriptions: [{ DescriptionLanguage: 'en-GB', MinimalProductDescription: `Test product ${serial}` }] },
    EtimClassification: [{
      EtimReleaseVersion: '10.0', EtimClassCode: ec, EtimClassVersion: ecVersion, EtimFeatures: own,
      EtimModellingClassCode: mc, EtimModellingClassVersion: mcVersion,
      EtimModellingPorts: Object.entries(ports).map(([code, features]) => ({ EtimModellingPortcode: Number(code), EtimModellingFeatures: features })),
    }],
  };
  change?.(out);
  return out;
}

/** The feature of a product with this code, at this port of the modelling class or in the product class. */
export function at(p: TestProduct, code: string, port?: number): TestFeature {
  const entry = p.EtimClassification[0]!;
  const list = port === undefined ? entry.EtimFeatures : entry.EtimModellingPorts.find((e) => e.EtimModellingPortcode === port)!.EtimModellingFeatures;
  return list.find((f) => f.EtimFeatureCode === code)!;
}

export function catalogue(products: unknown[], more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    SchemaVersion: '2.0', CatalogueId: 'TEST-1', CatalogueType: 'FULL', CatalogueValidityStart: '2026-01-01', Language: ['en-GB'],
    Supplier: [{ SupplierName: MAKER, Product: products }], ...more,
  };
}

/** A reference definition, or a profile under `profiles/`. */
export function fixture(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(path.startsWith('profiles/') ? `./${path}.json` : `../param/fixtures/${path}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

const ANSWERS: Record<Kind, string> = { 'charging-device': 'axes', 'duct-valve': 'inlet', 'expansion-vessel': 'height' };

/** An import with everything answered. A test takes away what it is about. */
export function request(kind: Kind, products: unknown[], change: Partial<ImportRequest> = {}): ImportRequest {
  return {
    // Through text, as a file would come in, and so that no test shares an object with another.
    catalogue: JSON.parse(JSON.stringify(catalogue(products))),
    profile: fixture(`profiles/${kind}`),
    definition: fixture(kind),
    names: { catalogue: 'catalogue.json', profile: 'profile.json', definition: 'definition.json' },
    copy: { id: `muster.example/test/${kind}`, uri: `https://muster.example/${kind}.json`, licence: 'Apache-2.0', namespace: 'example.muster' },
    package: { version: '2026.1.0', licence: 'LicenseRef-Muster', outputGrant: 'ifcx-param-output-1.0' },
    accept: [ANSWERS[kind]],
    answers: [],
    rowIds: new Map(),
    ...change,
  };
}
