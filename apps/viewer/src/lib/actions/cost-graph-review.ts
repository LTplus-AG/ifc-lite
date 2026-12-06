/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import { readCostSnapshot, type CostNativeRecord, type CostSnapshot } from './cost-graph-evidence';
import { parseCostProposal, type CostProposal } from './cost-graph-proposal';
import { writeCostOperations, type CostWriteRow } from './cost-graph-native';
import { graphReviewDigest, prepareReviewedGraph, type GraphDelta, type GraphReview } from './graph-review-shared';

export type CostDelta = GraphDelta<CostNativeRecord>;
export type CostReview = Omit<GraphReview<CostProposal, CostSnapshot, CostWriteRow, CostNativeRecord>, 'sourcesCurrent'>;

/** Native dry-run and Apply share the same SDK graph factory; neither cost evaluator nor pricing logic is forked. */
export function prepareCostReview(store: StoreApi<ViewerState>, input: CostProposal, approval?: ReadonlySet<number>): CostReview {
  return prepareReviewedGraph(store, input, approval, {
    label: 'Cost',
    parseProposal: parseCostProposal,
    readSnapshot: readCostSnapshot,
    writeOperations: writeCostOperations,
  });
}

export function costReviewDigest(review: CostReview): string {
  return graphReviewDigest(review);
}
