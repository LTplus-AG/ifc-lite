/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The parameter panel of a parametric IFCX occurrence (`components/viewer/param-panel/`).
 * A lazy catalogue: it registers with the panel's chunk (`lazy-catalogues.ts`).
 */
export const paramPanelEn = {
  'paramPanel.title': 'Parameters',
  'paramPanel.definition': 'Definition {id}, version {version}',
  'paramPanel.unreadable': 'The parameters cannot be shown: {reason}',
  'paramPanel.fault.unresolved': 'The file does not contain the definition {definition}, so its parameters cannot be shown.',
  'paramPanel.fault.sharedUse': 'This occurrence shares its geometry with others in a group, so it cannot be previewed alone.',
  'paramPanel.fault.authoredChild': 'This occurrence has geometry of its own that a preview would replace, so it cannot be previewed.',
  'paramPanel.fault.other': 'This occurrence cannot be evaluated: {reason}',
  'paramPanel.typeLock': 'Values with a lock belong to the type {name} and are changed there.',
  'paramPanel.typeLockUnnamed': 'Values with a lock belong to the type and are changed there.',
  'paramPanel.lock.fault': 'cannot be changed, the occurrence cannot be evaluated',
  'paramPanel.lock.type': 'locked, set by the type',
  'paramPanel.lock.reference': 'cannot be changed here',
  'paramPanel.lock.disabled': 'not used with the current values',
  'paramPanel.group.other': 'Other',
  'paramPanel.notSet': 'not set',
  'paramPanel.yes': 'yes',
  'paramPanel.no': 'no',
  'paramPanel.limits.range': '{min} to {max}',
  'paramPanel.limits.rangeStep': '{min} to {max} in steps of {step}',
  'paramPanel.limits.min': 'at least {min}',
  'paramPanel.limits.minStep': 'at least {min}, in steps of {step}',
  'paramPanel.limits.max': 'at most {max}',
  'paramPanel.limits.maxStep': 'at most {max}, in steps of {step}',
  'paramPanel.limits.step': 'in steps of {step}',
  'paramPanel.error.number': 'Enter a number.',
  'paramPanel.error.integer': 'Enter a whole number.',
  'paramPanel.error.range': 'Outside the allowed range.',
  'paramPanel.error.step': 'Between two allowed steps.',
  'paramPanel.error.choice': 'Not one of the allowed values.',
  'paramPanel.check': 'The check {id} fails.',
  'paramPanel.warning': 'Warning: {message}',
  'paramPanel.rows.title': 'Catalogue row',
  'paramPanel.rows.current': 'Current row: {row}',
  'paramPanel.rows.none': 'No row has these values.',
  'paramPanel.rows.missing': 'The file does not contain the catalogue, so its rows cannot be chosen or checked.',
  'paramPanel.rows.search': 'Search by article number or size',
  'paramPanel.rows.noMatch': 'No row matches the search.',
  'paramPanel.rows.more': { one: '{count} more row. Search to narrow the list.', other: '{count} more rows. Search to narrow the list.' },
  'paramPanel.rows.belongsTo': 'Belongs to type {name}.',
  'paramPanel.rows.otherValues': 'Needs another type: {inputs} differ.',
  'paramPanel.rows.discontinued': 'discontinued',
  'paramPanel.status.file': 'These are the values of the file.',
  'paramPanel.status.busy': 'Evaluating…',
  'paramPanel.status.shown': 'Preview. The file is not changed.',
  'paramPanel.status.invalid': 'These values cannot be used.',
  'paramPanel.status.stopped': 'Stopped before there was a result: {reason}',
  'paramPanel.status.failed': 'The values could not be evaluated: {reason}',
  'paramPanel.status.undrawable': 'The 3D view cannot show a preview for this model.',
  'paramPanel.view.file': 'The 3D view shows the geometry of the file, not these values.',
  'paramPanel.view.earlier': 'The 3D view shows the last valid values, not these.',
  'paramPanel.reset': 'Restore the values of the file',
} as const satisfies Record<string, TranslationValue>;
