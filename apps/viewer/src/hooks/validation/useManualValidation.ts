/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * File lifecycle of the Manual validation tab (#6401): new checklist, open
 * a `.checklist.json`, reopen a recent one, save (download) the current
 * one. The checklist itself and its answers live in `manualValidationSlice`;
 * this hook only owns the transient error and the recent list, the same
 * split `useInformationValidation` has for rule sets.
 */

import { useCallback, useState } from 'react';
import { useViewerStore } from '@/store';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { useTranslation } from '@/i18n';
import { refusal, RefusalError, shownRefusal, type Refusal } from '@/lib/refusal';
import { parseChecklistText, type ChecklistTemplate } from '@/lib/validation/manual/checklist';
import { exportChecklist, importChecklistFile } from '@/lib/validation/manual/checklist-io-browser';
import {
  addRecentChecklist, loadRecentChecklists, removeRecentChecklist, type RecentChecklist,
} from '@/lib/validation/manual/recent-checklists';

interface OpenChecklistResult { ok: boolean; superseded?: boolean }

export interface UseManualValidationResult {
  checklist: ChecklistTemplate | null;
  newChecklist: () => void;
  /**
   * Parse a picked file; `ok: false` also lands in `error`. A pick overtaken
   * by a later pick, `close` or another checklist becoming the active one
   * (New, Recent, the library) is dropped (`superseded`): its file never
   * replaces what the user moved on to.
   */
  openFromFile: (file: File) => Promise<OpenChecklistResult>;
  loadFromRecent: (entry: RecentChecklist) => void;
  /** Download the current checklist and cache it under "Recent". */
  save: () => void;
  close: () => void;
  recent: RecentChecklist[];
  error: string | null;
}

export function useManualValidation(): UseManualValidationResult {
  const { t } = useTranslation();
  const checklist = useViewerStore((s) => s.manualChecklist);
  const setChecklist = useViewerStore((s) => s.setManualChecklist);
  const newManualChecklist = useViewerStore((s) => s.newManualChecklist);
  const [recent, setRecent] = useState<RecentChecklist[]>(() => loadRecentChecklists());
  const [error, setError] = useState<Refusal | null>(null);

  const recentName = useCallback(
    (template: ChecklistTemplate) => template.name.trim() || t('manualValidation.name.placeholder'),
    [t],
  );

  // A later pick and `close` end a file read still in flight. Every other way of
  // choosing a checklist (New, Recent, the library, the agent tools) changes the
  // active id in the store, which the read compares before it lands.
  const opening = useAsyncRun<OpenChecklistResult>({ label: 'manual checklist open' });
  const { restart: restartOpen, reset: resetOpen } = opening;

  const newChecklist = useCallback(() => {
    newManualChecklist();
    setError(null);
  }, [newManualChecklist]);

  const openFromFile = useCallback(async (file: File) => {
    const activeId = useViewerStore.getState().manualLibrary.activeId;
    const outcome = await restartOpen(async ({ isCurrent }) => {
      const result = await importChecklistFile(file);
      if (!isCurrent() || useViewerStore.getState().manualLibrary.activeId !== activeId) return { ok: false, superseded: true };
      if (!result.ok) {
        setError(refusal('manualValidation.error.invalidFile', { name: file.name, detail: new RefusalError(result).refusal }));
        return { ok: false };
      }
      setChecklist(result.template);
      setError(null);
      setRecent(addRecentChecklist(recentName(result.template), JSON.stringify(result.template, null, 2)));
      return { ok: true };
    });
    return outcome.kind === 'succeeded' ? outcome.result : { ok: false, superseded: true };
  }, [recentName, restartOpen, setChecklist]);

  const loadFromRecent = useCallback((entry: RecentChecklist) => {
    const result = parseChecklistText(entry.content);
    if (!result.ok) {
      setError(refusal('manualValidation.error.corruptRecent', { name: entry.name }));
      setRecent(removeRecentChecklist(entry.name));
      return;
    }
    setChecklist(result.template);
    setError(null);
  }, [setChecklist]);

  const save = useCallback(() => {
    if (!checklist) return;
    const text = exportChecklist(checklist);
    setRecent(addRecentChecklist(recentName(checklist), text));
  }, [checklist, recentName]);

  const close = useCallback(() => {
    resetOpen();
    setChecklist(null);
    setError(null);
  }, [resetOpen, setChecklist]);

  return { checklist, newChecklist, openFromFile, loadFromRecent, save, close, recent, error: error && shownRefusal(error, t) };
}
