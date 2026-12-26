/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persistent top-left HUD badge shown while an unbounded local IFC model is
 * open in read-only streaming mode (#13165).
 *
 * Uses only `HudItem` + `HudSurface` and the lightweight store predicate so it
 * pulls zero streaming/worker/OPFS modules into eager startup chunks.
 */

import { HardDrive, TriangleAlert } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { formatStreamingFileSize, getUnboundedStreamingModel } from '@/store/unboundedStreaming';
import { HudItem, HudSurface } from '../viewport-ui/hud';

export function UnboundedStreamingBanner() {
  const { t } = useTranslation();
  const fileSize = useViewerStore((state) => {
    const model = getUnboundedStreamingModel(state.models);
    return model ? (model.fileSize ?? 0) : null;
  });

  const partsMissing = useViewerStore((state) => getUnboundedStreamingModel(state.models)?.streamingPartsMissing === true);

  if (fileSize === null) return null;

  const formattedSize = formatStreamingFileSize(fileSize);
  const label = formattedSize
    ? t('unboundedStreaming.chip.labelWithSize', { size: formattedSize })
    : t('unboundedStreaming.chip.label');
  const ariaLabel = formattedSize
    ? t('unboundedStreaming.chip.ariaWithSize', { size: formattedSize })
    : t('unboundedStreaming.chip.aria');

  // Order 5: after edit-mode (0), level (1), section (2), measurements (3) and retained-geometry (4).
  return (
    <HudItem region="top-left" order={5}>
      <HudSurface className="flex max-w-xs flex-col gap-1 px-2 py-1 text-xs">
        <output
          title={t('unboundedStreaming.chip.title')}
          aria-label={ariaLabel}
          data-unbounded-streaming-chip="true"
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        >
          <HardDrive aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">{label}</span>
        </output>
        {partsMissing && (
          <output data-unbounded-streaming-missing="true" className="flex items-start gap-1.5 text-foreground">
            <TriangleAlert aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-warning" />
            <span>{t('unboundedStreaming.partsMissing')}</span>
          </output>
        )}
      </HudSurface>
    </HudItem>
  );
}
