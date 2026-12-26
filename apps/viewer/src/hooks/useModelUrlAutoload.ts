/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Auto-load a model from `?model=<URL>` (used by the landing-page iframe to
 * drop a sample IFC into the viewer on first mount). Extracted from
 * `ViewerLayout.tsx` (#5851): a malformed URL, a cross-origin URL and a
 * failed fetch used to end in `console.error` only, so the user saw an empty
 * viewer with no explanation. Each now reports through the shared
 * `showLoadError` helper, so the in-viewport load-error card shows it, with
 * Retry re-running this same attempt.
 *
 * SECURITY: only SAME-ORIGIN model URLs are fetched. `?model=` is fully
 * attacker-controllable (any link can set it), so honouring an arbitrary
 * cross-origin URL is a drive-by model-injection vector. We resolve the
 * param against the current document and require its origin to match
 * `window.location.origin`; a cross-origin URL is refused, never fetched.
 */

import { downloadedModelFile } from '@/lib/downloaded-model';
import { useEffect, useRef } from 'react';
import { useIfcLoader } from './useIfcLoader.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useWebGpuOpenGuard } from './useWebGpuOpenGuard';
import { watchLoadSupersession } from './modelLoadCanceller.js';
import { showLoadError } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { useTranslation, type TranslationKey } from '@/i18n';
import { markLoadIntent } from '@/lib/load-intent';
import { pageUrlModelAllowed } from '@/lib/processed-model';

export function useModelUrlAutoload(): void {
  // The loader and federation hooks subscribe to actions only; `useIfc()` also
  // subscribes to `models`, which re-rendered the whole viewer shell (#6232).
  const { addModel } = useIfcFederation(useIfcLoader().loadFile);
  const { webgpu, guard: guardWebGpu } = useWebGpuOpenGuard();
  const { t } = useTranslation();
  const autoloadDoneRef = useRef(false);
  // Navigation may change the query and relative URL base while the adapter
  // probe is pending. Preserve the source requested on this mount.
  const sourceRef = useRef<{ modelUrl: string | null; baseUrl: string } | null>(null);
  if (sourceRef.current === null) {
    const params = new URLSearchParams(window.location.search);
    sourceRef.current = {
      // The processed entry owns this page request, including its malformed-link error.
      modelUrl: params.has('processed') ? null : params.get('model'),
      baseUrl: window.location.href,
    };
  }

  useEffect(() => {
    // `useWebGPU`'s adapter probe is async; wait for it to settle so the
    // guard below gets a definitive answer instead of racing it (the effect
    // re-runs once `webgpu.checking` flips).
    if (webgpu.checking) return;
    if (autoloadDoneRef.current) return;
    const source = sourceRef.current;
    if (!source) return;
    const { modelUrl, baseUrl: sourceBaseUrl } = source;
    if (!modelUrl) return;
    autoloadDoneRef.current = true;

    // `retry` is required at every call (#5851 review): a malformed or
    // cross-origin URL is the SAME url string on every attempt, so retrying
    // it can never differ — null, no Retry button. A fetch failure may well
    // be transient, so it gets a real retry over this same attempt.
    const fail = (key: TranslationKey, code: string, retry: (() => void) | null, values?: Record<string, string>) => {
      const { setError, setLastLoadRetry } = useViewerStore.getState();
      showLoadError(setError, setLastLoadRetry, t(key, values), code, retry);
    };

    let resolvedUrl: URL | null = null;
    const attempt = async () => {
      if (!pageUrlModelAllowed('model')) return; // a host asked for its own model; checked again on Retry
      markLoadIntent(); // the model is fetched before the load starts
      // Replay-safe (a fetch, no gesture): Retry on the unsupported card may
      // re-run it after the re-check. This effect never reaches the guard
      // while the check is still running; it waits for the check instead.
      if (!guardWebGpu(() => { void attempt(); }, { replay: 'free' })) return;
      // Resolve (supports relative paths) and enforce same-origin before fetching.
      let source: URL;
      try {
        source = resolvedUrl ?? new URL(modelUrl, sourceBaseUrl);
        resolvedUrl = source;
      } catch {
        fail('viewportLighting.container.modelUrlAutoload.malformedUrl', 'model_url_malformed', null);
        return;
      }
      if (source.origin !== window.location.origin) {
        fail('viewportLighting.container.modelUrlAutoload.crossOrigin', 'model_url_cross_origin', null);
        return;
      }
      // A load the user starts while the model downloads is what they want
      // to see; the autoload then drops out quietly (L9).
      const supersession = watchLoadSupersession('any');
      try {
        const res = await fetch(source.href, { signal: supersession.signal });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        const blob = await res.blob();
        if (supersession.signal.aborted) return;
        supersession.stop(); // the add below is this autoload's own load
        const filename = source.pathname.split('/').pop() || 'model.ifc';
        const file = downloadedModelFile(blob, filename, blob.type || 'application/x-step');
        await addModel(file);
      } catch (err) {
        if (supersession.signal.aborted) return;
        const reason = err instanceof Error ? err.message : String(err);
        fail('viewportLighting.container.modelUrlAutoload.fetchFailed', 'model_url_fetch_failed',
          () => { void attempt(); }, { reason });
      } finally {
        supersession.stop();
      }
    };

    void attempt();
  }, [addModel, guardWebGpu, t, webgpu.checking]);
}
