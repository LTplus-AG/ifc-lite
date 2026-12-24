/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { captureUnavailableChunk } from '@/lib/lazy-chunk';
import { ensureBuiltInSourceProviders } from '@/services/sources/source-host-context';
import type { SourceHost } from '@/services/sources/source-host';

export function useSourceProviderHydration(host: SourceHost) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ host: SourceHost; attempt: number; state: 'ready' | 'failed' }>();
  const state = settled?.host === host && settled.attempt === attempt ? settled.state : 'loading';

  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => ensureBuiltInSourceProviders(host)).then(
      () => { if (mounted) setSettled({ host, attempt, state: 'ready' }); },
      (error: unknown) => {
        if (!mounted) return;
        setSettled({ host, attempt, state: 'failed' });
        console.warn('[sources] Could not load built-in providers', error);
        if (isChunkLoadError(error)) {
          recoverChunkLoad(error, true); // The panel and the dialog show `failed`.
          captureUnavailableChunk(error);
        }
      },
    );
    return () => { mounted = false; };
  }, [host, attempt]);

  return { state, retry: () => setAttempt(previous => previous + 1) };
}
