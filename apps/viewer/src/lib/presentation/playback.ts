/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { isToolAvailable } from '@/lib/features/tools';
import { DEFAULT_TRANSITION_MS } from '@/store/basket/view-transition';
/** How long one saved view stays up during playback: its dispatched transition plus a settle margin. */
export function presentationStepMs(view: { transitionMs?: number | null }): number {
  const t = view.transitionMs;
  return (t && Number.isFinite(t) && t > 0 ? t : DEFAULT_TRANSITION_MS) + 180;
}
export interface PresentationPlaybackState { state: 'idle' | 'running' | 'succeeded' | 'cancelled' | 'failed'; current_view_id: string | null; played: number; error: string | null }
let snapshot: PresentationPlaybackState = { state: 'idle', current_view_id: null, played: 0, error: null };
let controller: AbortController | null = null;
const listeners = new Set<() => void>();
function publish(update: Partial<PresentationPlaybackState>) { snapshot = { ...snapshot, ...update }; for (const listener of listeners) listener(); }
export const presentationPlaybackState = () => snapshot;
export function usePresentationPlayback() { return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, presentationPlaybackState, presentationPlaybackState); }
/** Ends the run at once, as Stop did before the shared service: the run's pending
 * wait rejects later, but the stopped run no longer owns the published state. */
export function stopPresentationPlayback(): void {
  const running = controller; if (!running) return;
  controller = null; running.abort();
  publish({ state: 'cancelled', error: null });
}
function delay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('Playback cancelled', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve(); }, milliseconds);
    signal.addEventListener('abort', aborted, { once: true }); if (signal.aborted) aborted();
  });
}
/** The Presentation panel's native sequence: activate, then wait its transition + 180ms.
 * Completion describes the saved-view sequence; native camera callbacks expose no settle signal.
 * repetitions=0 is reserved for the UI's explicitly selected continuous-loop control.
 */
export async function playNativePresentation(viewIds: readonly string[], options: { repetitions: number; maxDurationMs?: number; signal?: AbortSignal; beforeActivate?: (apply: () => void) => void } = { repetitions: 1 }): Promise<PresentationPlaybackState> {
  if (controller) throw new Error('A native presentation sequence is already running.');
  if (!viewIds.length) throw new Error('No presentation views were supplied.');
  const views = [...viewIds];
  const available = new Set(useViewerStore.getState().basketViews.map(view => view.id));
  if (views.some(id => !available.has(id))) throw new Error('Unknown saved presentation view.');
  const abort = new AbortController(); controller = abort;
  const cancelled = () => abort.abort(options.signal?.reason); options.signal?.addEventListener('abort', cancelled, { once: true });
  const owns = () => controller === abort;
  let final: PresentationPlaybackState = { state: 'running', current_view_id: null, played: 0, error: null };
  const report = (update: Partial<PresentationPlaybackState>) => { final = { ...final, ...update }; if (owns()) publish(update); };
  let elapsed = 0;
  report(final);
  try {
    const { activateBasketViewFromStore } = await import('@/store/basket/basketViewActivator');
    for (let repetition = 0; options.repetitions === 0 || repetition < options.repetitions; repetition++) for (const id of views) {
      abort.signal.throwIfAborted(); options.signal?.throwIfAborted();
      let stepMs = 0;
      const apply = () => {
        const current = useViewerStore.getState().basketViews.find(row => row.id === id);
        if (!current) throw new Error('A saved view was deleted during playback.');
        if (current.section?.plane.enabled && !isToolAvailable('section')) throw new Error('Section tools are disabled by the host.');
        stepMs = presentationStepMs(current);
        if (options.maxDurationMs !== undefined && elapsed + stepMs > options.maxDurationMs) {
          throw new Error('The saved-view sequence exceeded its duration limit.');
        }
        activateBasketViewFromStore(current.id);
      };
      if (options.beforeActivate) options.beforeActivate(apply); else apply();
      report({ current_view_id: id, played: final.played + 1 });
      elapsed += stepMs;
      await delay(stepMs, abort.signal);
      if (!useViewerStore.getState().basketViews.some(row => row.id === id)) throw new Error('A saved view was deleted during playback.');
    }
    report({ state: 'succeeded' });
  } catch (error) {
    report({ state: abort.signal.aborted || options.signal?.aborted ? 'cancelled' : 'failed', error: abort.signal.aborted ? null : error instanceof Error ? error.message : String(error) });
  } finally { options.signal?.removeEventListener('abort', cancelled); if (owns()) controller = null; }
  return final;
}
