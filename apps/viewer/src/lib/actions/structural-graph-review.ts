/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import { readStructuralSnapshot, type StructuralNativeRecord, type StructuralSnapshot } from './structural-graph-evidence';
import { parseStructuralProposal, type StructuralProposal } from './structural-graph-proposal';
import { writeStructuralOperations, type StructuralWriteRow } from './structural-graph-native';
import { graphReviewDigest, prepareReviewedGraph, type GraphDelta, type GraphReview } from './graph-review-shared';

export type StructuralDelta = GraphDelta<StructuralNativeRecord>;
export type StructuralReview = GraphReview<StructuralProposal, StructuralSnapshot, StructuralWriteRow, StructuralNativeRecord>;

/** Native dry-run and Apply share the same SDK graph factory; no engineering or load analysis is performed. */
export function prepareStructuralReview(store: StoreApi<ViewerState>, input: StructuralProposal, approval?: ReadonlySet<number>): StructuralReview {
  return prepareReviewedGraph(store, input, approval, {
    label: 'Structural',
    parseProposal: parseStructuralProposal,
    readSnapshot: readStructuralSnapshot,
    writeOperations: writeStructuralOperations,
  });
}

export function structuralReviewDigest(review: StructuralReview): string {
  return graphReviewDigest(review);
}
