/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Explicit "check server" for an uncertain or imported entry (#6896). Reads
 * only; never writes to the server.
 *
 * - Draft topic create: the topic's generated footer names the local topic
 *   GUID and member digest. Exactly one such topic, by the signed-in author
 *   within the attempt's time window, is a committed receipt. Several are
 *   ambiguous (the coordinator picks one); none is "absent", which alone
 *   allows requeueing.
 * - Draft comment: the generated trailer names the comment id, same rule.
 * - Viewpoint: its GUID was chosen by the client, so a lookup is exact.
 * - Topic update: committed when the server's owned fields equal the update;
 *   absent when they still equal the pre-update baseline; anything else is
 *   ambiguous (someone else edited).
 * - Flow writes carry no correlation marker: title or text matches are only
 *   candidates for the coordinator, never proof.
 */

import type { BcfCommentDto, BcfTopicDto } from '@ifc-lite/bcf-api';
import { parseDraftFooter } from '../bcf-drafts/draft-footer.js';
import { clipOutboxText, isValidOutboxGuid, MAX_OUTBOX_CANDIDATE_TEXT, MAX_OUTBOX_DATE, outboxIssueNumber } from './outbox-codec.js';
import { checkNote, ownFailure } from './outbox-text.js';
import { commentMarker, ownedFields, sameOwnedFields, statedOwnedFields } from './outbox-plan.js';
import { markDone, replaceEntry, requeue } from './outbox-state.js';
import { mutatePublication, readPublication } from './outbox-store.js';
import { sameTarget, type PublicationConnection } from './outbox-dispatch.js';
import { publicationRules } from './outbox-server-rules.js';
import type { BcfPublication, OutboxCandidate, OutboxCheck, OutboxEntry, OutboxReceipt } from './outbox-types.js';

/**
 * Uncorrelated (Flow) candidates must also fall in the attempt's time window.
 * Server and client clocks differ, so the window is generous; it narrows the
 * candidates shown to the coordinator and is never proof on its own.
 */
const WINDOW_MS = 30 * 60_000;

function withinWindow(date: string | null | undefined, entry: OutboxEntry, checkedAt: Date): boolean {
  if (!date) return true;
  const value = Date.parse(date);
  if (!Number.isFinite(value)) return true;
  const start = Date.parse(entry.sentAt ?? entry.queuedAt) - WINDOW_MS;
  return value >= start && value <= checkedAt.getTime() + WINDOW_MS;
}

const PAGE = 200;
const MAX_PAGES = 250;

/**
 * Every topic of the project, and whether the list is known to be complete.
 * Only a complete list may prove a create absent (absence allows a resend).
 * A server that ignores `$skip` (profile `topicPaging: 'modified-date'`) is
 * paged by `modified_date` instead, the way `@ifc-lite/bcf-api` pulls it:
 * ascending, from the last page's latest date (inclusive; ties deduped).
 * A short page proves nothing on either path (a server may cap `$top` below
 * what was asked, #8656 review). Offset paging advances by what was served and
 * ends at an empty page. By date, the list is complete only when a page from the last
 * date brings nothing new, and not if that page was as full as the server
 * serves and all one timestamp, where more ties may hide behind the cap.
 */
async function allTopics(connection: PublicationConnection, projectId: string): Promise<{ topics: BcfTopicDto[]; complete: boolean }> {
  const byDate = publicationRules(connection).topicPaging === 'modified-date';
  const topics: BcfTopicDto[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let served = 0;
  let skip = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await connection.client.getTopics(projectId, byDate
      ? { top: PAGE, orderby: 'modified_date asc', ...(cursor ? { filter: `modified_date ge ${cursor}` } : {}) }
      : { top: PAGE, skip });
    const fresh = batch.filter(topic => !seen.has(topic.guid));
    for (const topic of fresh) { seen.add(topic.guid); topics.push(topic); }
    if (!byDate) {
      // A short page proves nothing either (the server may cap `$top`): advance
      // by what was served and stop at an empty page.
      if (batch.length === 0) return { topics, complete: true };
      // A page with nothing new (a server ignoring $skip) cannot go on.
      if (fresh.length === 0) return { topics, complete: false };
      skip += batch.length;
      continue;
    }
    served = Math.max(served, batch.length);
    if (batch.length === 0) return { topics, complete: true };
    if (fresh.length === 0) {
      // Only ties at the last date came back: nothing is newer, unless that page was full and all one timestamp.
      const tiesOnly = batch.every(topic => topic.modified_date === cursor);
      // A tie-only page as full as the most the server has served may be cut off by a cap of any size; not complete then
      // (the check answers 'unavailable' and the coordinator decides, never a duplicate resend).
      return { topics, complete: !(tiesOnly && batch.length >= served) };
    }
    const last = batch[batch.length - 1]?.modified_date;
    if (!last || !Number.isFinite(Date.parse(last))) return { topics, complete: false };
    cursor = last;
  }
  return { topics, complete: false };
}

const cleanCandidateText = (value: string | null | undefined, max: number): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? clipOutboxText(trimmed, max) : undefined;
};

const candidateOf = (item: BcfTopicDto | BcfCommentDto): OutboxCandidate | null => {
  if (!isValidOutboxGuid(item.guid)) return null;
  const title = 'title' in item ? cleanCandidateText(item.title, MAX_OUTBOX_CANDIDATE_TEXT) : undefined;
  const rawAuthor = 'creation_author' in item && item.creation_author?.trim() ? item.creation_author
    : 'author' in item ? item.author : undefined;
  const author = cleanCandidateText(rawAuthor, MAX_OUTBOX_CANDIDATE_TEXT);
  const rawDate = 'creation_date' in item && item.creation_date?.trim() ? item.creation_date
    : 'date' in item ? item.date : undefined;
  const date = cleanCandidateText(rawDate, MAX_OUTBOX_DATE);
  return {
    guid: item.guid,
    ...('topic_type' in item || 'title' in item ? { fields: statedOwnedFields(item) } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(date ? { date } : {}),
    ...('index' in item || 'server_assigned_id' in item
      ? outboxIssueNumber({ index: item.index, serverAssignedId: item.server_assigned_id }) : {}),
  };
};
const candidatesOf = (items: ReadonlyArray<BcfTopicDto | BcfCommentDto>): OutboxCandidate[] =>
  items.flatMap(item => { const found = candidateOf(item); return found ? [found] : []; });

/** The most candidates one check records and shows. */
const MAX_CANDIDATES = 50;

const noted = (noteCode: NonNullable<OutboxCheck['noteCode']>, fields?: Record<string, unknown>): Pick<OutboxCheck, 'note' | 'noteCode'> =>
  ({ note: checkNote(noteCode, fields).reason, noteCode });

function verdict(strong: OutboxCandidate[], weak: OutboxCandidate[], at: string, noteCode?: OutboxCheck['noteCode']): OutboxCheck {
  if (strong.length === 1 && weak.length === 0) return { at, result: 'committed', candidates: strong };
  const candidates = [...strong, ...weak].slice(0, MAX_CANDIDATES);
  return { at, result: candidates.length ? 'ambiguous' : 'absent', candidates, ...(noteCode ? noted(noteCode) : {}) };
}

function safeVerdict(
  strongItems: ReadonlyArray<BcfTopicDto | BcfCommentDto>,
  weakItems: ReadonlyArray<BcfTopicDto | BcfCommentDto>,
  at: string,
  noteCode?: OutboxCheck['noteCode'],
): OutboxCheck {
  if (strongItems.some(item => !isValidOutboxGuid(item.guid)) || weakItems.some(item => !isValidOutboxGuid(item.guid))) {
    return { at, result: 'unavailable', candidates: [] };
  }
  return verdict(candidatesOf(strongItems), candidatesOf(weakItems), at, noteCode);
}

/** Servers may trim a comment or change its line ends. */
function sameCommentText(left: string | null | undefined, right: string): boolean {
  const plain = (value: string) => value.replace(/\r\n?/g, '\n').trim();
  return plain(left ?? '') === plain(right);
}

export async function lookupEntry(connection: PublicationConnection, record: BcfPublication, entry: OutboxEntry,
  now = new Date()): Promise<OutboxCheck> {
  const at = now.toISOString();
  const projectId = record.target.projectId;
  const author = (value: string | null | undefined) => !record.target.userId || !value || value === record.target.userId;
  if (entry.operation === 'createTopic') {
    const { topics, complete } = await allTopics(connection, projectId);
    const listed = (check: OutboxCheck): OutboxCheck => check.result === 'absent' && !complete
      ? { at, result: 'unavailable', candidates: [], ...noted('list-incomplete') } : check;
    if (record.origin === 'draft') {
      const sent = parseDraftFooter(String(entry.payload.description ?? ''));
      const ours = topics.filter(topic => {
        const footer = parseDraftFooter(topic.description ?? undefined);
        return footer && sent && footer.topicGuid === sent.topicGuid && footer.digest === sent.digest;
      });
      const strong = ours.filter(topic => author(topic.creation_author));
      const weak = ours.filter(topic => !author(topic.creation_author));
      return listed(safeVerdict(strong, weak, at, weak.length ? 'other-author' : undefined));
    }
    // Ordinary panel topics carry no hidden marker. Even a unique title
    // match needs human confirmation. Do not rule one out by clock or author.
    if (record.origin === 'panel') {
      const title = String(entry.payload.title).trim();
      const matches = topics.filter(topic => topic.title?.trim() === title);
      // Matches can only be ruled out when all are shown, so say when the server may hold more.
      const allShown = complete && matches.length <= MAX_CANDIDATES;
      return listed(safeVerdict([], matches, at, allShown ? undefined : 'list-incomplete'));
    }
    const weak = topics.filter(topic => topic.title === entry.payload.title && author(topic.creation_author)
      && withinWindow(topic.creation_date, entry, now));
    return listed(safeVerdict([], weak, at, 'flow-title'));
  }
  const dependency = record.entries.find(item => item.id === entry.dependsOn);
  const topicGuid = entry.remoteTopicGuid ?? dependency?.receipt?.remoteGuid;
  if (!topicGuid) return { at, result: 'unavailable', candidates: [], ...noted('topic-unknown') };
  if (entry.operation === 'createViewpoint') {
    try {
      const found = await connection.client.getViewpoint(projectId, topicGuid, String(entry.payload.guid));
      return isValidOutboxGuid(found.guid)
        ? { at, result: 'committed', candidates: [{ guid: found.guid }] }
        : { at, result: 'unavailable', candidates: [] };
    } catch (error) {
      const status = error instanceof Error ? (error as Error & { status?: unknown }).status : undefined;
      if (status === 404) return { at, result: 'absent', candidates: [] };
      throw error;
    }
  }
  if (entry.operation === 'updateTopic') {
    const remote = await connection.client.getTopic(projectId, topicGuid);
    // Matching fields cannot substitute for the identity of the topic we updated.
    if (remote.guid !== topicGuid) return { at, result: 'unavailable', candidates: [], ...noted('topic-unknown') };
    const remoteCandidate = candidatesOf([remote]);
    if (sameOwnedFields(remote, entry.payload)) return remoteCandidate.length
      ? { at, result: 'committed', candidates: remoteCandidate }
      : { at, result: 'unavailable', candidates: [] };
    if (entry.baseline && sameOwnedFields(remote, entry.baseline)) return { at, result: 'absent', candidates: [] };
    return { at, result: 'ambiguous', candidates: remoteCandidate, ...noted('topic-differs', ownedFields(remote)) };
  }
  const comments = await connection.client.getComments(projectId, topicGuid);
  const text = String(entry.payload.comment ?? '');
  // Like panel topics, panel comments carry no marker: equal text needs human confirmation,
  // and neither clock nor author rules a comment out. One already confirmed for another write does.
  if (record.origin === 'panel') {
    const taken = new Set(record.entries.flatMap(item => item.id !== entry.id && item.receipt ? [item.receipt.remoteGuid] : []));
    const matches = comments.filter(comment => !taken.has(comment.guid) && sameCommentText(comment.comment, text));
    return safeVerdict([], matches, at, matches.length > MAX_CANDIDATES ? 'list-incomplete' : undefined);
  }
  if (record.origin === 'draft' && entry.subject) {
    const ours = comments.filter(comment => comment.comment?.includes(commentMarker(entry.subject ?? '')));
    return safeVerdict(ours.filter(comment => author(comment.author)), ours.filter(comment => !author(comment.author)), at);
  }
  return safeVerdict([], comments.filter(comment => comment.comment === text && author(comment.author)
    && withinWindow(comment.date, entry, now)), at,
    'flow-comment');
}

/**
 * A recovered topic write's receipt keeps what the server stored (#8656): the
 * update baseline must not fall back to the sent payload, or a field the
 * server dropped reads as a remote conflict later. A found topic is the
 * server's whole copy, so a field it leaves out is not stored, unlike a
 * write response, which may echo less than it keeps; no sent value fills in.
 */
function recoveredFields(entry: OutboxEntry, candidate: OutboxCandidate | undefined): Pick<OutboxReceipt, 'fields' | 'index' | 'serverAssignedId'> {
  if (!candidate?.fields || (entry.operation !== 'createTopic' && entry.operation !== 'updateTopic')) return {};
  return { fields: ownedFields(candidate.fields), ...outboxIssueNumber(candidate) };
}

export type CheckOutcome = { ok: true; check: OutboxCheck; record: BcfPublication } | { ok: false; reason: 'unknown' | 'target' | 'state' | 'storage' };
const CHECKABLE = new Set<OutboxEntry['state']>(['uncertain', 'blocked']);

/** Look the entry up and record the result; a unique strong match becomes a `lookup` receipt. */
export async function checkEntry(id: string, entryId: string, connection: PublicationConnection, now = new Date()): Promise<CheckOutcome> {
  const stored = await readPublication(id);
  const entry = stored?.record.entries.find(item => item.id === entryId);
  if (!stored || !entry) return { ok: false, reason: 'unknown' };
  if (!sameTarget(stored.record, connection)) return { ok: false, reason: 'target' };
  if (!CHECKABLE.has(entry.state)) return { ok: false, reason: 'state' };
  const check = await lookupEntry(connection, stored.record, entry, now);
  const record = await mutatePublication(id, current => {
    const latest = current?.entries.find(item => item.id === entryId);
    if (!current || !latest || !CHECKABLE.has(latest.state)) return null;
    const checked = { ...latest, check };
    const settled = check.result === 'committed'
      ? markDone(checked, { remoteGuid: check.candidates[0].guid, at: check.at, evidence: 'lookup', ...recoveredFields(latest, check.candidates[0]) }) : checked;
    return replaceEntry(current, settled, check.at);
  });
  return record ? { ok: true, check, record } : { ok: false, reason: 'storage' };
}

/** The coordinator picks one of the recorded candidates: the evidence is the earlier lookup, not a guess. */
export async function resolveWithCandidate(id: string, entryId: string, remoteGuid: string, now = new Date()): Promise<BcfPublication | null> {
  let applied = false;
  const record = await mutatePublication(id, current => {
    const latest = current?.entries.find(item => item.id === entryId);
    applied = !!current && !!latest && CHECKABLE.has(latest.state) && !!latest.check?.candidates.some(item => item.guid === remoteGuid);
    return applied && current && latest
      ? replaceEntry(current, markDone(latest, { remoteGuid, at: now.toISOString(), evidence: 'user-choice',
        ...recoveredFields(latest, latest.check?.candidates.find(item => item.guid === remoteGuid)) }), now.toISOString()) : null;
  });
  return applied ? record : null;
}

export type RejectOutcome = { ok: true; closed: boolean; matchesChanged: boolean } | Extract<CheckOutcome, { ok: false }>;

/**
 * The user compared every recorded candidate of a panel write and none is
 * theirs. A title match by someone else would otherwise hold the topic for
 * good. The server is checked again first: a write that arrived meanwhile, or
 * a match the user has not seen, keeps the entry open for another look. So
 * does an incomplete list: the lost write may be a match it does not show. The
 * entry is closed, never queued: only a new click on publish sends anything.
 */
export async function rejectCandidates(id: string, entryId: string, reviewed: OutboxCheck, connection: PublicationConnection,
  now = new Date()): Promise<RejectOutcome> {
  const checked = await checkEntry(id, entryId, connection, now);
  if (!checked.ok) return checked;
  const fresh = checked.record.entries.find(item => item.id === entryId);
  if (checked.record.origin !== 'panel' || fresh?.check?.result !== 'ambiguous') return { ok: true, closed: false, matchesChanged: false };
  if (fresh.check.noteCode === 'list-incomplete') return { ok: true, closed: false, matchesChanged: false };
  const fingerprints = (check: OutboxCheck) => check.candidates.map(item => JSON.stringify(item)).sort();
  const seen = fingerprints(reviewed);
  const matchesReview = (check: OutboxCheck) => {
    const stored = fingerprints(check);
    return stored.length === seen.length && stored.every((item, index) => item === seen[index]);
  };
  if (!matchesReview(fresh.check)) return { ok: true, closed: false, matchesChanged: true };
  let applied = false;
  let changed = false;
  const record = await mutatePublication(id, current => {
    const latest = current?.entries.find(item => item.id === entryId);
    const check = latest?.check;
    // Another tab can commit a different check in the same millisecond, even on a CAS retry.
    changed = check?.result === 'ambiguous' && !matchesReview(check);
    applied = current?.origin === 'panel' && !!latest && CHECKABLE.has(latest.state)
      && check?.result === 'ambiguous' && check.at === checked.check.at && check.noteCode !== 'list-incomplete' && !changed;
    if (!applied || !current || !latest) return null;
    const { blocked: _blocked, check: _check, ...rest } = latest;
    const failure = ownFailure(now.toISOString(), { code: 'discarded', cause: 'matches-rejected' });
    return replaceEntry(current, { ...rest, state: 'failed', failure }, now.toISOString());
  });
  if (changed && record) return { ok: true, closed: false, matchesChanged: true };
  return applied && record ? { ok: true, closed: true, matchesChanged: false } : { ok: false, reason: 'storage' };
}

/**
 * Requeue only after a fresh check found no trace. Flow and panel entries are
 * closed as `confirmed-absent` instead: Flow releases its digest, and panel
 * topics are published from live topic details rather than a batch queue.
 */
export async function requeueAfterCheck(id: string, entryId: string, connection: PublicationConnection, now = new Date()): Promise<CheckOutcome> {
  const checked = await checkEntry(id, entryId, connection, now);
  if (!checked.ok || checked.check.result !== 'absent') return checked;
  const record = await mutatePublication(id, current => {
    const latest = current?.entries.find(item => item.id === entryId);
    if (!current || !latest || latest.check?.result !== 'absent' || !CHECKABLE.has(latest.state)) return null;
    const { blocked: _blocked, ...rest } = latest;
    const next = current.origin === 'flow' || current.origin === 'panel'
      ? { ...rest, state: 'failed' as const, failure: ownFailure(now.toISOString(), { code: 'confirmed-absent' }) }
      : requeue(latest);
    return replaceEntry(current, next, now.toISOString());
  });
  return record ? { ok: true, check: checked.check, record } : { ok: false, reason: 'storage' };
}

/** A blocked update with a conflicting remote edit: overwrite deliberately, or discard the update. */
export async function settleRemoteConflict(id: string, entryId: string, choice: 'overwrite' | 'discard', now = new Date()): Promise<BcfPublication | null> {
  let applied = false;
  const record = await mutatePublication(id, current => {
    const latest = current?.entries.find(item => item.id === entryId);
    applied = !!current && latest?.state === 'blocked' && latest.blocked === 'remote-conflict';
    if (!current || !latest || !applied) return null;
    const { blocked: _blocked, ...rest } = latest;
    const next: OutboxEntry = choice === 'overwrite' ? { ...rest, state: 'queued', force: true }
      : { ...rest, state: 'failed', failure: ownFailure(now.toISOString(), { code: 'discarded' }) };
    return replaceEntry(current, next, now.toISOString());
  });
  return applied ? record : null;
}
