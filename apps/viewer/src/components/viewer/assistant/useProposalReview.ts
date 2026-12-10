/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState } from 'react';
import { useViewerStore } from '@/store';
import { modelChangeLibrary } from '@/lib/actions/receipts';
import type { ModelChangeReceipt } from '@/lib/actions/model-change-commit';

/**
 * Shared review lifecycle for assistant proposal cards (Cost, Group,
 * Structural, Zone Emission): prepares a validated review snapshot, marks it
 * stale when the store mutates, commits once while mounted, and persists the
 * resulting receipt.
 */
export function useProposalReview<R extends { validate(): void }>(
  label: string,
  subject: unknown,
) {
  const [review, setReview] = useState<R | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [receipt, setReceipt] = useState<ModelChangeReceipt | null>(null);
  const [receiptProblem, setReceiptProblem] = useState(false);
  const owner = useRef({ review: null as R | null, committing: false, mounted: true });

  useEffect(() => {
    const current = owner.current;
    current.mounted = true;
    const unsubscribe = useViewerStore.subscribe(() => {
      if (!current.review || current.committing) return;
      try { current.review.validate(); }
      catch (error) {
        console.warn(`[${label}] review became stale`, error);
        setStale(true);
      }
    });
    return () => { current.mounted = false; current.review = null; unsubscribe(); };
  }, [label, subject]);

  const refuse = (error: unknown) => {
    owner.current.review = null;
    setReview(null);
    setProblem(error instanceof Error ? error.message : String(error));
  };

  const prepare = (build: () => R): boolean => {
    try {
      const next = build();
      owner.current.review = next;
      setReview(next);
      setProblem(null);
      setStale(false);
      return true;
    } catch (error) {
      console.warn(`[${label}] review refused`, error);
      refuse(error);
      return false;
    }
  };

  const apply = (commit: (current: R) => ModelChangeReceipt, allowed = true) => {
    if (!allowed || !owner.current.mounted || owner.current.review !== review || !review || stale || receipt) return;
    try {
      owner.current.committing = true;
      const result = commit(review);
      owner.current.review = null;
      setReceipt(result);
      setProblem(null);
      void modelChangeLibrary.put(result.id, result).then((saved) => {
        if (owner.current.mounted) setReceiptProblem(!saved);
      }).catch((error) => {
        console.warn(`[${label}] receipt could not be stored`, error);
        if (owner.current.mounted) setReceiptProblem(true);
      });
    } catch (error) {
      console.warn(`[${label}] apply refused`, error);
      setProblem(error instanceof Error ? error.message : String(error));
      setStale(true);
    } finally {
      owner.current.committing = false;
    }
  };

  return { review, problem, setProblem, stale, receipt, receiptProblem, owner, refuse, prepare, apply };
}
