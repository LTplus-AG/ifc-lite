/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy English catalogue for the Cost panel's empty state, estimate builder,
 * CSV import dialog, and inline unit-rate editing. Registered on demand by
 * `cost-estimate.register.ts` when `CostPanel` loads.
 */
import type { TranslationValue } from '../types';

export const costEstimateEn = {
  // Empty state
  'costEstimate.empty.loadModelTitle': 'Load a model to inspect costs',
  'costEstimate.empty.loadModelMessage': 'Open an IFC model to view {schedule} and {item} records or create a cost estimate from its elements.',
  'costEstimate.empty.loading': 'Loading cost data…',
  'costEstimate.empty.noCostTitle': 'No cost data in this model',
  'costEstimate.empty.noCostMessage': 'This model has no {schedule} or {item} records yet.',
  'costEstimate.empty.streamedTitle': 'Cost data is unavailable in streaming mode',
  'costEstimate.empty.streamedMessage': 'Models opened in read-only streaming mode cannot be inspected or edited for cost schedules.',
  'costEstimate.empty.unavailableTitle': 'Cost data unavailable',
  'costEstimate.empty.unavailableMessage': 'Load a full IFC file to inspect or author cost data.',
  'costEstimate.empty.createButton': 'Create cost estimate',
  'costEstimate.empty.importButton': 'Import CSV',
  'costEstimate.empty.helperBoth': 'Create a cost estimate groups this model’s elements with real quantities and unit rates. Import CSV loads cost rows from a spreadsheet.',
  'costEstimate.empty.helperCreateOnly': 'Create a cost estimate groups this model’s elements with real quantities and unit rates.',
  'costEstimate.empty.helperImportOnly': 'Import CSV loads cost rows from a spreadsheet into this model.',
  'costEstimate.empty.blockedIfc2x3': 'Writing cost estimates requires IFC4 or IFC4X3. IFC2X3 uses a different cost entity layout and cannot be authored here.',
  'costEstimate.empty.blockedUnsupportedSchema': 'Writing cost estimates is not supported for schema {schema}. Load an IFC4 or IFC4X3 model.',
  'costEstimate.empty.blockedNoElements': 'This model has no physical building elements to group into a cost estimate.',

  // Header actions
  'costEstimate.actions.create': 'Create cost estimate',
  'costEstimate.actions.importCsv': 'Import CSV',

  // Create dialog
  'costEstimate.dialog.title': 'Create cost estimate',
  'costEstimate.dialog.description': 'Group elements from this model, review real quantities, enter unit rates, and write an IFC cost schedule.',
  'costEstimate.dialog.modelLabel': 'Model',
  'costEstimate.dialog.scheduleNameLabel': 'Schedule name',
  'costEstimate.dialog.scheduleNameDefault': 'Cost estimate',
  'costEstimate.dialog.scheduleNameExampleDefault': 'Cost estimate (example rates)',
  'costEstimate.dialog.scheduleDescriptionExample': 'Illustrative example rates for exploring the Cost panel — not real market prices.',
  'costEstimate.dialog.currencyLabel': 'Currency',
  'costEstimate.dialog.currencyOther': 'Other…',
  'costEstimate.dialog.currencyCustomAria': 'Custom 3-letter ISO currency code',
  'costEstimate.dialog.currencyPlaceholder': 'e.g. CAD',
  'costEstimate.dialog.currencyInvalid': 'Enter a 3-letter ISO currency code such as EUR, USD, CHF, or GBP.',
  'costEstimate.dialog.groupByLabel': 'Group elements by',
  'costEstimate.dialog.groupByClass': 'IFC class',
  'costEstimate.dialog.groupByClassDesc': 'One cost item per element class',
  'costEstimate.dialog.groupByStorey': 'Storey & IFC class',
  'costEstimate.dialog.groupByStoreyDesc': 'Nest classes under each storey',
  'costEstimate.dialog.noStoreysHint': 'This model has no storeys to group by.',
  'costEstimate.dialog.noPhysicalQuantitiesHint': 'No area, volume, or length quantities were found on elements in this model. Groups default to Count; switch any row to check missing quantities.',
  'costEstimate.dialog.fillExampleRates': 'Fill in example rates',
  'costEstimate.dialog.clearRates': 'Clear rates',
  'costEstimate.dialog.exampleBanner': 'Example rates are active. These numbers are illustrative placeholders for exploring the feature — not real prices. The saved cost schedule is labelled accordingly.',
  'costEstimate.dialog.colGroup': 'Group',
  'costEstimate.dialog.colElements': 'Elements',
  'costEstimate.dialog.colBasis': 'Basis',
  'costEstimate.dialog.colQuantity': 'Quantity',
  'costEstimate.dialog.colRate': 'Unit rate',
  'costEstimate.dialog.colTotal': 'Subtotal',
  'costEstimate.dialog.basisCount': 'Count',
  'costEstimate.dialog.basisArea': 'Area (m²)',
  'costEstimate.dialog.basisVolume': 'Volume (m³)',
  'costEstimate.dialog.basisLength': 'Length (m)',
  'costEstimate.dialog.basisSelectAria': 'Quantity basis for {group}',
  'costEstimate.dialog.rateInputAria': 'Unit rate for {group}',
  'costEstimate.dialog.quantityMissing': 'Missing',
  'costEstimate.dialog.quantityMissingHint': 'No elements in this group carry this quantity. Switch basis (e.g. Count) to price it.',
  'costEstimate.dialog.quantityPartial': '{measured}/{total} measured',
  'costEstimate.dialog.unassignedStorey': 'Unassigned storey',
  'costEstimate.dialog.invalidRateHint': 'Enter a non-negative number',
  'costEstimate.dialog.summaryTotalLabel': 'Estimated total',
  'costEstimate.dialog.summaryCounts': {
    one: '{count} priced group · {elements} elements',
    other: '{count} priced groups · {elements} elements',
  },
  'costEstimate.dialog.summaryCountsPartial': {
    one: '{count} priced group · {measured} of {total} elements priced, {missing} {missingBasis}',
    other: '{count} priced groups · {measured} of {total} elements priced, {missing} {missingBasis}',
  },
  'costEstimate.dialog.missingBasisArea': 'without an area',
  'costEstimate.dialog.missingBasisVolume': 'without a volume',
  'costEstimate.dialog.missingBasisLength': 'without a length',
  'costEstimate.dialog.missingBasisMixed': 'without a quantity',
  'costEstimate.dialog.partialItemDescription': 'Partial quantity: {measured} of {total} elements priced ({missing} {missingBasis})',
  'costEstimate.dialog.summaryEnterRateHint': 'Enter at least one unit rate or use “Fill in example rates”.',
  'costEstimate.dialog.submitButton': 'Create cost estimate',
  'costEstimate.dialog.createdToast': {
    one: 'Created cost estimate with {count} item.',
    other: 'Created cost estimate with {count} items.',
  },
  'costEstimate.dialog.writeFailed': 'Could not create cost estimate: {reason}',

  // CSV import dialog
  'costEstimate.csv.title': 'Import cost CSV',
  'costEstimate.csv.description': 'Load cost items from a CSV file into this model as an IFC cost schedule.',
  'costEstimate.csv.formatHeading': 'Expected columns',
  'costEstimate.csv.formatHint': 'Required: Name or IfcClass, and Rate. Optional: Unit (count, m2, m3, m), Quantity (pulled from the model when IfcClass matches), Currency, Storey, Identification.',
  'costEstimate.csv.chooseFile': 'Choose CSV file…',
  'costEstimate.csv.downloadSample': 'Download sample CSV',
  'costEstimate.csv.scheduleNameDefault': 'Imported cost estimate',
  'costEstimate.csv.fileSelected': 'File: {name}',
  'costEstimate.csv.validSummary': {
    one: '{count} valid row ready to import',
    other: '{count} valid rows ready to import',
  },
  'costEstimate.csv.errorSummary': {
    one: '{count} row skipped with an error',
    other: '{count} rows skipped with errors',
  },
  'costEstimate.csv.warningSummary': {
    one: '{count} warning',
    other: '{count} warnings',
  },
  'costEstimate.csv.fatalEmpty': 'The CSV file needs a header row and at least one data row.',
  'costEstimate.csv.fatalColumns': 'Missing required columns: include Rate and either Name or IfcClass.',
  'costEstimate.csv.errMissingNameAndClass': 'Row {line}: provide either Name or IfcClass.',
  'costEstimate.csv.errInvalidUnit': 'Row {line}: unsupported unit “{value}” (use count, m2, m3, or m).',
  'costEstimate.csv.errInvalidQuantity': 'Row {line}: invalid quantity “{value}”.',
  'costEstimate.csv.errInvalidRate': 'Row {line}: invalid rate “{value}”.',
  'costEstimate.csv.errInvalidCurrency': 'Row {line}: invalid currency “{value}” (use a 3-letter ISO code).',
  'costEstimate.csv.warnMissingModelQuantity': 'Row {line}: {value} has no matching quantity in the model; imported without a quantity.',
  'costEstimate.csv.quantityFromModel': 'from model',
  'costEstimate.csv.submitButton': 'Import into model',
  'costEstimate.csv.importedToast': {
    one: 'Imported {count} cost item.',
    other: 'Imported {count} cost items.',
  },
  'costEstimate.csv.importFailed': 'Could not import CSV: {reason}',

  // Inline unit-rate editor in CostDetail
  'costEstimate.detail.unitRateHeading': 'Unit rate',
  'costEstimate.detail.unitRateAria': 'Edit unit rate for {item}',
  'costEstimate.detail.perUnit': 'per {unit}',
  'costEstimate.detail.perItem': 'per item',
  'costEstimate.detail.saveRate': 'Update',
  'costEstimate.detail.rateUpdated': 'Unit rate updated.',
  'costEstimate.detail.rateInvalid': 'Enter a valid non-negative rate.',
  'costEstimate.detail.rateUpdateFailed': 'Could not update unit rate: {reason}',
} as const satisfies Record<string, TranslationValue>;
