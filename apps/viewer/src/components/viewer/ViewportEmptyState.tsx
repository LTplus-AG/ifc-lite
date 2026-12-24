/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, type ChangeEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Upload, AlertTriangle, ChevronDown, ExternalLink } from 'lucide-react';
import type { WebGPUStatus } from '@/hooks/useWebGPU';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { FILE_ACCEPT } from '@/services/supported-model-files';
import { isFeatureEnabled } from '@/lib/features';
import { WebGpuTroubleshootingDetails, webGpuBannerBlurb } from './WebGpuTroubleshooting';
import { ViewportLoadErrorCard } from './ViewportLoadErrorCard';
import { ViewportWelcome } from './welcome/ViewportWelcome';
import { shownRefusal } from '@/lib/refusal';

export interface ViewportEmptyStateProps {
  webgpu: WebGPUStatus;
  isDragging: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelect: (e: ChangeEvent<HTMLInputElement>) => void;
  onOpenClick: () => void;
  onStartBlank: () => void;
  loadWelcomeFile: (file: File) => Promise<void>;
}

/**
 * Empty-viewport layer stack: hidden file input, full-window drag-drop portal,
 * unsupported-WebGPU banner + troubleshooting, shared load-error card, and
 * scrollable welcome screen. Returns a fragment so overlay layers remain direct
 * children of `[data-viewport]`.
 */
export function ViewportEmptyState({
  webgpu,
  isDragging,
  fileInputRef,
  onFileSelect,
  onOpenClick,
  onStartBlank,
  loadWelcomeFile,
}: ViewportEmptyStateProps) {
  const { t } = useTranslation();
  const [showTroubleshooting, setShowTroubleshooting] = useState(false);

  return (
    <>
      {isFeatureEnabled('files.local') && (
        <HiddenFileInput
          ref={fileInputRef}
          accept={FILE_ACCEPT}
          multiple
          onChange={onFileSelect}
        />
      )}

      {/* Drop overlay — full window, since the whole window is the drop target (#5845) */}
      {isDragging && createPortal(
        <div className="pointer-events-none fixed inset-0 z-(--z-modal) bg-primary/10 backdrop-blur-[2px] flex items-center justify-center p-8">
          <div className="border-4 border-dashed border-primary bg-popover/90 p-12 max-w-2xl w-full text-center shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] dark:shadow-[8px_8px_0px_0px_rgba(255,255,255,1)] transition-all">
            <Upload className="h-20 w-20 mx-auto text-primary mb-6" />
            <p className="text-3xl font-black uppercase tracking-tight text-primary">{t('viewportLighting.container.emptyState.dropOverlay.title')}</p>
          </div>
        </div>,
        document.body,
      )}

      {/* WebGPU Not Supported Banner — compact on mobile; tokens (#5504). */}
      {!webgpu.checking && !webgpu.supported && (
        <div className="absolute top-0 left-0 right-0 z-(--z-float) max-h-[40vh] overflow-auto">
          <div
            className="absolute inset-0 opacity-10"
            style={{ backgroundImage: 'repeating-linear-gradient(-45deg, transparent, transparent 10px, var(--color-destructive) 10px, var(--color-destructive) 20px)' }}
          />
          <div className="relative border-b-4 border-destructive bg-background px-4 py-5">
            <div className="max-w-3xl mx-auto flex items-start gap-4">
              <div className="flex-shrink-0 border-2 border-destructive p-2 bg-destructive/10">
                <AlertTriangle className="h-6 w-6 text-destructive" />
              </div>

              <div className="flex-1 min-w-0">
                <h2 className="font-black text-lg uppercase tracking-wider text-destructive mb-1">
                  {t('viewportLighting.container.emptyState.webgpuBanner.heading')}
                </h2>
                <p className="font-mono text-sm text-foreground/80 leading-relaxed">
                  {webGpuBannerBlurb(webgpu.category, t)}
                  {webgpu.reason && (
                    <span className="block mt-1 text-muted-foreground">
                      {shownRefusal(webgpu.reason, t)}
                    </span>
                  )}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href="https://caniuse.com/webgpu"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-mono uppercase tracking-wide border border-border text-primary hover:border-primary hover:bg-primary/10 transition-colors"
                  >
                    {t('viewportLighting.container.emptyState.webgpuBanner.checkBrowserSupport')}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <span className="inline-flex items-center px-3 py-1 text-xs font-mono text-muted-foreground border border-border">
                    {t('viewportLighting.container.emptyState.webgpuBanner.supportedBrowsers')}
                  </span>
                </div>

                <PlainButton
                  onClick={() => setShowTroubleshooting(!showTroubleshooting)}
                  className="mt-4 flex items-center gap-2 text-xs font-mono uppercase tracking-wide text-foreground hover:text-foreground transition-colors"
                >
                  <ChevronDown className={`h-4 w-4 transition-transform ${showTroubleshooting ? 'rotate-180' : ''}`} />
                  {showTroubleshooting
                    ? t('viewportLighting.container.emptyState.webgpuBanner.hideTroubleshooting')
                    : t('viewportLighting.container.emptyState.webgpuBanner.showTroubleshooting')}
                </PlainButton>

                {showTroubleshooting && (
                  <WebGpuTroubleshootingDetails category={webgpu.category} />
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <ViewportLoadErrorCard />

      <div className={`absolute inset-0 z-(--z-scene) overflow-auto px-4 pb-4 pt-16 md:p-8 ${!webgpu.checking && !webgpu.supported ? 'pt-[min(40vh,14rem)] md:pt-[min(40vh,14rem)]' : ''}`}>
        <div className="min-h-full w-full flex flex-col items-center justify-center">
          <ViewportWelcome
            webgpu={webgpu}
            onOpenClick={onOpenClick}
            onStartBlank={onStartBlank}
            loadFile={loadWelcomeFile}
          />
        </div>
      </div>
    </>
  );
}
