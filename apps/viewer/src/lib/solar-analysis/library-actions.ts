/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import { useViewerStore } from '@/store';
import { captureAnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { ready } from './engine';
import { deleteStudy, listStudies, loadStudy, rebindStudy, saveStudy } from './library';
import { current, display, fail, patch, supersede } from './session';
import type { Study } from './types';

/**
 * What every library panel shows. It lives here and not in the panel, which can close and open
 * again while a study is being saved or loaded: that must neither start a second action next to
 * the first, nor miss what the first one did.
 */
export const useLibrary = create<{ names: string[]; pending: boolean }>(() => ({ names: [], pending: false }));

/** Run one library action. A second one waits for the user to ask again after the first. */
export async function perform(action: () => Promise<void>): Promise<void> {
  if (useLibrary.getState().pending) return;
  useLibrary.setState({ pending: true });
  patch({ error: '' });
  try {
    await action();
  } catch (error) {
    fail(error);
  } finally {
    useLibrary.setState({ pending: false });
  }
}

let listings = 0;
/** Read the names again. An older reading that arrives later does not replace a newer one. */
export async function refresh(): Promise<void> {
  const listing = ++listings;
  const names = await listStudies();
  if (listing === listings) useLibrary.setState({ names });
}

export async function open(name: string, compare: boolean): Promise<void> {
  const latest = supersede();
  // Clear or a new calculation withdraws this, so its failure is no longer news. Failed saves and deletes still are.
  const saved = await loadStudy(name).catch(error => { if (latest()) throw error; });
  if (!saved || !latest()) return;
  if (compare) {
    patch({ compare: saved, tab: 'results' });
    return;
  }
  if (saved.weather) await ready().catch(error => { if (latest()) throw error; });
  if (!latest()) return;
  const attached = rebindStudy(saved);
  display(attached ?? saved, attached ? captureAnalysisStamp(true) : null);
  if (attached?.viewpoint) useViewerStore.getState().cameraCallbacks.applyViewpoint?.(attached.viewpoint);
}

export async function save(study: Study, name: string, stale: boolean): Promise<void> {
  const viewpoint = stale ? study.viewpoint : useViewerStore.getState().cameraCallbacks.getViewpoint?.() ?? null;
  await saveStudy({ ...study, name, viewpoint });
  // The panel may have moved on to another study. Edits made meanwhile belong to this one.
  const shown = current().study;
  if (shown?.created === study.created && shown.name === study.name) patch({ study: { ...shown, name, viewpoint } });
  await refresh();
}

export async function remove(name: string): Promise<void> {
  await deleteStudy(name);
  await refresh();
}
