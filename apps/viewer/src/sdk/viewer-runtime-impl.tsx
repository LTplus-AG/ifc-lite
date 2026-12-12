/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy runtime implementation mounted as a sibling inside
 * `DeferredRuntimeProviders` once a feature that needs `BimContext` or
 * `ExtensionHostService` activates (or an external BroadcastChannel client
 * connects, or the browser has previously installed extensions).
 */

import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { DEFAULT_FLAVOR_ID } from '@ifc-lite/extensions';
import type { BimContext } from '@ifc-lite/sdk';
import { isFeatureEnabled } from '@/lib/features';
import { isSafeMode } from '@/lib/safe-mode';
import { toast } from '@/components/ui/toast';
import { ExtensionHostService } from '@/services/extensions/host.js';
import { attachCoordinationExtensions } from '@/services/coordination-hosts';
import {
  HAS_CUSTOM_FLAVOR_KEY,
  HAS_INSTALLED_EXTENSIONS_KEY,
} from './extension-host-context.js';
import { useBimHost } from './useBimHost.js';
import type { SetViewerBroadcastHandler } from './viewer-broadcast.js';

export interface ViewerRuntimeHandles {
  readonly bim: BimContext;
  readonly extensions: ExtensionHostService;
  /** Incrementing tick so consumers re-render on extension host updates. */
  readonly revision: number;
}

export interface ViewerRuntimeBootProps {
  onUpdate: (handles: ViewerRuntimeHandles | null) => void;
  setBroadcastHandler?: SetViewerBroadcastHandler;
}

function recordStorageHint(key: string, active: boolean): void {
  try {
    localStorage.setItem(key, active ? '1' : '0');
  } catch (error) {
    console.warn(`[ViewerRuntimeBoot] Could not persist ${key} hint:`, error);
  }
}

export function useExtensionHostLifecycle(
  bim: BimContext,
  trackStorageHints: boolean,
): { service: ExtensionHostService; revision: number } {
  const service = useMemo(() => new ExtensionHostService({ sdk: bim }), [bim]);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const detachCoordination = attachCoordinationExtensions(service);
    const syncFlag = () => {
      if (!trackStorageHints) return;
      void service.listInstalled()
        .then((installed) => recordStorageHint(HAS_INSTALLED_EXTENSIONS_KEY, installed.length > 0))
        .catch((error: unknown) => console.warn('[ViewerRuntimeBoot] Could not inspect installed extensions:', error));
    };
    const syncFlavorFlag = () => {
      if (!trackStorageHints) return;
      void service.flavors.activeId()
        .then((id) => recordStorageHint(HAS_CUSTOM_FLAVOR_KEY, Boolean(id && id !== DEFAULT_FLAVOR_ID)))
        .catch((error: unknown) => console.warn('[ViewerRuntimeBoot] Could not inspect active flavor:', error));
    };
    const unsubscribeHost = service.onChange(() => {
      syncFlag();
      setRevision((n) => n + 1);
    });
    const unsubscribeFlavors = trackStorageHints ? service.flavors.onChange(syncFlavorFlag) : () => {};
    syncFlag();
    syncFlavorFlag();

    if (isSafeMode()) {
      console.info('[ExtensionHostProvider] safe mode — skipping init().');
    } else if (isFeatureEnabled('automate.extensions')) {
      service.init()
        .then((statuses) => {
          syncFlag();
          const failed = statuses.filter((s) => !s.ok && s.record.enabled);
          if (failed.length > 0) {
            const label = failed.length === 1
              ? `Extension "${failed[0].id}" failed to load.`
              : `${failed.length} extensions failed to load.`;
            toast.error(`${label} Open the Extensions panel → Repair queue to retry.`);
          }
        })
        .catch((err) => {
          console.error('[ExtensionHostProvider] init failed:', err);
          const message = err instanceof Error ? err.message : String(err);
          toast.error(
            `Extension system failed to start: ${message}. Installed extensions ` +
            `may be unavailable — open the Extensions panel to recover.`,
          );
        });
    }

    return () => {
      unsubscribeHost();
      unsubscribeFlavors();
      detachCoordination();
      service.dispose().catch((err) => {
        console.error('[ExtensionHostProvider] dispose failed:', err);
      });
    };
  }, [service, trackStorageHints]);

  return { service, revision };
}

export function ViewerRuntimeBoot({
  onUpdate,
  setBroadcastHandler,
}: ViewerRuntimeBootProps): null {
  const bim = useBimHost(undefined, setBroadcastHandler);
  const { service, revision } = useExtensionHostLifecycle(bim, true);

  useLayoutEffect(() => {
    onUpdate({ bim, extensions: service, revision });
  }, [bim, service, revision, onUpdate]);

  useLayoutEffect(() => () => onUpdate(null), [onUpdate]);

  return null;
}
