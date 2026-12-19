/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The editor's lint source. CodeMirror calls it 300 ms after the last change;
 * it records the outcome for the message list and returns the same messages as
 * editor marks. CodeMirror drops marks for a document that has changed since,
 * and `recordDefinitionCheck` does the same for the list.
 */

import type { Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import { exceedsDefinitionLimit, type DefinitionMessage } from './check.js';
import type { DefinitionChecker } from './check-client.js';
import { recordDefinitionCheck, useDefinitionSession } from './session.js';

export function definitionLintSource(
  checker: Pick<DefinitionChecker, 'check'>,
  wording: (message: DefinitionMessage) => string,
): (view: Pick<EditorView, 'state'>) => Promise<readonly Diagnostic[]> {
  return async (view) => {
    const text = view.state.doc.toString();
    if (exceedsDefinitionLimit(text)) {
      recordDefinitionCheck(text, { status: 'tooLarge', check: null, failure: null });
      return [];
    }
    recordDefinitionCheck(text, { status: 'checking' });
    try {
      const check = await checker.check(text, useDefinitionSession.getState().documents);
      if (!check || view.state.doc.toString() !== text) return [];
      recordDefinitionCheck(text, { status: 'checked', check, failure: null });
      return check.messages.map((message) => ({
        from: message.from, to: message.to, severity: message.severity, message: wording(message),
      }));
    } catch (error) {
      recordDefinitionCheck(text, { status: 'failed', check: null, failure: error instanceof Error ? error.message : String(error) });
      return [];
    }
  };
}
