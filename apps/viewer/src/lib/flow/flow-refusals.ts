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
import { registerEnglish } from '@/i18n/registry';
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

/** The refusal behind anything a run threw. */
export function flowRefusalFrom(error: unknown): Refusal {
  const own = refusalFrom(error);
  if (own.message) return own;
  if (error instanceof WorkflowBusy) return detailedFlowRefusal(own.reason, 'busy');
  if (error instanceof WorkflowResourceError) return detailedFlowRefusal(own.reason, 'resource', { kind: error.kind });
  if (error instanceof CheckpointError && error.code !== 'graph-changed' && error.code !== 'sources-changed') return detailedFlowRefusal(own.reason, `review.${error.code}`);
  // Stop, Cancel and every superseding change end a run with an AbortError.
  if (error instanceof DOMException && error.name === 'AbortError') return detailedFlowRefusal(own.reason, 'cancelled');
  return own;
}
