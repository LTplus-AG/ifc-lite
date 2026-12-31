/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's `FlowHost.bcfWrites` (#6896): Flow `bcf.createTopic` /
 * `bcf.addComment` writes use the same durable outbox as draft publication.
 * The intent is committed as `sending` before the request leaves, the
 * receipt or failure after; an identical write whose earlier attempt is
 * still unresolved is refused without sending. The node's bearer token is
 * never persisted.
 */

import type { BcfWriteGateway, BcfWriteIntent } from '@ifc-lite/flow-nodes';
import { BcfApiError } from '@ifc-lite/bcf-api';
import { digestStrings } from '../bcf-drafts/draft-footer.js';
import { flowRefusal } from '../flow/flow-refusals.js';
import { refusal, RefusalError, type Refusal } from '../refusal.js';
import { startupRefusal } from '../startup-refusals.js';
import { boundOutboxMessage, isValidOutboxGuid, MAX_OUTBOX_GUID } from './outbox-codec.js';
import { classifyWriteError } from './outbox-dispatch.js';
import { entryDigest, normalizeServerUrl } from './outbox-plan.js';
import { markDone, markFailed, markUncertain, replaceEntry } from './outbox-state.js';
import { inFlightEntries, mutatePublication, withFlowSendLock } from './outbox-store.js';
import type { BcfPublication, OutboxEntry, OutboxFailure, PublicationTarget } from './outbox-types.js';

const UNRESOLVED = new Set<OutboxEntry['state']>(['queued', 'sending', 'uncertain', 'blocked']);
const SETTLEMENT_ENUMS = ['done', 'failed', 'uncertain', 'response'] as const;
const FALLBACK_UNCERTAIN_CODES: readonly OutboxFailure['code'][] = [
  'no-response', 'server-error', 'rejected', 'auth', 'permission', 'vocabulary',
];
const FALLBACK_FAILED_CODES: readonly OutboxFailure['code'][] = [
  'rejected', 'auth', 'permission', 'vocabulary', 'no-response', 'server-error',
];
const INTENT_KEYS = ['nodeType', 'operation', 'baseUrl', 'version', 'projectId', 'topicGuid', 'payload'];
const TOPIC_KEYS = ['title', 'topic_type', 'topic_status', 'priority', 'labels', 'assigned_to', 'stage', 'description', 'due_date'];
const COMMENT_KEYS = ['comment', 'viewpoint_guid', 'reply_to_comment_guid'];
const SCHEMA_KEYS = new Set([...INTENT_KEYS, ...TOPIC_KEYS, ...COMMENT_KEYS]);
const PAYLOAD_KEYS = new Set([...TOPIC_KEYS, ...COMMENT_KEYS]);
const JOURNAL_KEYS = new Set([...SCHEMA_KEYS, 'id', 'origin', 'target', 'createdAt', 'updatedAt', 'entries',
  'batchId', 'batchName', 'imported', 'serverUrl', 'projectName', 'userId', 'remoteTopicGuid', 'dependsOn',
  'subject', 'digest', 'state', 'attempts', 'queuedAt', 'sentAt', 'receipt', 'failure', 'blocked', 'check',
  'force', 'baseline', 'fields', 'withheld', 'topicTypeFrom', 'remoteGuid', 'at', 'evidence', 'topicActions', 'code', 'cause', 'message', 'status',
  'result', 'candidates', 'note', 'noteCode', 'guid', 'author', 'date', 'index', 'serverAssignedId']);

/** These candidates are built from the closed outbox schema, never arbitrary server DTOs. */
function assertJournalValues(value: BcfPublication | string, secrets: readonly string[]): void {
  const representations = secrets.flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)]);
  const pending: Array<{ value: unknown; payload: boolean; rootPayload: boolean }> = [{ value, payload: false, rootPayload: false }];
  const visited = new WeakMap<object, number>();
  while (pending.length) {
    const frame = pending.pop()!;
    const item = frame.value;
    const scalar = typeof item === 'string' ? item : item === null || typeof item !== 'object' ? JSON.stringify(item) : undefined;
    if (scalar !== undefined && representations.some(secret => scalar.includes(secret))) {
      throw new BcfWriteRefusedError(flowRefusal('bcf.journalCredential'));
    }
    if (item && typeof item === 'object') {
      const scope = frame.payload ? frame.rootPayload ? 2 : 4 : 1;
      if (((visited.get(item) ?? 0) & scope) !== 0) continue;
      visited.set(item, (visited.get(item) ?? 0) | scope);
    }
    if (Array.isArray(item)) for (const child of item) pending.push({ ...frame, value: child });
    else if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) {
      const fixedKey = frame.payload ? frame.rootPayload && PAYLOAD_KEYS.has(key) : JOURNAL_KEYS.has(key);
      if (!fixedKey) pending.push({ value: key, payload: false, rootPayload: false });
      // Owned topic fields: the payload, the update baseline, the stored copy and the withheld remainder.
      const rootPayload = !frame.payload && (key === 'payload' || key === 'baseline' || key === 'fields' || key === 'withheld');
      pending.push({ value: child, payload: frame.payload || rootPayload, rootPayload });
    }
  }
}

function safeEntryId(secrets: readonly string[]): string {
  for (let draw = 0; draw < 16; draw++) {
    const id = crypto.randomUUID();
    if (secrets.every(secret => !id.includes(secret) && !id.includes(JSON.stringify(secret).slice(1, -1)))) return id;
  }
  throw new BcfWriteRefusedError(flowRefusal('bcf.noSafeEntryId'));
}

export function flowPublicationId(target: Pick<PublicationTarget, 'serverUrl' | 'projectId'>): string {
  return `flow-${digestStrings([`s:${normalizeServerUrl(target.serverUrl)}`, `p:${target.projectId}`])}`;
}

export class BcfWriteRefusedError extends RefusalError {
  constructor(refused: Refusal) {
    super(refused);
    this.name = 'BcfWriteRefusedError';
  }
}

type ReceiptProblem = 'receipt-id' | 'receipt-credential';

class ReceiptProblemError extends Error {
  readonly bcfReceiptProblem: ReceiptProblem;
  constructor(problem: ReceiptProblem) {
    super(startupRefusal(problem === 'receipt-id' ? 'bcf.receiptId' : 'bcf.receiptCredential').reason);
    this.name = 'ReceiptProblemError';
    this.bcfReceiptProblem = problem;
  }
}

class JournalUnrecordedError extends RefusalError {
  constructor() {
    super(startupRefusal('bcf.journalUnrecorded'));
    this.name = 'JournalUnrecordedError';
  }
}

function readReceiptProblem(error: unknown): ReceiptProblem | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const value: unknown = Reflect.get(error, 'bcfReceiptProblem');
  return value === 'receipt-id' || value === 'receipt-credential' ? value : undefined;
}

const bcfDraftsDialogRefusal = (): Refusal => refusal('bcfDrafts.dialog.title');

function secretRepresentations(secrets: readonly string[]): string[] {
  return [...new Set(secrets.flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)]))];
}

function scrubText(text: string, representations: readonly string[]): { text: string; redacted: boolean } {
  const marker = representations.some(secret => '[redacted]'.includes(secret)) ? '***' : '[redacted]';
  let out = text;
  let redacted = false;
  for (const secret of representations) {
    if (out.includes(secret)) {
      out = out.split(secret).join(marker);
      redacted = true;
    }
  }
  return { text: out, redacted };
}

function safeTimestamp(candidate: string, fallback: string, representations: readonly string[]): string {
  return representations.some(secret => candidate.includes(secret)) ? fallback : candidate;
}

function refusalHasSecret(refused: Refusal, representations: readonly string[]): boolean {
  if (representations.some(secret => refused.reason.includes(secret))) return true;
  const msg = refused.message;
  if (!msg) return false;
  if (representations.some(secret => msg.labelKey.includes(secret))) return true;
  if (!msg.params) return false;
  for (const [key, val] of Object.entries(msg.params)) {
    if (representations.some(secret => key.includes(secret))) return true;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      const text = String(val);
      if (representations.some(secret => text.includes(secret))) return true;
    } else if (val && typeof val === 'object' && 'reason' in val && typeof val.reason === 'string') {
      if (refusalHasSecret(val as Refusal, representations)) return true;
    }
  }
  return false;
}

function pickSafeRefusal(candidates: readonly Refusal[], representations: readonly string[]): Refusal | undefined {
  return candidates.find(candidate => !refusalHasSecret(candidate, representations));
}

function pickSafeCause(
  candidates: readonly NonNullable<OutboxFailure['cause']>[],
  representations: readonly string[],
): OutboxFailure['cause'] {
  return candidates.find(candidate => !representations.some(secret => candidate.includes(secret)));
}

/** Build a codec-safe, credential-free OutboxFailure; substitute/drop colliding metadata rather than failing settlement. */
function safeOutboxFailure(
  at: string,
  state: 'failed' | 'uncertain',
  code: OutboxFailure['code'],
  status: number | undefined,
  cause: OutboxFailure['cause'],
  subject: string | undefined,
  message: string,
  representations: readonly string[],
): OutboxFailure {
  const hasSecret = (text: string) => representations.some(secret => text.includes(secret));
  const fallbacks = state === 'failed' ? FALLBACK_FAILED_CODES : FALLBACK_UNCERTAIN_CODES;
  const safeCode = hasSecret(code) ? (fallbacks.find(item => !hasSecret(item)) ?? code) : code;
  const scrubbedMessage = boundOutboxMessage(scrubText(message, representations).text);
  const safeMessage = hasSecret(scrubbedMessage) ? '' : scrubbedMessage;
  const rawSubject = subject === undefined ? undefined : scrubText(subject, representations).text.slice(0, MAX_OUTBOX_GUID);
  const safeSubject = rawSubject && rawSubject.trim().length > 0 && !hasSecret(rawSubject) ? rawSubject : undefined;
  const safeCause = cause && !hasSecret(cause) ? cause : undefined;
  const safeStatus = status !== undefined && !hasSecret(String(status)) ? status : undefined;
  return {
    code: safeCode,
    message: safeMessage,
    at,
    ...(safeCause ? { cause: safeCause } : {}),
    ...(safeSubject ? { subject: safeSubject } : {}),
    ...(safeStatus !== undefined ? { status: safeStatus } : {}),
  };
}

function host(url: string): string {
  try { return new URL(url).host; }
  catch { return url; }
}

function safeOrigin(url: string): string {
  try { return new URL(url).origin; }
  catch { /* swallow-ok: non-absolute serverUrl falls back to empty origin */ return ''; }
}

/** Fixed schema names are protocol, but credential values and unknown fields cannot be journalled. */
function admitIntent(intent: BcfWriteIntent, secrets: readonly string[]): void {
  const refuse = (): never => { throw new BcfWriteRefusedError(flowRefusal('bcf.invalidIntent')); };
  const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
  if (!intent || typeof intent !== 'object' || Object.keys(intent).some(key => !INTENT_KEYS.includes(key))
    || !isText(intent.baseUrl) || !isText(intent.version) || !isText(intent.projectId)
    || !['createTopic', 'createComment'].includes(intent.operation)) refuse();
  const comment = intent.operation === 'createComment';
  if (intent.nodeType !== (comment ? 'bcf.addComment' : 'bcf.createTopic')
    || (comment ? !isValidOutboxGuid(intent.topicGuid) : intent.topicGuid !== undefined)) refuse();
  const payload = intent.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some(key => !(comment ? COMMENT_KEYS : TOPIC_KEYS).includes(key))
    || !isText(Reflect.get(payload, comment ? 'comment' : 'title'))) refuse();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (key === 'labels' ? !Array.isArray(value) || !value.every(item => typeof item === 'string') : typeof value !== 'string') refuse();
  }
  let url: URL;
  try { url = new URL(intent.baseUrl); } catch { return refuse(); }
  if (url.username || url.password) refuse();
  const serialized = JSON.stringify(intent);
  if (/authorization\s*:\s*bearer\s+|"Bearer (?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}"|[?&](?:access_token|token|password|secret)=|"(?:authorization|password|access_token|token|secret)"\s*:/i.test(serialized)) refuse();
  const encoded = secrets.filter(secret => secret.length > 0).map(secret => JSON.stringify(secret).slice(1, -1));
  const reject = (value: unknown) => {
    const text = JSON.stringify(value);
    if (text !== undefined && encoded.some(secret => text.includes(secret))) refuse();
  };
  const pending: unknown[] = [intent];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) { for (const item of value) pending.push(item); }
    else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) { if (!SCHEMA_KEYS.has(key)) reject(key); pending.push(item); }
    } else reject(value);
  }
}

export function createViewerBcfWriteGateway(now: () => Date = () => new Date()): BcfWriteGateway {
  async function write<T extends { guid: string }>(intent: BcfWriteIntent, send: () => Promise<T>, secrets: readonly string[] = []): Promise<T> {
    const sensitive = secrets.filter(secret => secret.length > 0);
    admitIntent(intent, sensitive);
    const representations = secretRepresentations(sensitive);
    if (SETTLEMENT_ENUMS.some(value => representations.some(secret => value.includes(secret)))
      || !FALLBACK_UNCERTAIN_CODES.some(code => !representations.some(secret => code.includes(secret)))
      || !FALLBACK_FAILED_CODES.some(code => !representations.some(secret => code.includes(secret)))) {
      throw new BcfWriteRefusedError(flowRefusal('bcf.journalCredential'));
    }
    const target: PublicationTarget = { serverUrl: normalizeServerUrl(intent.baseUrl), projectId: intent.projectId, userId: '' };
    const id = flowPublicationId(target);
    const topicKey = intent.topicGuid ?? '';
    const payload = JSON.parse(JSON.stringify(intent.payload)) as Record<string, unknown>;
    const digest = entryDigest(target, intent.operation, topicKey, payload);
    const entryId = safeEntryId(sensitive);
    const claimedAt = now().toISOString();
    return withFlowSendLock(id, async () => {
      let unresolved: OutboxEntry | undefined;
      const claimed = await mutatePublication(id, current => {
        const record: BcfPublication = current ?? { version: 1, id, origin: 'flow', target, createdAt: claimedAt, updatedAt: claimedAt, entries: [] };
        unresolved = record.entries.find(entry => entry.digest === digest && UNRESOLVED.has(entry.state));
        if (unresolved) return null;
        const entry: OutboxEntry = { id: entryId, operation: intent.operation, topicGuid: '', ...(intent.topicGuid ? { remoteTopicGuid: intent.topicGuid } : {}),
          payload, digest, state: 'sending', attempts: 1, queuedAt: claimedAt, sentAt: claimedAt };
        const next = { ...record, updatedAt: claimedAt, entries: [...record.entries, entry] };
        assertJournalValues(next, sensitive);
        return next;
      });
      if (unresolved) {
        throw new BcfWriteRefusedError(flowRefusal('bcf.unresolved', {
          node: intent.nodeType,
          host: host(intent.baseUrl),
          dialog: bcfDraftsDialogRefusal(),
        }));
      }
      if (!claimed?.entries.some(entry => entry.id === entryId)) {
        throw new BcfWriteRefusedError(flowRefusal('bcf.storageRefused', { node: intent.nodeType }));
      }
      inFlightEntries.add(entryId);
      try {
        const result = await send();
        if (!result || typeof result !== 'object') throw new ReceiptProblemError('receipt-id');
        for (const field of ['guid', 'topic_guid', 'viewpoint_guid', 'reply_to_comment_guid']) {
          const value: unknown = Reflect.get(result, field);
          if (field !== 'guid' && (value === undefined || value === null)) continue;
          if (!isValidOutboxGuid(value)) throw new ReceiptProblemError('receipt-id');
          if (representations.some(secret => value.includes(secret))) throw new ReceiptProblemError('receipt-credential');
        }
        const doneAt = now().toISOString();
        await settle(id, entryId, doneAt, entry => markDone(entry, { remoteGuid: result.guid, at: doneAt, evidence: 'response' }), sensitive);
        return result;
      } catch (error) {
        if (error instanceof JournalUnrecordedError) throw error;
        const settledAt = safeTimestamp(now().toISOString(), claimedAt, representations);
        const receiptProblem = readReceiptProblem(error);
        const classified = classifyWriteError(error, settledAt);
        const { redacted } = scrubText(classified.failure.message, representations);
        const scrubbedHost = scrubText(host(intent.baseUrl), representations);
        const safeHost = scrubbedHost.redacted ? '' : scrubbedHost.text.slice(0, MAX_OUTBOX_GUID);
        const remoteFailure = startupRefusal('bcf.remoteFailure');
        let detailCandidates: Refusal[];
        let causeCandidates: NonNullable<OutboxFailure['cause']>[];
        let storedSubject: string | undefined;
        if (receiptProblem) {
          detailCandidates = [
            startupRefusal(receiptProblem === 'receipt-id' ? 'bcf.receiptId' : 'bcf.receiptCredential'),
            startupRefusal('bcf.serverAnswer'), startupRefusal('bcf.serverErrorNoHost'), remoteFailure,
          ];
          causeCandidates = [receiptProblem, 'server-answer', 'server-error', 'remote-failure'];
        } else if (classified.failure.status !== undefined) {
          const status = classified.failure.status;
          detailCandidates = [
            ...(safeHost ? [startupRefusal(redacted ? 'bcf.serverStatusRedacted' : 'bcf.serverStatus', { host: safeHost, status })] : []),
            startupRefusal('bcf.serverStatusNoHost', { status }),
            ...(safeHost ? [startupRefusal('bcf.serverError', { host: safeHost })] : []),
            startupRefusal('bcf.serverErrorNoHost'), remoteFailure,
          ];
          causeCandidates = ['server-status', 'server-error', 'remote-failure'];
          storedSubject = safeHost || undefined;
        } else if (classified.state === 'failed' && classified.failure.code === 'permission') {
          detailCandidates = [
            ...(safeHost ? [startupRefusal('bcf.serverDenied', { host: safeHost })] : []),
            startupRefusal('bcf.serverErrorNoHost'), remoteFailure,
          ];
          causeCandidates = ['server-denied', 'server-error', 'remote-failure'];
          storedSubject = safeHost || undefined;
        } else {
          detailCandidates = [
            ...(safeHost ? [startupRefusal('bcf.serverUnreachable', { host: safeHost })] : []),
            startupRefusal('bcf.serverUnreachableNoHost'),
            ...(safeHost ? [startupRefusal('bcf.noReplyHost', { host: safeHost })] : []),
            startupRefusal('bcf.noReply'), remoteFailure,
          ];
          causeCandidates = ['server-unreachable', 'no-reply', 'remote-failure'];
          storedSubject = safeHost || undefined;
        }
        const safeLocalizedDetail = pickSafeRefusal(detailCandidates, representations);
        const storedCause = pickSafeCause(causeCandidates, representations);
        const failure = safeOutboxFailure(
          settledAt,
          classified.state,
          receiptProblem ? 'no-response' : classified.failure.code,
          receiptProblem ? undefined : classified.failure.status,
          storedCause,
          storedSubject,
          safeLocalizedDetail?.reason ?? detailCandidates[0].reason,
          representations,
        );
        const safeDetailRefusal: Refusal = safeLocalizedDetail ?? { reason: failure.message };
        await settle(id, entryId, settledAt, entry => classified.state === 'failed' ? markFailed(entry, failure) : markUncertain(entry, failure), sensitive);
        if (classified.state === 'failed') {
          if (failure.status !== undefined) {
            const apiError = new BcfApiError(failure.message, { status: failure.status, url: safeOrigin(target.serverUrl) });
            Object.assign(apiError, { refusal: safeDetailRefusal });
            throw apiError;
          }
          throw new RefusalError(safeDetailRefusal);
        }
        const key = intent.operation === 'createComment' ? 'bcf.outcomeUnknown.createComment' : 'bcf.outcomeUnknown.createTopic';
        throw new RefusalError(flowRefusal(key, {
          node: intent.nodeType,
          detail: safeLocalizedDetail ?? failure.message,
          dialog: bcfDraftsDialogRefusal(),
        }));
      } finally {
        inFlightEntries.delete(entryId);
      }
    });
  }
  return { write };
}

/** Record the attempt's own answer; if storage refuses, the entry stays `sending` and becomes `uncertain` on reload. */
async function settle(id: string, entryId: string, updatedAt: string, apply: (entry: OutboxEntry) => OutboxEntry, secrets: readonly string[]): Promise<void> {
  const saved = await mutatePublication(id, current => {
    const entry = current?.entries.find(item => item.id === entryId);
    if (!current || entry?.state !== 'sending') return null;
    const next = replaceEntry(current, apply(entry), updatedAt);
    try { assertJournalValues(next, secrets); }
    catch { throw new JournalUnrecordedError(); }
    return next;
  });
  if (!saved) console.warn('[BCF outbox] Flow write receipt could not be saved; the entry will be treated as uncertain');
}
