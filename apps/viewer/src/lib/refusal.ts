/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why something was refused or failed, carried as data (#14777).
 *
 * `reason` is English and never follows the viewer's language: scripts, logs
 * and the assistant read it. `message` is the same statement as a catalogue
 * key, which the interface resolves when it shows it, so a language switch
 * never mixes two languages. A refusal without `message` came from a package
 * that has no catalogue; its English is shown as it is.
 */

import { SetRenameConflictError } from '@ifc-lite/mutations';
import { getLocale, resolve, resolveEnglish } from '@/i18n/registry';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { TranslationKey } from '@/i18n';
import type { TranslationParameter } from '@/i18n/types';

/** A number in the format of the language it is shown in, and what follows it, such as ` m`. */
export interface ShownNumber { readonly number: number; readonly after?: string }

export interface RefusalMessage {
  readonly labelKey: TranslationKey;
  /** A refusal as a parameter is resolved together with the sentence that quotes it. */
  readonly params?: Readonly<Record<string, TranslationParameter | Refusal | ShownNumber>>;
}

export interface Refusal {
  readonly reason: string;
  readonly message?: RefusalMessage;
}

/** The two shapes an edit reports a refusal in. */
export type Refused = { readonly ok: false } & Refusal;
export type FailedEdit = { readonly error: string; readonly message?: RefusalMessage };
export type FailedResult = { readonly ok: false } & FailedEdit;

export type Translate = (key: TranslationKey, params?: Readonly<Record<string, TranslationParameter>>) => string;

/** A refusal whose English comes from the catalogue. */
export function refusal(labelKey: TranslationKey, params?: RefusalMessage['params']): Refusal {
  const message = { labelKey, params };
  return { reason: messageText(message, resolveEnglish), message };
}

/** The refusal behind a caught error: the one it was thrown with, else its own words. */
export function refusalFrom(error: unknown): Refusal {
  if (error instanceof RefusalError) return error.refusal;
  if (error instanceof SetRenameConflictError) {
    const message: RefusalMessage = {
      labelKey: 'editRefusal.setRenameConflict',
      params: {
        entityId: error.entityId,
        memberName: error.memberName,
        newName: error.newName,
        oldName: error.oldName,
      },
    };
    return { reason: error.message, message };
  }
  return { reason: error instanceof Error ? error.message : String(error) };
}

/** Carries a refusal through code that reports by throwing. */
export class RefusalError extends Error {
  readonly refusal: Refusal;
  constructor(refused: Refusal | FailedEdit) {
    const { reason, message } = 'error' in refused ? { reason: refused.error, message: refused.message } : refused;
    super(reason);
    this.name = 'RefusalError';
    this.refusal = { reason, message };
  }
}

export const refused = ({ reason, message }: Refusal): Refused => ({ ok: false, reason, ...(message && { message }) });
export const failedEdit = ({ reason, message }: Refusal): FailedEdit => ({ error: reason, ...(message && { message }) });

const PARENTHETICAL_DETAIL_KEYS = new Set<string>([
  'workflowRefusal.bcf.outcomeUnknown.createTopic',
  'workflowRefusal.bcf.outcomeUnknown.createComment',
]);

/** A message in the language `t` speaks. Call it where the text is shown, and keep the message, not the result. */
export function messageText({ labelKey, params }: RefusalMessage, t: Translate = resolve): string {
  if (!params) return t(labelKey);
  const resolved: Record<string, TranslationParameter> = {};
  const locale = t === resolveEnglish ? 'en' : getLocale();
  for (const [name, value] of Object.entries(params)) {
    resolved[name] = typeof value === 'object' && 'number' in value
      ? formatLocaleNumber(locale, value.number, { maximumSignificantDigits: 9, useGrouping: false }) + (value.after ?? '')
      : typeof value === 'object' ? (t === resolveEnglish ? value.reason : shownRefusal(value, t)) : value;
  }
  if (PARENTHETICAL_DETAIL_KEYS.has(labelKey) && typeof resolved.detail === 'string') {
    resolved.detail = resolved.detail.replace(/\.$/, '');
  }
  if (typeof resolved.count === 'number' && resolved.countDisplay === undefined) {
    resolved.countDisplay = formatLocaleNumber(locale, resolved.count);
  }
  return t(labelKey, resolved);
}

/** `labelKey` is a sentence that quotes, as its `reason`, why something was refused. */
export const quotedRefusalError = (labelKey: TranslationKey, quoted: Refusal | FailedEdit): RefusalError =>
  new RefusalError(refusal(labelKey, { reason: new RefusalError(quoted).refusal }));

/** What the user reads for a refusal. */
export function shownRefusal(refused: Refusal | FailedEdit, t: Translate = resolve): string {
  const { message } = refused;
  const text = message && messageText(message, t);
  // Without a text for the key (English of a lazy catalogue that is not loaded) `t` gives the key back; the reason says more.
  if (text === undefined || text === message?.labelKey) return 'error' in refused ? refused.error : refused.reason;
  return text;
}
