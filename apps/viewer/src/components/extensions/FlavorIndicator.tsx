/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `FlavorIndicator` — status-bar chip showing the active flavor.
 *
 * Reads from the extension host's `FlavorService`. Re-renders on
 * flavor changes (activate, import, switch). Clicking opens the
 * flavor switcher — for Phase 3 that surfaces the export/import
 * dialog; the merge UI lands in T13.
 *
 * Spec: docs/architecture/ai-customization/05-flavors-and-sharing.md §4.
 */

import { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import { DEFAULT_FLAVOR_ID, type Flavor } from '@ifc-lite/extensions';
import { Separator } from '@/components/ui/separator';
import { useChanged } from '@/hooks/useChanged';
import { useOptionalExtensionHost, useViewerRuntimePresent } from '@/sdk/extension-host-context';
import { useTranslation } from '@/i18n';
import { localizedFlavorDescription, localizedFlavorName } from './localized-flavor-metadata';

interface FlavorIndicatorProps {
  onClick?: () => void;
}

export function FlavorIndicator({ onClick }: FlavorIndicatorProps) {
  const { t } = useTranslation();
  const host = useOptionalExtensionHost();
  const runtimePresent = useViewerRuntimePresent();
  const [loaded, setLoaded] = useState<{ host: NonNullable<typeof host>; flavor: Flavor | undefined } | null>(null);
  if (useChanged([host])) setLoaded(null);

  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    let refreshSeq = 0;
    const refresh = async () => {
      const seq = ++refreshSeq;
      try {
        const next = await host.flavors.getActive();
        if (!cancelled && seq === refreshSeq) setLoaded({ host, flavor: next });
      } catch (err) {
        if (!cancelled && seq === refreshSeq) {
          console.warn('[FlavorIndicator] getActive failed:', err);
          setLoaded(null);
        }
      }
    };
    void refresh();
    const off = host.flavors.onChange(() => {
      void refresh();
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [host]);

  // Only surface in the status bar when a non-default custom flavor is active
  // so everyday sessions carry zero "Default" noise.
  const displayedFlavor = host && loaded?.host === host ? loaded.flavor : undefined;
  if ((!host && !runtimePresent) || !displayedFlavor || displayedFlavor.id === DEFAULT_FLAVOR_ID) return null;

  const name = localizedFlavorName(displayedFlavor, t);
  const description = localizedFlavorDescription(displayedFlavor, t);
  const label = name;
  return (
    <>
      <Separator orientation="vertical" className="h-3.5" />
      <button
        type="button"
        onClick={onClick}
        aria-label={t('extensionsFlavors.flavorIndicator.activeAriaLabel', { name })}
        title={
          description
            ? t('extensionsFlavors.flavorIndicator.activeTitleWithDescription', { name, description })
            : t('extensionsFlavors.flavorIndicator.activeTitle', { name })
        }
        className="relative flex items-center gap-1.5 rounded px-1 -mx-1 text-foreground transition-colors hover:text-foreground after:absolute after:inset-x-0 after:-top-1 after:-bottom-1 after:content-[''] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Palette className="h-3.5 w-3.5 text-primary" />
        <span className="max-w-36 truncate">{label}</span>
      </button>
    </>
  );
}
