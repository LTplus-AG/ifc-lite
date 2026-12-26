/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { downloadedModelFile } from '@/lib/downloaded-model';
import { useEffect, useRef, useState } from 'react';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useViewerStore } from '@/store';
import { buildExportFilename, sanitizeFilename, stripExtension } from '@/lib/export/download';
import { RegistryError } from '@/lib/registry/protocol';
import { useHandoffWorkspace } from '@/lib/registry/handoff-workspace';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { ensureBuiltInSourceProviders } from '@/services/sources/source-host-context';
/** Digest-verified IFC data enters the same load path as every other model. */
export function RegistryLaunchLoader() {
  const { t } = useTranslation(), { loadFile } = useIfcLoader();
  const loader = useRef(loadFile);
  useEffect(() => { loader.current = loadFile; }, [loadFile]);
  const [attempt, setAttempt] = useState(0), [busy, setBusy] = useState(true), [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController(); let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      setBusy(true); setError('');
      void (async () => {
        void ensureBuiltInSourceProviders().catch((cause: unknown) => console.warn('[sources] Failed to load built-in providers for registry handoff:', cause));
        const { handoff, sourceSession } = useHandoffWorkspace.getState();
        if (!handoff || !sourceSession) throw new RegistryError('Open the selected version again to authorize access.');
        const { pullHandoff } = await import('@/lib/registry/handoff-client');
        controller.signal.throwIfAborted();
        const received = await pullHandoff(handoff.source, sourceSession, controller.signal);
        controller.signal.throwIfAborted();
        const modelId = crypto.randomUUID();
        // A verified IFC layer can have a generic STEP filename or a misleading title.
        const filename = handoff.source.layer === undefined
          ? sanitizeFilename(received.filename, { fallback: 'model.ifc' })
          : buildExportFilename(stripExtension(received.filename) || 'model', 'ifc');
        await loader.current(downloadedModelFile(received.bytes, filename, 'application/x-step'), { kind: 'primary', modelId });
        controller.signal.throwIfAborted();
        const state = useViewerStore.getState(), loaded = state.models.get(modelId);
        if (state.error || loaded?.loadError || loaded?.loadState !== 'complete' || !loaded.ifcDataStore || state.activeModelId !== modelId) throw new RegistryError(loaded?.loadError || state.error || 'The selected model could not be opened.');
        state.setEditEnabled(handoff.intent === 'edit'); state.setSourcesPanelVisible(true);
      })().catch((failure: unknown) => { if (!disposed) setError(failure instanceof Error ? failure.message : 'Open the selected version again.'); })
        .finally(() => { if (!disposed) setBusy(false); });
    });
    return () => { disposed = true; controller.abort(); };
  }, [attempt]);
  if (!busy && !error) return null;
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 p-6"><div className="max-w-md space-y-3 rounded-lg border bg-background p-6">
    {busy && <output>{t('registry.launch.loading')}</output>}{error && <><p role="alert" className="text-sm text-destructive">{error}</p><div className="flex items-center gap-3"><Button onClick={() => setAttempt(n => n + 1)}>{t('registry.launch.retry')}</Button>
      <a className="text-sm underline" href="/">{t('registry.launch.viewer')}</a></div></>}
  </div></div>;
}
