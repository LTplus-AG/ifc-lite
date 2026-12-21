/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { paramDefinitionEn } from './catalogues/param-definition.en';

type Key = keyof typeof paramDefinitionEn extends `paramDefinition.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy definition-editor catalogue; checked against it in tests. */
const shape = {
  'mode': [],
  'mode.script': [],
  'mode.definition': [],
  'open': [],
  'fromModel': [],
  'fromModel.reading': [],
  'fromModel.none': [],
  'fromModel.failed': ['reason'],
  'save': [],
  'unsaved': [],
  'editor': [],
  'empty.title': [],
  'empty.description': [],
  'replace.description': ['name'],
  'replace.confirm': [],
  'tooLarge': [],
  'fileTooLarge': ['name'],
  'unreadable': ['name'],
  'status.checking': [],
  'status.clean': [],
  'status.errors': ['count'],
  'status.notes': ['count'],
  'status.listed': ['count'],
  'status.pending': ['path'],
  'status.failed': ['reason'],
  'messages': [],
  'severity.info': [],
  'position': ['column', 'line'],
  'unsupported': ['detail'],
  'problem.end': [],
  'problem.member': [],
  'problem.colon': [],
  'problem.comma': [],
  'problem.value': [],
  'problem.trailing': [],
  'problem.control': [],
  'problem.escape': [],
  'problem.number': [],
  'problem.duplicate': [],
  'problem.depth': [],
} as const satisfies Record<Key, readonly string[]>;

export function paramDefinitionMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
