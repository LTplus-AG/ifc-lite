/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import { effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import { StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';
import type { ViewerState } from '@/store';
import { recordModellingEdit, type ModelEditTarget } from '@/store/slices/mutation-modelling-records';
import { mutationDenial } from '@/store/mutation-permission';
import { sameReportEvidence } from '@/lib/flow/report-provenance';
import { readOnlyModelEditLease } from './model-authoring-read-target';
import { batchDigest } from './model-change-preview';
import type { ModelChangeReceipt } from './model-change-commit';

export interface GraphNativeRecord { expressId: number; type: string; attributes: unknown[] }
export interface GraphDelta<R extends GraphNativeRecord = GraphNativeRecord> { expressId: number; before: R | null; after: R | null }
export interface GraphProposalLike { modelId: string; title: string; expected: unknown; operations: ReadonlyArray<{ op: string }> }
export interface GraphSnapshotLike<R extends GraphNativeRecord = GraphNativeRecord> { selected: number[]; records: ReadonlyArray<R> }
export interface GraphReview<P extends GraphProposalLike, S extends GraphSnapshotLike<R>, W, R extends GraphNativeRecord = GraphNativeRecord> {
  proposal: P;
  approved: ReadonlySet<number>;
  snapshot: S;
  delta: GraphDelta<R>[];
  validate(): void;
  /** Cheap and permanent: the loaded sources and edit revisions this review bound are unchanged. */
  sourcesCurrent(): boolean;
  commit(): { rows: W[]; delta: GraphDelta<R>[]; batchId: string };
}

interface ReviewedGraphConfig<P extends GraphProposalLike, S extends GraphSnapshotLike<R>, W, R extends GraphNativeRecord> {
  label: string;
  parseProposal: (raw: string) => P;
  readSnapshot: (target: ModelEditTarget, selected: readonly number[]) => S;
  writeOperations: (state: ViewerState, target: ModelEditTarget, draft: StoreEditor, proposal: P, snapshot: S, approved: ReadonlySet<number>) => W[];
}

export function prepareReviewedGraph<P extends GraphProposalLike, S extends GraphSnapshotLike<R>, W, R extends GraphNativeRecord = GraphNativeRecord>(
  store: StoreApi<ViewerState>,
  input: P,
  approval: ReadonlySet<number> | undefined,
  { label, parseProposal, readSnapshot, writeOperations }: ReviewedGraphConfig<P, S, W, R>,
): GraphReview<P, S, W, R> {
  const proposal = parseProposal(JSON.stringify(input));
  const signature = JSON.stringify(proposal), state = store.getState();
  const denial = mutationDenial(state, proposal.modelId);
  if (denial) throw new Error(denial);
  const lease = readOnlyModelEditLease(state, proposal.modelId);
  if (!lease) throw new Error(`The loaded native ${label} model is unavailable`);
  const expected = proposal.expected;
  if (!expected || typeof expected !== 'object' || !('selected' in expected) || !Array.isArray(expected.selected)
    || expected.selected.length > 100 || expected.selected.some(id => typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1)) {
    throw new Error(`Supply the complete native ${label} snapshot with its explicit captured target population`);
  }
  const snapshot = readSnapshot(lease.target, expected.selected);
  if (!sameReportEvidence(expected, snapshot)) throw new Error(`The supplied complete ${label} graph differs from the current native source; attach it again`);
  const approved = new Set(approval ?? proposal.operations.map((_, index) => index));
  if (!approved.size || [...approved].some(index => !Number.isInteger(index) || index < 0 || index >= proposal.operations.length)) {
    throw new Error(`Approve at least one existing ${label} operation`);
  }
  const captured = [...state.models].map(([id, model]) => ({
    id, model, store: model.ifcDataStore, source: model.ifcDataStore?.source,
    hash: model.sourceContentHash, fingerprint: model.sourceFingerprint,
    view: state.mutationViews.get(id), revision: state.mutationViews.get(id)?.getMutationRevision(),
  }));
  const preview = lease.target.view.prepareAtomic(view => {
    // Native StoreEditor belongs only to the detached lease; no allocator or live history is touched.
    const draft = new StoreEditor(lease.target.dataStore, view);
    const rows = writeOperations(state, lease.target, draft, proposal, snapshot, approved);
    const after = readSnapshot({ ...lease.target, editor: draft, view: draft.getMutationView() }, snapshot.selected);
    const ids = new Set([...snapshot.records, ...after.records].map(row => row.expressId));
    for (const change of draft.getMutationView().getEffectiveChanges()) ids.add(change.entityId);
    if (ids.size > 400) throw new Error(`The complete native ${label} delta exceeds the review limit`);
    const delta: GraphDelta<R>[] = [];
    for (const expressId of [...ids].sort((a, b) => a - b)) {
      const beforeRecord = effectiveMetadataRecord(lease.target.dataStore, expressId, lease.target.view);
      const afterRecord = effectiveMetadataRecord(lease.target.dataStore, expressId, draft.getMutationView());
      const native = (record: typeof beforeRecord): R | null =>
        record ? ({ expressId, type: record.type, attributes: structuredClone(record.attributes) as unknown[] } as R) : null;
      const before = native(beforeRecord), next = native(afterRecord);
      if (!sameReportEvidence(before, next)) delta.push({ expressId, before, after: next });
    }
    return { rows, delta };
  }).result;
  if (!preview.delta.length) throw new Error('The approved native operations make no change');
  // Fresh created GUIDs are native random identities, not a promised literal preview GUID.
  // Existing records, including every shared referrer/cascade target, are captured exactly.
  const reviewSignature = JSON.stringify({ snapshot, approved: [...approved], delta: preview.delta });
  const sourcesCurrent = (initializing = false) => captured.length === store.getState().models.size && captured.every(row => {
    const current = store.getState(), model = current.models.get(row.id), view = current.mutationViews.get(row.id);
    const initializingTarget = initializing && row.id === proposal.modelId && !row.view && !view?.getEffectiveChanges().length;
    return model === row.model && model?.ifcDataStore === row.store && model?.ifcDataStore?.source === row.source
      && model?.sourceContentHash === row.hash && model?.sourceFingerprint === row.fingerprint
      && ((view === row.view && view?.getMutationRevision() === row.revision) || initializingTarget);
  });
  const validate = (initializing = false) => {
    if (reviewSignature !== JSON.stringify({ snapshot, approved: [...approved], delta: preview.delta })) throw new Error(`The reviewed ${label} choices or native delta changed`);
    if (signature !== JSON.stringify(proposal)) throw new Error(`The reviewed ${label} proposal changed`);
    if (!sourcesCurrent(initializing)) throw new Error(`The loaded source or native ${label} graph changed after review; prepare again`);
    // Apply may initialize the canonical live editor's allocator watermark after the first held-lease check.
    // It is synchronous; source/revision and exact native snapshot are checked again before the first draft write.
    if (!initializing) lease.validate();
    const permission = mutationDenial(store.getState(), proposal.modelId);
    if (permission) throw new Error(permission);
  };
  let used = false;
  return {
    proposal, approved, snapshot, delta: preview.delta,
    validate: () => validate(),
    sourcesCurrent: () => sourcesCurrent(),
    commit: () => {
      if (used) throw new Error(`This ${label} review has already been applied`);
      validate();
      const batchId = crypto.randomUUID();
      const rows = recordModellingEdit(store, proposal.modelId, (_methods, draft) => {
        // Validate at the native transaction boundary before the first write.
        validate(true);
        const current = readSnapshot({ ...lease.target, editor: draft, view: draft.getMutationView() }, snapshot.selected);
        if (!sameReportEvidence(current, snapshot)) throw new Error(`The complete ${label} source differs at the native commit boundary`);
        return writeOperations(store.getState(), lease.target, draft, proposal, snapshot, approved);
      }, batchId);
      used = true;
      return { rows, delta: preview.delta, batchId };
    },
  };
}

export function graphReviewDigest(review: { proposal: unknown; approved: ReadonlySet<number>; snapshot: unknown; delta: unknown }): string {
  return batchDigest({ proposal: review.proposal, approved: [...review.approved], snapshot: review.snapshot, delta: review.delta });
}

interface ReceiptReview<W, TPrior> {
  proposal: { modelId: string; title: string; operations: ReadonlyArray<{ op: ModelChangeReceipt['applied'][number]['op'] }> };
  approved: ReadonlySet<number>;
  snapshot: { records: ReadonlyArray<TPrior> };
  delta: unknown;
  commit(): { rows: W[]; batchId: string };
}

interface GlobalIdContext<W, TPrior> {
  row: W;
  expressId: number;
  after: ReturnType<typeof effectiveMetadataRecord>;
  prior: TPrior | undefined;
  dataStore: IfcDataStore;
  view: MutablePropertyView;
}

export function commitReviewedGraphReceipt<W extends { index: number; expressId?: number | null }, TPrior extends { expressId: number }>(
  store: StoreApi<ViewerState>,
  review: ReceiptReview<W, TPrior>,
  kind: ModelChangeReceipt['kind'],
  origin: string,
  resolveGlobalId: (ctx: GlobalIdContext<W, TPrior>) => unknown,
): ModelChangeReceipt {
  const digest = graphReviewDigest(review);
  const { rows, batchId } = review.commit();
  const modelId = review.proposal.modelId, state = store.getState();
  const dataStore = state.models.get(modelId)!.ifcDataStore!, view = state.mutationViews.get(modelId)!;
  return {
    version: 1, kind, id: crypto.randomUUID(), title: review.proposal.title, digest,
    createdAt: new Date().toISOString(), origin, status: 'applied', batches: [{ modelId, batchId }],
    applied: rows.map(row => {
      const expressId = row.expressId!;
      const after = effectiveMetadataRecord(dataStore, expressId, view);
      const prior = review.snapshot.records.find(record => record.expressId === expressId);
      const globalId = resolveGlobalId({ row, expressId, after, prior, dataStore, view });
      return {
        index: row.index, op: review.proposal.operations[row.index].op, expressId, modelId,
        globalId: typeof globalId === 'string' ? globalId : '', field: review.proposal.operations[row.index].op,
        before: prior ? JSON.stringify(prior) : null, after: after ? JSON.stringify({ expressId, ...after }) : null,
      };
    }),
    skipped: review.proposal.operations.flatMap((_, index) => review.approved.has(index) ? [] : [{ index, status: 'not-approved' as const }]),
  };
}
