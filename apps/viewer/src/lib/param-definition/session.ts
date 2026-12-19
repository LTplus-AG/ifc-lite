/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The definition open in the code editor. Its own store, loaded with the
 * editor: the text outlives the panel closing, floating or popping out, and
 * nothing here reaches a loaded model.
 */

import { create } from 'zustand';
import type { DefinitionCheck } from './check.js';

export type DefinitionStatus = 'checking' | 'checked' | 'tooLarge' | 'failed';

export interface DefinitionSession {
  /** A new one for every document opened, so the editor starts a fresh undo history. */
  openId: number;
  /** Counts every request to replace the document, so a slower, older one can tell that it lost. */
  request: number;
  /** File name to save under; null when nothing is open. */
  name: string | null;
  text: string;
  savedText: string;
  /** Definitions its pins may refer to: the others embedded in the model it was copied from. */
  documents: readonly string[];
  status: DefinitionStatus;
  check: DefinitionCheck | null;
  failure: string | null;
}

const EMPTY: DefinitionSession = {
  openId: 0, request: 0, name: null, text: '', savedText: '', documents: [], status: 'checking', check: null, failure: null,
};

export const useDefinitionSession = create<DefinitionSession>(() => EMPTY);

/**
 * Starts replacing the document, which ends every earlier attempt. The result
 * says whether this one is still the newest; ask it after each wait.
 */
export function requestDefinition(): () => boolean {
  const request = useDefinitionSession.getState().request + 1;
  useDefinitionSession.setState({ request });
  return () => useDefinitionSession.getState().request === request;
}

export function openDefinition(name: string, text: string, documents: readonly string[] = []): void {
  // The editor holds `\n` only; keeping the file's own breaks would read as an unsaved edit.
  const normal = text.replace(/\r\n?/g, '\n');
  useDefinitionSession.setState(({ openId, request }) => ({ ...EMPTY, openId: openId + 1, request, name, text: normal, savedText: normal, documents }));
}

/** An edit. The last check no longer describes the text, so the status says so before the next one starts. */
export function setDefinitionText(text: string): void {
  useDefinitionSession.setState((state) => (state.text === text ? state : { text, status: 'checking' }));
}
export const markDefinitionSaved = (): void => useDefinitionSession.setState(({ text }) => ({ savedText: text }));
export const isDefinitionDirty = ({ text, savedText }: DefinitionSession): boolean => text !== savedText;

type Outcome = Partial<Pick<DefinitionSession, 'status' | 'check' | 'failure'>>;

/** Record what a check of `text` found, unless the document has moved on since. */
export function recordDefinitionCheck(text: string, outcome: Outcome): void {
  useDefinitionSession.setState((state) => (state.text === text ? outcome : state));
}
