/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Why a workflow run failed (#14911), with the catalogue it is written in.
 * The English `reason` is what the assistant, the log and a saved checkpoint
 * keep; the interface resolves `message` when it shows it.
 */

import type { NodeAvailability } from '@ifc-lite/flow';
import { CheckpointError } from '@ifc-lite/flow/checkpoint';
import { en, type TranslationKey } from '@/i18n/en';
import { lazyMessageParameters } from '@/i18n/lazy-catalogue-shape';
import { registerEnglish } from '@/i18n/registry';
import type { TranslationParameter } from '@/i18n/types';
import { workflowRefusalsEn } from '@/i18n/catalogues/workflow-refusals.en';
import { refusal, refusalFrom, RefusalError, type Refusal, type RefusalMessage } from '@/lib/refusal';
import { WorkflowBusy, WorkflowResourceError } from './run-session';

registerEnglish(workflowRefusalsEn);

type FlowRefusalKey = keyof typeof workflowRefusalsEn extends `workflowRefusal.${infer Tail}` ? Tail : never;

export const flowRefusal = (key: FlowRefusalKey, params?: RefusalMessage['params']): Refusal => refusal(`workflowRefusal.${key}`, params);

export const flowError = (key: FlowRefusalKey, params?: RefusalMessage['params']): RefusalError => new RefusalError(flowRefusal(key, params));

/** The user reads the catalogue sentence; `reason` keeps the details a package gave in English. */
export const detailedFlowRefusal = (reason: string, key: FlowRefusalKey, params?: RefusalMessage['params']): Refusal =>
  ({ reason, message: flowRefusal(key, params).message });

/** Run a parser of a package that throws English sentences without a code. */
export function parsedForFlow<T>(parse: () => T, key: FlowRefusalKey, params?: RefusalMessage['params']): T {
  try { return parse(); } catch (error) {
    if (error instanceof RefusalError) throw error;
    throw new RefusalError(detailedFlowRefusal(refusalFrom(error).reason, key, params));
  }
}

/** Nodes this viewer cannot run, by the reason a user can act on. */
export function unavailableNodes(nodes: readonly NodeAvailability[]): RefusalError {
  const reason = nodes.map((n) => `${n.nodeId}: ${n.reasons.join(', ')}`).join('; ');
  const name = (list: readonly NodeAvailability[]) => list.map((n) => `${n.nodeId} (${n.type})`).join(', ');
  const ai = nodes.filter((n) => n.status === 'unavailable' && n.type.startsWith('ai.')), unknown = nodes.filter((n) => n.status === 'unknown');
  return new RefusalError(ai.length > 0 ? detailedFlowRefusal(reason, 'needsAi', { nodes: name(ai) })
    : unknown.length > 0 ? detailedFlowRefusal(reason, 'unknownNodes', { nodes: name(unknown) })
    : detailedFlowRefusal(reason, 'unavailableNodes', { nodes: name(nodes) }));
}

const MAX_CARRIED_DEPTH = 4;
const PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

function isTranslationKey(key: string): key is TranslationKey {
  return Object.hasOwn(en, key) || lazyMessageParameters(key) !== null;
}

function requiredPlaceholders(key: TranslationKey): readonly string[] {
  const lazy = lazyMessageParameters(key);
  if (lazy !== null) return lazy;
  const value = Object.hasOwn(en, key) ? en[key as keyof typeof en] : undefined;
  if (value === undefined) return [];
  const forms = typeof value === 'string' ? [value] : Object.values(value);
  return [...new Set(forms.flatMap((form) => [...form.matchAll(PLACEHOLDER_RE)].map((match) => match[1])))];
}

/** Validate a structured refusal carried across a package boundary (e.g. `sendBcfWrite`). */
function readStructuredRefusal(raw: unknown, depth = 0): Refusal | undefined {
  if (depth > MAX_CARRIED_DEPTH || !raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const reason: unknown = Reflect.get(raw, 'reason');
  if (typeof reason !== 'string') return undefined;
  const rawMessage: unknown = Reflect.get(raw, 'message');
  if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage)) return { reason };
  const labelKey: unknown = Reflect.get(rawMessage, 'labelKey');
  if (typeof labelKey !== 'string' || !isTranslationKey(labelKey)) return { reason };
  const rawParams: unknown = Reflect.get(rawMessage, 'params');
  const params: Record<string, TranslationParameter | Refusal> = {};
  if (rawParams !== undefined) {
    if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) return { reason };
    for (const [key, value] of Object.entries(rawParams)) {
      if (typeof value === 'string' || typeof value === 'number') params[key] = value;
      else {
        const nested = readStructuredRefusal(value, depth + 1);
        if (nested) params[key] = nested;
      }
    }
  }
  if (requiredPlaceholders(labelKey).some((name) => !Object.hasOwn(params, name))) return { reason };
  return { reason, message: { labelKey, ...(Object.keys(params).length > 0 ? { params } : {}) } };
}

function readBcfPartialBatch(error: unknown): { readonly count: number; readonly guids: readonly string[] } | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const raw: unknown = Reflect.get(error, 'bcfPartialBatch');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const count: unknown = Reflect.get(raw, 'count');
  const guids: unknown = Reflect.get(raw, 'guids');
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1
    || !Array.isArray(guids) || !guids.every((item): item is string => typeof item === 'string')) return undefined;
  return { count, guids };
}

// #14777: no endpoint, response body or supplied field value enters the catalogue.
function bcfNodeRefusal(error: unknown, reason: string): Refusal | undefined {
  if (!(error instanceof Error) || !('bcfDiagnostic' in error)) return;
  const data = error.bcfDiagnostic;
  if (!data || typeof data !== 'object' || !('node' in data) || !('kind' in data)) return;
  const { node, kind } = data;
  if (node !== 'bcf.createTopic' && node !== 'bcf.addComment' && node !== 'bcf.listTopics') return;
  if (kind === 'missingTitle' && node === 'bcf.createTopic') {
    if (!('row' in data)) return detailedFlowRefusal(reason, 'bcf.missingTitle', { node });
    const row = data.row;
    if (typeof row === 'number' && Number.isSafeInteger(row) && row > 0) {
      return detailedFlowRefusal(reason, 'bcf.missingRowTitle', { node, row });
    }
  }
  if (kind === 'required' && 'field' in data) {
    const field = data.field;
    if (field === 'baseUrl' || field === 'projectId' || field === 'topicGuid' || field === 'comment') {
      return detailedFlowRefusal(reason, 'bcf.required', { node, field });
    }
  }
  if (kind === 'invalidBaseUrl') return detailedFlowRefusal(reason, 'bcf.invalidBaseUrl', { node });
  if (kind === 'networkDenied') return detailedFlowRefusal(reason, 'bcf.networkDenied', { node });
  if (kind === 'responseLimit' && 'maxBytes' in data) {
    const limit = data.maxBytes;
    if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
      return detailedFlowRefusal(reason, 'bcf.responseLimit', { node, limit });
    }
  }
}

/** The refusal behind anything a run threw. */
export function flowRefusalFrom(error: unknown): Refusal {
  const own = refusalFrom(error);
  if (own.message) return own;
  const partial = readBcfPartialBatch(error);
  if (partial) {
    const inner = error instanceof Error && error.cause !== undefined ? flowRefusalFrom(error.cause) : { reason: own.reason };
    return detailedFlowRefusal(own.reason, 'bcf.partialBatch', {
      count: partial.count,
      guids: partial.guids.join(', '),
      reason: inner,
    });
  }
  const carried = error && typeof error === 'object' ? readStructuredRefusal(Reflect.get(error, 'refusal')) : undefined;
  if (carried?.message) return carried;
  const diagnostic = bcfNodeRefusal(error, own.reason);
  if (diagnostic) return diagnostic;
  if (error instanceof WorkflowBusy) return detailedFlowRefusal(own.reason, 'busy');
  if (error instanceof WorkflowResourceError) return detailedFlowRefusal(own.reason, 'resource', { kind: error.kind });
  if (error instanceof CheckpointError && error.code !== 'graph-changed' && error.code !== 'sources-changed') return detailedFlowRefusal(own.reason, `review.${error.code}`);
  // Stop, Cancel and every superseding change end a run with an AbortError.
  if (error instanceof DOMException && error.name === 'AbortError') return detailedFlowRefusal(own.reason, 'cancelled');
  return own;
}
