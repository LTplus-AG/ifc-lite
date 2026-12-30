/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { paramPanelEn } from './catalogues/param-panel.en';

type Key = keyof typeof paramPanelEn extends `paramPanel.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy parameter panel catalogue; checked against it in tests. */
const shape = {
  'title': [],
  'definition': ['id', 'version'],
  'unreadable': ['reason'],
  'fault.unresolved': ['definition'],
  'fault.sharedUse': [],
  'fault.authoredChild': [],
  'fault.other': ['reason'],
  'typeLock': ['name'],
  'typeLockUnnamed': [],
  'lock.fault': [],
  'lock.type': [],
  'lock.reference': [],
  'lock.disabled': [],
  'group.other': [],
  'notSet': [],
  'yes': [],
  'no': [],
  'limits.range': ['max', 'min'],
  'limits.rangeStep': ['max', 'min', 'step'],
  'limits.min': ['min'],
  'limits.minStep': ['min', 'step'],
  'limits.max': ['max'],
  'limits.maxStep': ['max', 'step'],
  'limits.step': ['step'],
  'error.draftUnset': ['id'],
  'error.number': [],
  'error.integer': [],
  'error.range': [],
  'error.step': [],
  'error.choice': [],
  'check': ['id'],
  'warning': ['message'],
  'rows.title': [],
  'rows.current': ['row'],
  'rows.none': [],
  'rows.missing': [],
  'rows.search': [],
  'rows.noMatch': [],
  'rows.more': ['count'],
  'rows.belongsTo': ['name'],
  'rows.otherValues': ['inputs'],
  'rows.discontinued': [],
  'status.file': [],
  'status.busy': [],
  'status.shown': [],
  'status.invalid': [],
  'status.stopped': ['reason'],
  'status.failed': ['reason'],
  'status.undrawable': [],
  'view.file': [],
  'view.earlier': [],
  'apply': [],
  'applying': [],
  'applied': [],
  'local': [],
  'restoreDraft': [],
  'cancel': [],
  'undo': [],
  'applyError': ['reason'],
  'reset': [],
} as const satisfies Record<Key, readonly string[]>;

export function paramPanelMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
