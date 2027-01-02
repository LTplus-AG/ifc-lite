/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The LCA panel (#13356, `components/viewer/lca/`): impacts of the loaded
 * models' materials from a KBOB edition, what-if overrides, colour by impact.
 * Indicator units stay literal (kg CO2-eq, UBP, kWh oil-eq).
 */
export const lcaPanelEn = {
  'lcaPanel.title': 'Life cycle assessment',
  'lcaPanel.edition': 'Dataset: {source} {version}',
  'lcaPanel.loading': 'Matching materials…',
  'lcaPanel.error': 'The assessment failed: {message}',
  'lcaPanel.retry': 'Try again',
  'lcaPanel.rowPartial': { one: '{count} share not calculated', other: '{count} shares not calculated' },
  'lcaPanel.empty': 'The loaded models have no physical elements to assess.',
  'lcaPanel.indicator.label': 'Indicator',
  'lcaPanel.indicator.gwp': 'GWP',
  'lcaPanel.indicator.ubp21': 'UBP',
  'lcaPanel.indicator.pe': 'Primary energy',
  'lcaPanel.colourBy': 'Colour by impact',
  'lcaPanel.undo': 'Undo what-if',
  'lcaPanel.redo': 'Redo what-if',
  'lcaPanel.clearOverrides': 'Remove all what-ifs',
  'lcaPanel.total': 'Total',
  'lcaPanel.partial': { one: '{count} share was not calculated, so the total is partial.', other: '{count} shares were not calculated, so the total is partial.' },
  'lcaPanel.gaps.title': 'Not calculated',
  'lcaPanel.assumedEqualShares': 'Where proportions were missing, the calculation assumed equal shares ({count} calculated).',
  'lcaPanel.gap.unresolved': 'Material assignments conflict or cannot be read',
  'lcaPanel.gap.incomplete': 'No material volumes',
  'lcaPanel.gap.noQuantity': 'No volume',
  'lcaPanel.gap.unassigned': 'No KBOB match',
  'lcaPanel.gap.unknownCode': 'Unknown KBOB code',
  'lcaPanel.gap.unitMismatch': 'Volume does not convert to the KBOB unit',
  'lcaPanel.gap.massRange': 'KBOB gives a density range',
  'lcaPanel.gap.invalidQuantity': 'Invalid quantity',
  'lcaPanel.gap.overflow': 'Too large to sum',
  'lcaPanel.col.material': 'Material',
  'lcaPanel.col.entry': 'KBOB entry',
  'lcaPanel.col.impact': 'Impact',
  'lcaPanel.unnamed': '(no material)',
  'lcaPanel.unmatched': 'No match',
  'lcaPanel.elements': { one: '{count} element', other: '{count} elements' },
  'lcaPanel.select': 'Select the elements of {material}',
  'lcaPanel.whatIf.badge': 'what-if',
  'lcaPanel.whatIf.edit': 'What-if for {material}',
  'lcaPanel.whatIf.entry': 'Use KBOB entry',
  'lcaPanel.whatIf.factor': 'Quantity factor',
  'lcaPanel.whatIf.factorInvalid': 'Enter a number of 0 or more.',
  'lcaPanel.whatIf.apply': 'Apply',
  'lcaPanel.whatIf.remove': 'Remove',
  'lcaPanel.whatIf.cancel': 'Cancel',
  'lcaPanel.legend.credit': 'Credit (0 or less)',
  'lcaPanel.legend.unquantified': 'Not fully calculated',
  'lcaPanel.legend.notAssessed': 'Not assessed',
  'lcaPanel.legend.upTo': 'up to {value}',
  'panelNoModel.line.lca': 'Assess the model\'s materials with KBOB data and try what-ifs. Load a model to assess it.',
} as const;
