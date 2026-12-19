/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What makes `CodeEditor` a definition editor: JSON, and the evaluator's
 * messages as marks. F8 and Shift-F8 step through the messages.
 */

import { json } from '@codemirror/lang-json';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { linter, lintGutter, nextDiagnostic, previousDiagnostic } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { DefinitionMessage } from '@/lib/param-definition/check';
import type { DefinitionChecker } from '@/lib/param-definition/check-client';
import { definitionLintSource } from '@/lib/param-definition/lint-source';

const CHECK_DELAY_MS = 300;

/**
 * Names quieter than values, in tokens that follow the theme. The editor's
 * default style is for light backgrounds only: its dark red strings, which is
 * most of a definition, are hardly legible on dark, and an underline takes
 * their colour.
 */
const tones = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--color-muted-foreground)' },
  { tag: [tags.string, tags.number, tags.bool, tags.null], color: 'var(--color-foreground)' },
]);

/** An error is ink, never red (IFClite): the line's shape carries the severity, as the icon does in the list. */
const marks = EditorView.theme({
  '.cm-lintRange': { backgroundImage: 'none', textUnderlineOffset: '3px' },
  '.cm-lintRange-error': { textDecoration: 'underline wavy var(--color-foreground)' },
  '.cm-lintRange-info': { textDecoration: 'underline dotted var(--color-muted-foreground)' },
  '.cm-lintRange-active': { backgroundColor: 'var(--color-accent)' },
  '.cm-lintPoint-error:after': { borderBottomColor: 'var(--color-foreground)' },
  '.cm-lintPoint-info:after': { borderBottomColor: 'var(--color-muted-foreground)' },
  '.cm-diagnostic': { borderLeft: '3px solid var(--color-foreground)', padding: '4px 8px' },
  '.cm-diagnostic-info': { borderLeftColor: 'var(--color-muted-foreground)' },
  '.cm-gutter-lint': { width: '1em' },
  '.cm-gutter-lint .cm-gutterElement': { padding: '0 2px' },
  '.cm-lint-marker': { content: 'none', width: '8px', height: '8px', marginTop: '6px', borderRadius: '50%' },
  '.cm-lint-marker-error': { backgroundColor: 'var(--color-foreground)' },
  '.cm-lint-marker-info': { border: '1px solid var(--color-muted-foreground)' },
});

export interface DefinitionLanguageOptions {
  checker: DefinitionChecker;
  label: string;
  wording: (message: DefinitionMessage) => string;
  /** The editor once it exists, null when it goes. */
  onView: (view: EditorView | null) => void;
}

export function definitionLanguage({ checker, label, wording, onView }: DefinitionLanguageOptions): Extension {
  return [
    json(),
    syntaxHighlighting(tones),
    linter(definitionLintSource(checker, wording), { delay: CHECK_DELAY_MS }),
    lintGutter(),
    keymap.of([{ key: 'F8', run: nextDiagnostic, shift: previousDiagnostic }]),
    EditorView.contentAttributes.of({ 'aria-label': label }),
    marks,
    ViewPlugin.define((view) => {
      onView(view);
      return { destroy: () => onView(null) };
    }),
  ];
}
