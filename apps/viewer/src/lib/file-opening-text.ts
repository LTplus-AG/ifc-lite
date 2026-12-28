/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the user reads while a file is opened, and why one could not be opened (#14777).
 * Its catalogue is part of the first load, so it holds nothing else.
 */

import { fileOpeningEn } from '@/i18n/catalogues/file-opening.en';
import { registerEnglish } from '@/i18n/registry';
import { refusal, shownRefusal, type Refusal, type RefusalMessage, type Translate } from './refusal';

registerEnglish(fileOpeningEn);

type Tail = keyof typeof fileOpeningEn extends `fileOpening.${infer Key}` ? Key : never;
export type LoadPhaseKey = Extract<Tail, `phase.${string}`> extends `phase.${infer Key}` ? Key : never;

/** What the loader is doing. `phase` is English, for logs and scripts; show it with {@link shownPhase}. */
export interface LoadPhase {
  phase: string;
  message?: RefusalMessage;
}
/** A phase with how far it is. */
export interface LoadProgress extends LoadPhase {
  percent: number;
  indeterminate?: boolean;
}

export const fileOpeningRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal => refusal(`fileOpening.${key}`, params);

/** The text in the language of the viewer, for a message that is shown at once. */
export const fileOpeningText = (key: Tail, params?: RefusalMessage['params']): string => shownRefusal(fileOpeningRefusal(key, params));

export function loadPhase(key: LoadPhaseKey, params?: RefusalMessage['params']): LoadPhase {
  const { reason, message } = fileOpeningRefusal(`phase.${key}`, params);
  return { phase: reason, message };
}

/** What the user reads for a phase; one without a message is shown as it is. */
export const shownPhase = ({ phase, message }: LoadPhase, t?: Translate): string => shownRefusal({ reason: phase, message }, t);
