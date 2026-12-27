/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one path every `bcf.*` write node takes to the server (#6896).
 *
 * A BCF create is not idempotent: a lost response after the server committed
 * leaves a real topic or comment behind, and the node is `volatile`, so a
 * plain rerun would create it again. A host that keeps durable publication
 * state (the viewer) supplies `FlowHost.bcfWrites`: it records the intent
 * before sending, the receipt after, and refuses to resend a write whose
 * earlier attempt has an unknown outcome until someone reconciles it. A host
 * without that state still never retries, and names the unknown outcome
 * instead of reporting a plain failure.
 */

import type { BcfCommentWriteDto, BcfTopicWriteDto } from '@ifc-lite/bcf-api';
import { NetworkDeniedError } from '@ifc-lite/sandbox';
import { classifyWriteError } from './bcf-publication.js';
import type { Ctx } from './host.js';
import { redactDeep, redactText } from './secrets.js';

const RECEIPT_IDS = ['guid', 'topic_guid', 'viewpoint_guid', 'reply_to_comment_guid'] as const;
const MAX_RECEIPT_ID_LENGTH = 200;
const LABEL_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,120}$/;
const PARAM_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,60}$/;
const MAX_REFUSAL_DEPTH = 4;

interface StructuredRefusalMessage {
  readonly labelKey: string;
  readonly params?: Readonly<Record<string, string | number | boolean | StructuredRefusal>>;
}

interface StructuredRefusal {
  readonly reason: string;
  readonly message?: StructuredRefusalMessage;
}

class BcfReceiptError extends Error {
  readonly bcfReceiptProblem: 'receipt-id' | 'receipt-credential';
  constructor(problem: 'receipt-id' | 'receipt-credential', message: string) {
    super(message);
    this.name = 'BcfReceiptError';
    this.bcfReceiptProblem = problem;
  }
}

function containsSecret(text: string, redaction: ReadonlyMap<string, string>): boolean {
  for (const secret of redaction.keys()) {
    if (text.includes(secret)) return true;
  }
  return false;
}

/**
 * Copy a host refusal into a clean object with every string value redacted.
 * Drop `message` metadata whenever a labelKey, parameter name, or scalar
 * collides with a secret or fails validation, including in nested refusals.
 */
function redactRefusal(raw: unknown, redaction: ReadonlyMap<string, string>, depth = 0): StructuredRefusal | undefined {
  if (depth > MAX_REFUSAL_DEPTH || !raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as { reason?: unknown; message?: unknown };
  if (typeof candidate.reason !== 'string') return undefined;
  const reason = redactText(candidate.reason, redaction);
  const rawMessage = candidate.message;
  if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) return { reason };
  const msg = rawMessage as { labelKey?: unknown; params?: unknown };
  if (typeof msg.labelKey !== 'string' || !LABEL_KEY_RE.test(msg.labelKey) || containsSecret(msg.labelKey, redaction)) {
    return { reason };
  }
  const rawParams = msg.params;
  if (rawParams === undefined) return { reason, message: { labelKey: msg.labelKey } };
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) return { reason };
  const params: Record<string, string | number | boolean | StructuredRefusal> = {};
  for (const [key, value] of Object.entries(rawParams)) {
    if (!PARAM_KEY_RE.test(key) || key === '__proto__' || key === 'constructor' || key === 'prototype' || containsSecret(key, redaction)) {
      return { reason };
    }
    if (typeof value === 'string') params[key] = redactText(value, redaction);
    else if (typeof value === 'number' || typeof value === 'boolean') {
      if (containsSecret(String(value), redaction)) return { reason };
      params[key] = value;
    } else {
      const nested = redactRefusal(value, redaction, depth + 1);
      if (!nested) return { reason };
      params[key] = nested;
    }
  }
  return { reason, message: { labelKey: msg.labelKey, ...(Object.keys(params).length > 0 ? { params } : {}) } };
}

/** What a node is about to write, without the bearer token. */
export interface BcfWriteIntent {
  readonly nodeType: string;
  readonly operation: 'createTopic' | 'createComment';
  /** Base URL up to but excluding the version segment, as the node was configured. */
  readonly baseUrl: string;
  readonly version: string;
  readonly projectId: string;
  /** The topic a comment is written to. */
  readonly topicGuid?: string;
  readonly payload: BcfTopicWriteDto | BcfCommentWriteDto;
}

/**
 * Host-owned durable write path. `write` must persist the intent before
 * calling `send`, persist the receipt or failure after, and reject without
 * calling `send` when an identical earlier write is still unresolved.
 */
export interface BcfWriteGateway {
  write<T extends { guid: string }>(intent: BcfWriteIntent, send: () => Promise<T>, secrets?: readonly string[]): Promise<T>;
}

/** Send one write through the host gateway, or directly with explicit unknown-outcome reporting. */
export async function sendBcfWrite<T extends { guid: string }>(
  ctx: Ctx,
  intent: BcfWriteIntent,
  send: () => Promise<T>,
  secrets: readonly string[] = [],
): Promise<T> {
  const gateway = ctx.host.bcfWrites;
  // Enrol the actual resolved bearer, including short literal/Player values.
  // Structural identifiers cannot be redacted without changing the object they name.
  const redaction = new Map(secrets.filter(secret => secret.length > 0).flatMap(secret =>
    [...new Set([secret, JSON.stringify(secret).slice(1, -1)])].map(value => [value, '[REDACTED]'] as const)));
  const checkedReceipt = (result: T): T => {
    if (!result || typeof result !== 'object') {
      throw new BcfReceiptError('receipt-id', 'BCF server receipt has no valid identifier; the server outcome is unknown.');
    }
    for (const field of RECEIPT_IDS) {
      const value: unknown = Reflect.get(result, field);
      if (field !== 'guid' && (value === undefined || value === null)) continue;
      if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_RECEIPT_ID_LENGTH) {
        throw new BcfReceiptError('receipt-id', 'BCF server receipt has no valid identifier; the server outcome is unknown.');
      }
      if ([...redaction.keys()].some(secret => value.includes(secret))) {
        throw new BcfReceiptError('receipt-credential', 'BCF server receipt contains credential text; the server outcome is unknown.');
      }
    }
    return result;
  };
  // Check before an owned gateway settles the real send, and also when another
  // gateway returns its own receipt without forwarding this callback.
  const checkedSend = async (): Promise<T> => checkedReceipt(await send());
  const redactedReceipt = (result: T): T => {
    const fields = { ...checkedReceipt(result) };
    for (const field of RECEIPT_IDS) Reflect.deleteProperty(fields, field);
    const redacted = redactDeep(fields, redaction);
    // Protocol identifier keys are not echoed credentials. Keep every present
    // identifier unchanged, including nullable optional relationship identifiers.
    for (const field of RECEIPT_IDS) {
      if (field === 'guid' || Object.hasOwn(result, field)) Reflect.set(redacted, field, Reflect.get(result, field));
    }
    return redacted;
  };
  if (gateway) {
    try { return redactedReceipt(await gateway.write(intent, checkedSend, secrets)); }
    catch (error) {
      // Keep host-owned recovery/refusal semantics; never propagate an opaque raw cause.
      const clean = new Error(redactText(error instanceof Error ? error.message : String(error), redaction));
      const refusal = error && typeof error === 'object'
        ? redactRefusal(Reflect.get(error, 'refusal'), redaction)
        : undefined;
      if (refusal) Object.assign(clean, { refusal });
      throw clean;
    }
  }
  try {
    return redactedReceipt(await checkedSend());
  } catch (err) {
    // Use the same dispatch/status provenance as both durable publication hosts.
    const classified = classifyWriteError(err, new Date().toISOString());
    if (err instanceof NetworkDeniedError && err.dispatched === false) {
      // This diagnostic is produced locally before dispatch; preserve it without its cause.
      throw new Error(`${intent.nodeType}: ${redactText(err.message, redaction)}`);
    }
    const status = classified.failure.status === undefined ? '' : `, HTTP ${classified.failure.status}`;
    const context = `${classified.failure.code}${status}`;
    const message = classified.state === 'failed'
      ? `${intent.nodeType}: request refused (${context}).`
      : `${intent.nodeType}: outcome unknown — the server may have applied this ${intent.operation} (${context}). Check the project before running this node again.`;
    // Server bodies/URLs and the original cause may echo a literal/Player bearer.
    throw new Error(redactText(message, redaction));
  }
}
