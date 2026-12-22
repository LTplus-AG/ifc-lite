/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The hierarchy when the only model is a Gaussian capture (#8566). A capture
 * has no spatial tree, so its one row carries the model controls that the
 * multi-model header rows provide: inspect, hide/show, fit and remove.
 */

import { PositionedDownload } from '../PositionedDownload';
import type { MouseEvent } from 'react';
import { Eye, EyeOff, Maximize2, RotateCw, X, Camera } from 'lucide-react';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { frameModels } from '@/lib/model-placement/scene';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { gaussianNeedsReload, useGaussianCaptureState } from '@/hooks/ingest/gaussianAssets';
import { gaussianStateLabel } from '../gaussian-capture-state';
import type { GaussianReloadResult } from '@/hooks/ingest/gaussianReload';
import { toast } from '@/components/ui/toast';

export interface CaptureModelPanelProps {
  model: FederatedModel;
  title: string;
  onRemove: (modelId: string, event: MouseEvent) => void;
  /** Reload from the retained source: offered only for a terminal or orphaned handle. */
  onReload: (modelId: string) => Promise<GaussianReloadResult>;
  /** `data-*` attributes for the panel root, e.g. the welcome tour anchor. */
  rootProps?: Record<`data-${string}`, string>;
}

const ACTION = 'h-auto shrink-0 rounded-none p-1 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-3.5';

export function CaptureModelPanel({ model, title, onRemove, onReload, rootProps }: CaptureModelPanelProps) {
  const { t, locale } = useTranslation();
  const setSelectedModelId = useViewerStore((s) => s.setSelectedModelId);
  const setModelVisibility = useViewerStore((s) => s.setModelVisibility);
  const count = model.gaussianSplat?.count ?? 0;
  const visibility = t(model.visible ? 'gaussianCapture.row.hide' : 'gaussianCapture.row.show');
  const state = useGaussianCaptureState(model);
  const label = gaussianStateLabel(state);
  return (
    <div {...rootProps} className="h-full flex flex-col border-r-2 border-border bg-card">
      <div className="p-3 border-b-2 border-border bg-muted">
        <h2 className="font-bold uppercase tracking-wider text-xs text-foreground">{title}</h2>
      </div>
      <ul className="p-2">
        <li data-testid="capture-model-row" className={cn('flex items-center gap-2 border border-border px-2 py-1.5', !model.visible && 'opacity-60')}>
          <Camera className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <Button variant="ghost" type="button" className="block h-auto min-w-0 flex-1 rounded-none p-0 text-left font-normal whitespace-normal hover:bg-transparent" onClick={() => setSelectedModelId(model.id)}
            aria-label={t('gaussianCapture.row.inspect')} title={t('gaussianCapture.row.inspect')}>
            <span className="block truncate text-xs font-medium text-foreground">{model.name}</span>
            <span className="block text-2xs text-muted-foreground">{t('gaussianCapture.row.summary', { count, formatted: formatLocaleNumber(locale, count) })}</span>
          </Button>
          <Button variant="ghost" type="button" className={ACTION} aria-label={visibility} title={visibility} aria-pressed={!model.visible}
            onClick={() => setModelVisibility(model.id, !model.visible)}>
            {model.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </Button>
          <Button variant="ghost" type="button" className={ACTION} aria-label={t('gaussianCapture.row.fit')} title={t('gaussianCapture.row.fit')}
            onClick={() => { try { frameModels([model.id]); } catch (error) { console.warn('[CaptureModelPanel] Cannot frame the model; its bounds may not be loaded yet:', error); } }}>
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
          <PositionedDownload modelId={model.id} />
          {gaussianNeedsReload(state) && (
            <Button variant="ghost" type="button" className={ACTION} aria-label={t('gaussianCapture.row.reload')} title={t('gaussianCapture.row.reload')}
              onClick={() => void onReload(model.id).then((result) => {
                if (!result.ok) toast.error(t(result.reason === 'source-unavailable' ? 'gaussianCapture.reload.sourceUnavailable' : 'gaussianCapture.reload.notLoaded'));
              })}>
              <RotateCw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button variant="ghost" type="button" className={ACTION} aria-label={t('gaussianCapture.row.remove')} title={t('gaussianCapture.row.remove')}
            onClick={(event) => onRemove(model.id, event)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </li>
        {state.state !== 'resident' && (
          <li className="px-2 py-1 text-2xs text-muted-foreground"><output data-testid="capture-model-state">{t(label.key, label.values)}</output></li>
        )}
      </ul>
    </div>
  );
}
