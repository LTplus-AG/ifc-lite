/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Secondary panels for `McpPlayground`: staged artifact downloads list and
 * collapsible 3D viewer drawer.
 */

import type { CSSProperties, MutableRefObject, ReactNode } from 'react';
import { Box, ChevronDown, ChevronRight, Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { LoadedPlaygroundModel } from './playground-dispatcher';
import { PlaygroundViewer } from './PlaygroundViewer';
import type { ViewerController } from './playground-viewer-types';
import { playgroundFiles, usePlaygroundFiles, formatBytes as formatFileBytes } from './playground-files';

export interface PlaygroundThemeStyles {
  night: string;
  paper: string;
  paperDim: string;
  accent: string;
  mono: CSSProperties;
}

export function PlaygroundDownloadsPanel({ theme }: { theme: PlaygroundThemeStyles }): ReactNode {
  const { t } = useTranslation();
  const files = usePlaygroundFiles();
  if (files.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <span style={{ ...theme.mono, color: theme.paperDim }} className="text-2xs uppercase tracking-widest">
          {t('mcp.mcpPlayground.downloadsCount', { count: files.length })}
        </span>
        <Button
          type="button"
          variant="ghost"
          onClick={() => playgroundFiles.clear()}
          style={{ ...theme.mono, color: theme.paperDim }}
          className="h-auto p-0 text-2xs uppercase tracking-widest hover:bg-transparent hover:text-scrim-foreground"
        >
          {t('mcp.mcpPlayground.clear')}
        </Button>
      </div>
      <ul className="flex flex-col gap-1.5">
        {files.map((f) => (
          <li
            key={f.id}
            className="flex flex-col gap-1.5 rounded-md border border-scrim-foreground/10 bg-scrim-foreground/5 px-3 py-2"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs" style={{ color: theme.paper }} title={f.filename}>
                {f.filename}
              </span>
              <span style={{ ...theme.mono, color: theme.paperDim }} className="shrink-0 text-2xs">
                {formatFileBytes(f.size)}
              </span>
            </div>
            {f.description && (
              <span className="text-2xs leading-snug" style={{ color: theme.paperDim }}>
                {f.description}
              </span>
            )}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span style={{ ...theme.mono, color: theme.paperDim }} className="text-2xs uppercase tracking-widest">
                {t('mcp.mcpPlayground.fromSource', { source: f.source })}
              </span>
              <div className="flex items-center gap-1">
                <IconButton
                  label={t('mcp.mcpPlayground.removeAriaLabel')}
                  size="icon-xs"
                  onClick={() => playgroundFiles.remove(f.id)}
                  className="rounded p-1 text-scrim-foreground/40 hover:bg-scrim-foreground/5 hover:text-scrim-foreground"
                >
                  <Trash2 size={12} />
                </IconButton>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => playgroundFiles.download(f.id)}
                  className="h-auto inline-flex items-center gap-1 rounded px-2 py-1 text-2xs font-semibold"
                  style={{ background: theme.accent, color: theme.night, ...theme.mono }}
                >
                  <Download size={11} />
                  {t('mcp.mcpPlayground.download')}
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PlaygroundViewerPanel({
  model,
  revision,
  open,
  onToggle,
  controllerRef,
  theme,
}: {
  model: LoadedPlaygroundModel | null;
  revision: number;
  open: boolean;
  onToggle: () => void;
  controllerRef: MutableRefObject<ViewerController | null>;
  theme: PlaygroundThemeStyles;
}): ReactNode {
  const { t } = useTranslation();
  return (
    <div className={cn('border-b border-scrim-foreground/10 transition-all')}>
      <Button
        type="button"
        variant="ghost"
        onClick={onToggle}
        className="flex h-auto w-full items-center justify-between gap-3 rounded-none px-4 py-2.5 font-normal hover:bg-scrim-foreground/5"
      >
        <span className="flex items-center gap-2">
          <Box size={13} style={{ color: theme.accent }} />
          <span className="text-xs" style={{ color: theme.paper }}>
            {t('mcp.mcpPlayground.viewer3d')}
          </span>
          <span style={{ ...theme.mono, color: theme.paperDim }} className="text-2xs uppercase tracking-widest">
            {open ? t('mcp.mcpPlayground.viewerStatusOn') : t('mcp.mcpPlayground.viewerStatusOff')}
          </span>
        </span>
        <span className="flex items-center gap-2">
          {!model && (
            <span style={{ ...theme.mono, color: theme.paperDim }} className="text-2xs">
              {t('mcp.mcpPlayground.loadModelFirst')}
            </span>
          )}
          {open ? <ChevronDown size={14} style={{ color: theme.paperDim }} /> : <ChevronRight size={14} style={{ color: theme.paperDim }} />}
        </span>
      </Button>
      {open && (
        <div className="relative h-90 w-full border-t border-scrim-foreground/10">
          <PlaygroundViewer
            ref={controllerRef}
            model={model}
            revision={revision}
            className="absolute inset-0"
          />
        </div>
      )}
    </div>
  );
}
