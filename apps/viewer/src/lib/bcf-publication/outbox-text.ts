/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the user reads for a queue entry (#14777). The record keeps the English
 * text and a code, so a stored entry follows a later language switch. A
 * failure without one is the server's or the browser's own words.
 */

import { startupRefusal } from '../startup-refusals.js';
import type { Refusal } from '../refusal.js';
import type { OutboxCheck, OutboxFailure } from './outbox-types.js';

const NOTE_KEYS = {
  'list-incomplete': 'bcf.noteListIncomplete', 'other-author': 'bcf.noteOtherAuthor', 'flow-title': 'bcf.noteFlowTitle',
  'flow-comment': 'bcf.noteFlowComment', 'topic-unknown': 'bcf.noteTopicUnknown',
} as const;

export function failureRefusal({ code, cause, subject = '', status, message }: Pick<OutboxFailure, 'code' | 'cause' | 'subject' | 'status' | 'message'>): Refusal {
  if (cause === 'payload-field') return startupRefusal('bcf.payloadField', { field: subject });
  if (cause === 'topic-unknown') return startupRefusal('bcf.topicUnknown');
  if (cause === 'action-denied') return startupRefusal('bcf.actionDenied', { action: subject });
  if (cause === 'receipt-id') return startupRefusal('bcf.receiptId');
  if (cause === 'receipt-credential') return startupRefusal('bcf.receiptCredential');
  if (cause === 'journal-unrecorded') return startupRefusal('bcf.journalUnrecorded');
  if (cause === 'server-answer') return startupRefusal('bcf.serverAnswer');
  if (cause === 'server-status') {
    if (status !== undefined) {
      return subject ? startupRefusal('bcf.serverStatus', { host: subject, status }) : startupRefusal('bcf.serverStatusNoHost', { status });
    }
    return subject ? startupRefusal('bcf.serverError', { host: subject }) : startupRefusal('bcf.serverErrorNoHost');
  }
  if (cause === 'server-error') {
    return subject ? startupRefusal('bcf.serverError', { host: subject }) : startupRefusal('bcf.serverErrorNoHost');
  }
  if (cause === 'server-unreachable') {
    return subject ? startupRefusal('bcf.serverUnreachable', { host: subject }) : startupRefusal('bcf.serverUnreachableNoHost');
  }
  if (cause === 'no-reply') {
    return subject ? startupRefusal('bcf.noReplyHost', { host: subject }) : startupRefusal('bcf.noReply');
  }
  if (cause === 'remote-failure') return startupRefusal('bcf.remoteFailure');
  if (cause === 'server-denied') {
    return subject ? startupRefusal('bcf.serverDenied', { host: subject }) : startupRefusal('bcf.serverErrorNoHost');
  }
  if (cause === 'matches-rejected') return startupRefusal('bcf.matchesRejected');
  if (code === 'interrupted') return startupRefusal('bcf.interrupted');
  if (code === 'confirmed-absent') return startupRefusal('bcf.confirmedAbsent');
  if (code === 'discarded') return startupRefusal('bcf.discarded');
  return { reason: message };
}

/** A failure the viewer raises itself, with the English that is stored. */
export function ownFailure(at: string, failure: Pick<OutboxFailure, 'code' | 'cause' | 'subject'>): OutboxFailure {
  return { ...failure, message: failureRefusal({ ...failure, message: '' }).reason, at };
}

export function checkNote(noteCode: NonNullable<OutboxCheck['noteCode']>, fields?: Record<string, unknown>): Refusal {
  if (noteCode === 'topic-differs') {
    // A candidate also keeps the fields the server left empty; the note names the filled ones.
    const filled = Object.entries(fields ?? {}).filter(([, value]) => value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0));
    return startupRefusal('bcf.noteDiffers', { fields: JSON.stringify(Object.fromEntries(filled)).slice(0, 300) });
  }
  return startupRefusal(NOTE_KEYS[noteCode]);
}

/** The note of a stored check; one written before notes had a code stays as it is. */
export const noteRefusal = ({ note, noteCode, candidates }: OutboxCheck): Refusal | null =>
  noteCode ? checkNote(noteCode, candidates[0]?.fields) : note ? { reason: note } : null;
