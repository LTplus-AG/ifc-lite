/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The parametric definition mode of the code editor (`components/viewer/definition/`).
 * A lazy catalogue: it loads and registers with the Script panel
 * (`lazy-catalogues.ts`), so it adds nothing to the page's first load.
 */
export const paramDefinitionEn = {
  'paramDefinition.mode': 'Code to edit',
  'paramDefinition.mode.script': 'Script',
  'paramDefinition.mode.definition': 'Parametric definition',
  'paramDefinition.open': 'Open definition file',
  'paramDefinition.fromModel': 'Copy from model',
  'paramDefinition.fromModel.reading': 'Reading the model…',
  'paramDefinition.fromModel.none': 'The loaded IFCX models embed no definitions.',
  'paramDefinition.fromModel.failed': 'Could not read the definitions: {reason}',
  'paramDefinition.save': 'Save as file',
  'paramDefinition.unsaved': 'unsaved changes',
  'paramDefinition.editor': 'Definition text',
  'paramDefinition.empty.title': 'No definition open',
  'paramDefinition.empty.description': 'Open an ifcx-param definition (JSON) to edit its text and see its errors. The loaded model is not changed.',
  'paramDefinition.replace.description': '{name} has unsaved changes. Opening another definition discards them.',
  'paramDefinition.replace.confirm': 'Discard and open',
  'paramDefinition.tooLarge': 'The definition is larger than 4 MiB, the most that can be checked.',
  'paramDefinition.fileTooLarge': '{name} was not opened: it is larger than 4 MiB.',
  'paramDefinition.unreadable': '{name} was not opened: it is not UTF-8 text.',
  'paramDefinition.status.checking': 'Checking…',
  'paramDefinition.status.clean': 'No errors',
  'paramDefinition.status.errors': { one: '{count} error', other: '{count} errors' },
  'paramDefinition.status.notes': { one: '{count} note', other: '{count} notes' },
  'paramDefinition.status.listed': 'The first {count} are listed.',
  'paramDefinition.status.pending': 'The check stopped at {path} because it needed too much time or memory, so the result is not known.',
  'paramDefinition.status.failed': 'The check could not run: {reason}',
  'paramDefinition.messages': 'Messages',
  'paramDefinition.severity.info': 'Note',
  'paramDefinition.position': 'Line {line}, column {column}',
  'paramDefinition.unsupported': 'Not supported by this evaluator yet: {detail}',
  'paramDefinition.problem.end': 'The JSON text ends too early',
  'paramDefinition.problem.member': 'Expected a member name in double quotes',
  'paramDefinition.problem.colon': 'Expected ":" after the member name',
  'paramDefinition.problem.comma': 'Expected "," or the closing bracket',
  'paramDefinition.problem.value': 'Expected a JSON value',
  'paramDefinition.problem.trailing': 'Unexpected text after the end of the document',
  'paramDefinition.problem.control': 'Line breaks and control characters need an escape in a string',
  'paramDefinition.problem.escape': 'Invalid escape in a string',
  'paramDefinition.problem.number': 'The number is too large',
  'paramDefinition.problem.duplicate': 'This member name is used twice in the same object',
  'paramDefinition.problem.depth': 'The document nests deeper than 600 levels',
} as const satisfies Record<string, TranslationValue>;
