/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reference definitions with data packages of invented products. No maker, product or number in them is real. */

import { readFileSync } from 'node:fs';

export type Kind = 'charging-device' | 'duct-valve' | 'expansion-vessel';

export function reference(kind: Kind): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`./fixtures/${kind}.json`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

const of = (u: string, sizes: Record<string, string>) => Object.fromEntries(Object.entries(sizes).map(([id, q]) => [id, { q, u }]));
const none = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, null]));

/** The input cells of one product of each kind. */
const INPUTS: Record<Kind, () => Record<string, unknown>> = {
  'charging-device': () => ({
    ...of('mm', { width: '310', height: '455.5', depth: '150', cableX: '-60', cableY: '37.5', cableZ: '0' }), ...of('V', { voltageMin: '380', voltageMax: '415' }),
    ...of('mm2', { conductorMin: '2.5', conductorMax: '10' }), ...of('kW', { power: '11' }),
    supply: { enum: 'Supply', member: 'ac' }, phases: { enum: 'Phases', member: 'three' }, ...none('ratedCurrent', 'voltageNominal'),
  }),
  'duct-valve': () => of('mm', { diameter: '180', plate: '0.6', dn1: '180', insert1: '45', rim1: '3', length1: '95', working1: '50', dn2: '180', insert2: '45', rim2: '3', length2: '95', working2: '50' }),
  'expansion-vessel': () => ({
    ...of('mm', { height: '960', diameter: '510', pipeDiameter: '33.7', connectionLength: '32' }), ...of('bar', { maxPressure: '6', gasPressure: '1.5' }), ...of('l', { volume: '90' }),
    withLegs: true, connection: { enum: 'Connection', member: 'outerR' }, tradeSize: { enum: 'TradeSize', member: 'in1' },
    ...none('boltAngle', 'boltCircle', 'boltCount', 'boltHole', 'faceDiameter', 'faceHeight', 'flangeDiameter', 'flangeThickness', 'legRadius', 'rimDiameter', 'rimHeight', 'wallThickness'),
  }),
};

/** A GTIN with its check digit, from the range that GS1 keeps for examples. */
export function gtin(serial: number): string {
  const body = `952${String(serial).padStart(9, '0')}`;
  const sum = [...body].reverse().reduce((total, d, i) => total + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** The columns and rows of a package with one row for each product number. */
export function catalogueRows(kind: Kind, articles: readonly string[]): { columns: Record<string, unknown>; rows: Record<string, Record<string, unknown>> } {
  const others = { articleNumber: 'article', name: 'text', ...Object.fromEntries(['gln', 'gtin', 'status', 'successor', 'validFrom', 'validTo'].map((role) => [role, role])) };
  return {
    columns: Object.fromEntries([...Object.keys(INPUTS[kind]()).map((id) => [id, 'input']), ...Object.entries(others)].map(([id, role]) => [id, { role }])),
    rows: Object.fromEntries(articles.map((articleNumber, i) => [articleNumber.replace(/[^A-Za-z0-9_]/g, '_'), {
      ...INPUTS[kind](), articleNumber, name: { 'en-GB': `Test product ${i + 1}` }, gtin: gtin(i + 1), status: 'active', ...none('gln', 'successor', 'validFrom', 'validTo'),
    }])),
  };
}

/** A reference definition and a data package of it, as `param batch` reads them. */
export function packaged(kind: Kind, articles: readonly string[]): { definition: Record<string, unknown>; package: Record<string, unknown> } {
  const definition = reference(kind);
  const { products } = definition.tables as { products: { catalog: string } };
  return {
    definition,
    package: {
      form: 'canonical', kind: 'package', id: products.catalog, version: '2026.1.0', for: definition.id, language: 'ifcx-param/1.0',
      licence: 'LicenseRef-Muster', outputGrant: 'ifcx-param-output-1.0', ...catalogueRows(kind, articles),
    },
  };
}
