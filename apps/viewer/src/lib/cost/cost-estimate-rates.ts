/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantity basis definitions, natural class defaults, and illustrative
 * placeholder unit rates for exploring the Cost panel (no external source
 * claimed — never real market prices).
 */

export type CostQuantityBasis = 'count' | 'area' | 'volume' | 'length';
export type CostGroupingMode = 'class' | 'storey-class';

export const COST_QUANTITY_BASES: readonly CostQuantityBasis[] = ['count', 'area', 'volume', 'length'];
export const COMMON_CURRENCIES: readonly string[] = ['EUR', 'USD', 'CHF', 'GBP'];

const AREA_CLASSES = new Set([
  'IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE',
  'IFCSLAB', 'IFCSLABSTANDARDCASE', 'IFCSLABELEMENTEDCASE',
  'IFCROOF', 'IFCCOVERING', 'IFCCURTAINWALL', 'IFCPLATE', 'IFCPLATESTANDARDCASE',
  'IFCPAVEMENT',
]);

const VOLUME_CLASSES = new Set([
  'IFCFOOTING', 'IFCPILE', 'IFCEARTHWORKSFILL', 'IFCCAISSONFOUNDATION', 'IFCDEEPFOUNDATION',
]);

const LENGTH_CLASSES = new Set([
  'IFCBEAM', 'IFCBEAMSTANDARDCASE', 'IFCCOLUMN', 'IFCCOLUMNSTANDARDCASE',
  'IFCMEMBER', 'IFCMEMBERSTANDARDCASE', 'IFCRAILING',
  'IFCPIPESEGMENT', 'IFCDUCTSEGMENT', 'IFCCABLESEGMENT', 'IFCCABLECARRIERSEGMENT',
]);

/** Illustrative placeholder rates only — never real market prices, no external source claimed. */
const EXAMPLE_RATES_BY_BASIS: Record<CostQuantityBasis, Record<string, number>> = {
  area: {
    IFCWALL: 180,
    IFCSLAB: 145,
    IFCROOF: 195,
    IFCCOVERING: 65,
    IFCCURTAINWALL: 420,
    IFCPLATE: 120,
    IFCPAVEMENT: 85,
  },
  volume: {
    IFCWALL: 320,
    IFCSLAB: 290,
    IFCFOOTING: 260,
    IFCPILE: 340,
    IFCCOLUMN: 380,
    IFCBEAM: 360,
  },
  length: {
    IFCBEAM: 140,
    IFCCOLUMN: 160,
    IFCMEMBER: 95,
    IFCRAILING: 180,
    IFCPIPESEGMENT: 65,
    IFCDUCTSEGMENT: 80,
    IFCCABLESEGMENT: 25,
    IFCCABLECARRIERSEGMENT: 45,
  },
  count: {
    IFCDOOR: 850,
    IFCWINDOW: 620,
    IFCSTAIR: 4200,
    IFCSTAIRFLIGHT: 2400,
    IFCRAMP: 3500,
    IFCWALL: 1200,
    IFCSLAB: 2800,
    IFCROOF: 3600,
    IFCCOLUMN: 680,
    IFCBEAM: 540,
    IFCFOOTING: 950,
    IFCFURNISHINGELEMENT: 450,
    IFCFURNITURE: 450,
    IFCSANITARYTERMINAL: 520,
    IFCLIGHTFIXTURE: 190,
  },
};

const DEFAULT_EXAMPLE_RATE: Record<CostQuantityBasis, number> = {
  count: 350,
  area: 120,
  volume: 280,
  length: 85,
};

function normalizeBaseClass(ifcClass: string): string {
  return ifcClass.toUpperCase().replace(/(STANDARDCASE|ELEMENTEDCASE)$/, '');
}

/** Pick an illustrative placeholder rate for one class and basis (no source claimed). */
export function exampleRateForClass(ifcClass: string, basis: CostQuantityBasis): number {
  const key = normalizeBaseClass(ifcClass);
  return EXAMPLE_RATES_BY_BASIS[basis][key] ?? DEFAULT_EXAMPLE_RATE[basis];
}

export function preferredBasisForClass(ifcClass: string): CostQuantityBasis {
  const upper = ifcClass.toUpperCase();
  if (AREA_CLASSES.has(upper)) return 'area';
  if (VOLUME_CLASSES.has(upper)) return 'volume';
  if (LENGTH_CLASSES.has(upper)) return 'length';
  return 'count';
}

export function basisUnitSymbol(basis: CostQuantityBasis): string {
  switch (basis) {
    case 'area': return 'm²';
    case 'volume': return 'm³';
    case 'length': return 'm';
    case 'count': return '';
  }
}
