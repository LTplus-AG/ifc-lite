/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { STRUCTURAL_OPS } from './structural-graph-proposal';
import { GROUP_OPS } from './group-lifecycle-proposal';
import { isValidIfcGuid } from '@ifc-lite/encoding';


/**
 * Durable receipts of reviewed model changes, stored as a native content kind
 * so they survive reload, travel in backups and recover like other libraries.
 * Undo history itself is session state: after reload a receipt still records
 * what was applied, but its undo reports that the batch left the history.
 */

import { create } from 'zustand';
import { createContentLibrary, initialContentStatus, type ContentStatus } from '../storage/content-library';
import type { ContentDefinition } from '../storage/content-migration';
import type { AppliedChange, ModelChangeReceipt } from './model-change-commit';
import { AUTHORING_OPS } from './model-authoring';
import { COST_OPS } from './cost-graph-proposal';
import { VERDICT_SPEC_LIMIT, type ReceiptValidation } from './validation-verdicts';

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const scalar = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const OPS = new Set<string>(['property.set', 'property.delete', 'quantity.set', 'attribute.set', 'room.command', 'zones.emit', ...AUTHORING_OPS, ...COST_OPS, ...STRUCTURAL_OPS, ...GROUP_OPS]);

function applied(value: unknown): value is AppliedChange {
  return record(value) && Number.isInteger(value.index) && typeof value.op === 'string' && OPS.has(value.op) && typeof value.globalId === 'string'
    && (value.expressId === undefined || Number.isSafeInteger(value.expressId) && (value.expressId as number) > 0)
    && (!COST_OPS.includes(value.op as typeof COST_OPS[number]) || Number.isSafeInteger(value.expressId))
    && (!STRUCTURAL_OPS.includes(value.op as typeof STRUCTURAL_OPS[number]) || Number.isSafeInteger(value.expressId))
    && (!GROUP_OPS.includes(value.op as typeof GROUP_OPS[number]) || Number.isSafeInteger(value.expressId) && isValidIfcGuid(value.globalId))
    && typeof value.modelId === 'string' && typeof value.field === 'string' && scalar(value.before) && scalar(value.after);
}

const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
function verdicts(value: unknown): boolean {
  return Array.isArray(value) && value.length <= VERDICT_SPEC_LIMIT && value.every((item) => record(item)
    && typeof item.id === 'string' && typeof item.name === 'string' && count(item.passed) && count(item.failed));
}

/** Optional since P15; receipts written before it have no validation block. */
function validation(value: unknown): value is ReceiptValidation {
  return record(value) && (value.source === 'ids' || value.source === 'rules') && typeof value.title === 'string'
    && ['current', 'stale', 'unknown'].includes(String(value.beforeFreshness)) && verdicts(value.before)
    && (value.after === undefined || verdicts(value.after)) && (value.rerunAt === undefined || typeof value.rerunAt === 'string');
}

type SkipStatus = ModelChangeReceipt['skipped'][number]['status'];
/** Every status a reviewed producer has written; the union only ever grew, so no stored receipt names another. */
const SKIP_STATUSES: Readonly<Record<SkipStatus, true>> = { ready: true, unchanged: true, conflict: true, 'missing-target': true,
  'ambiguous-target': true, denied: true, unsupported: true, invalid: true, blocked: true, 'not-approved': true };
const skipStatus = (status: unknown): status is SkipStatus => typeof status === 'string' && Object.hasOwn(SKIP_STATUSES, status);

function isModelChangeReceipt(value: unknown): value is ModelChangeReceipt {
  if (!record(value) || value.version !== 1 || typeof value.id !== 'string' || !value.id || typeof value.title !== 'string'
    || typeof value.digest !== 'string' || typeof value.createdAt !== 'string' || typeof value.origin !== 'string'
    || (value.status !== 'applied' && value.status !== 'undone')
    || !Array.isArray(value.batches) || !Array.isArray(value.applied) || !Array.isArray(value.skipped)
    || value.applied.length > 1000 || value.skipped.length > 1000) return false;
  if (!value.batches.every((batch) => record(batch) && typeof batch.modelId === 'string' && typeof batch.batchId === 'string')) return false;
  if (!value.applied.every(applied)) return false;
  if (value.applied.some(row => COST_OPS.includes(row.op as typeof COST_OPS[number])) && value.kind !== 'cost.graph') return false;
  if (!value.skipped.every((skip) => record(skip) && Number.isInteger(skip.index) && skipStatus(skip.status))) return false;
  if (value.undoneAt !== undefined && typeof value.undoneAt !== 'string') return false;
  if (value.kind !== undefined && value.kind !== 'model.authoring' && value.kind !== 'room.command' && value.kind !== 'structural.graph' && value.kind !== 'cost.graph' && value.kind !== 'zones.emit' && value.kind !== 'group.lifecycle') return false;
  if (value.applied.some(item => record(item) && STRUCTURAL_OPS.includes(item.op as typeof STRUCTURAL_OPS[number])) && value.kind !== 'structural.graph') return false;
  if (value.applied.some(item => record(item) && item.op === 'zones.emit') && value.kind !== 'zones.emit') return false;
  if (value.applied.some(item => record(item) && GROUP_OPS.includes(item.op as typeof GROUP_OPS[number])) && value.kind !== 'group.lifecycle') return false;
  if (value.kind === 'group.lifecycle' && value.applied.some(item => !record(item) || !GROUP_OPS.includes(item.op as typeof GROUP_OPS[number]))) return false;
  if (value.validation !== undefined && !validation(value.validation)) return false;
  return true;
}

export function decodeModelChangeReceipt(value: unknown): ModelChangeReceipt | null {
  return isModelChangeReceipt(value) ? structuredClone(value) : null;
}

export const modelChangeContent: ContentDefinition<ModelChangeReceipt> = {
  kind: 'modelChanges', legacyKey: 'ifc-lite-model-change-receipts-v1', decode: decodeModelChangeReceipt,
};

export const useModelChangeReceipts = create<{ entries: ModelChangeReceipt[]; status: ContentStatus }>(
  () => ({ entries: [], status: initialContentStatus() }));
export const modelChangeLibrary = createContentLibrary(modelChangeContent,
  () => useModelChangeReceipts.getState().entries,
  (entries, status) => useModelChangeReceipts.setState({ entries, status }));
