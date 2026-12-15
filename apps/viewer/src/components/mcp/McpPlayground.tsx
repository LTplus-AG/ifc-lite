/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * /mcp/playground — interactive surface for the @ifc-lite/mcp tool catalogue.
 *
 * The model parses entirely in-browser via @ifc-lite/parser; the agent runs
 * on Anthropic via BYOK; tool calls dispatch through `playground-dispatcher`
 * against the local `BimContext`. No IFC ever leaves the browser.
 */

import { type CSSProperties, type ReactNode, useCallback, useRef, useState } from 'react';
import { ArrowLeft, Upload, AlertTriangle, Trash2 } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { STAGE_THEME_COLOR, useDocumentMeta, useFonts } from './use-mcp-page';
import {
  parsePlaygroundModel,
  supportedToolNames,
  type DispatchContext,
  type LoadedPlaygroundModel,
} from './playground-dispatcher';
import { PlaygroundChat } from './PlaygroundChat';
import { ModelSummary } from './playground-model-summary';
import type { ViewerController } from './playground-viewer-types';
import { formatBytes as formatFileBytes } from './playground-files';
import { PlaygroundDownloadsPanel, PlaygroundViewerPanel, type PlaygroundThemeStyles } from './PlaygroundPanels';

const NIGHT = 'var(--stage-night)';
const PANEL = 'var(--stage-panel)';
const PAPER = 'var(--stage-paper)';
const PAPER_DIM = 'var(--stage-paper-muted)';
const ACCENT = 'var(--stage-accent)';

const stage: CSSProperties = {
  background: NIGHT,
  color: PAPER,
  fontFamily: '"Bricolage Grotesque", system-ui, sans-serif',
};
const display: CSSProperties = {
  fontFamily: '"Instrument Serif", serif',
  fontStyle: 'normal',
};
const mono: CSSProperties = {
  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
};
const PLAYGROUND_THEME: PlaygroundThemeStyles = {
  night: NIGHT,
  paper: PAPER,
  paperDim: PAPER_DIM,
  accent: ACCENT,
  mono,
};

interface SampleEntry {
  id: string;
  label: string;
  blurb: string;
  url: string;
  approxBytes: number;
}
// hello-wall.ifc/infra-bridge.ifc urls below are also asset-usage.mjs's only covered reference to those Rust test fixtures — don't drop without re-checking TEXT_EXTENSIONS there.
const SAMPLES: SampleEntry[] = [
  { id: 'hello-wall',          label: 'Hello Wall',          blurb: 'IFC4 minimal · 1 wall, 1 storey',          url: '/samples/hello-wall.ifc',          approxBytes:  78_000 },
  { id: 'building-architecture', label: 'Building / Architecture', blurb: 'buildingSMART sample · 444 entities, IFC4', url: '/samples/building-architecture.ifc', approxBytes: 220_000 },
  { id: 'infra-bridge',        label: 'Infra Bridge',        blurb: 'Infrastructure · IFC4 bridge sample',      url: '/samples/infra-bridge.ifc',        approxBytes: 1_800_000 },
];

export function McpPlayground(): ReactNode {
  const { t } = useTranslation();
  useFonts(
    'https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Bricolage+Grotesque:opsz,wght@12..96,300;12..96,400;12..96,500;12..96,600;12..96,700&family=JetBrains+Mono:wght@400;500;600&display=swap',
  );
  useDocumentMeta(t('mcp.mcpPlayground.documentTitle'), STAGE_THEME_COLOR);

  const [model, setModel] = useState<LoadedPlaygroundModel | null>(null);
  const [modelRevision, setModelRevision] = useState(0);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const viewerRef = useRef<ViewerController | null>(null);

  // Stable context getter — keeps the chat panel from re-running its
  // dispatch closure every render while still letting the viewer ref
  // attach late (the viewer component isn't mounted until the user
  // expands the panel).
  const getDispatchContext = useCallback<() => DispatchContext>(
    () => ({
      viewer: viewerRef.current ?? null,
      openViewerPanel: () => setViewerOpen(true),
      onModelChanged: () => setModelRevision((revision) => revision + 1),
      translate: t,
    }),
    [t],
  );

  const loadFromUrl = useCallback(async (entry: SampleEntry) => {
    setLoadingId(entry.id);
    setError(null);
    try {
      const res = await fetch(entry.url);
      if (!res.ok) throw new Error(`Failed to fetch ${entry.label}: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const m = await parsePlaygroundModel(buf, `${entry.id}.ifc`);
      setModel(m);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingId(null);
    }
  }, []);

  const loadFromFile = useCallback(async (file: File) => {
    setLoadingId('upload');
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const m = await parsePlaygroundModel(buf, file.name);
      setModel(m);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingId(null);
    }
  }, []);

  return (
    <main style={stage} className="mcp-stage flex h-screen min-h-screen flex-col antialiased">
      <TopBar onClose={() => setModel(null)} hasModel={!!model} />

      <div className="grid flex-1 min-h-0 grid-cols-1 md:grid-cols-[340px_1fr]">
        {/* Sidebar */}
        <aside
          className="flex flex-col gap-4 overflow-y-auto border-b border-stage-fg/10 px-5 py-5 md:border-b-0 md:border-r"
          style={{ background: PANEL }}
        >
          <div>
            <h2
              className="text-2xl leading-none tracking-tight"
              style={{ ...display, fontStyle: 'italic' }}
            >
              {t('mcp.mcpPlayground.title')}
            </h2>
            <p className="mt-1.5 text-xs leading-snug" style={{ color: PAPER_DIM }}>
              {t('mcp.mcpPlayground.subtitle', { count: supportedToolNames().length })}
            </p>
          </div>

          <SampleList samples={SAMPLES} loadingId={loadingId} activeId={model && SAMPLES.some((s) => s.id === model.id) ? model.id : null} onPick={loadFromUrl} />

          <DropZone disabled={loadingId !== null} onFile={loadFromFile} />

          {error && (
            <div className="rounded-md border border-stage-danger/40 bg-stage-danger/10 px-3 py-2 text-xs text-stage-danger-200">
              <AlertTriangle size={12} className="mr-1 inline" />
              {error}
            </div>
          )}

          {model && <ModelSummary model={model} revision={modelRevision} />}

          <PlaygroundDownloadsPanel theme={PLAYGROUND_THEME} />

          <FooterLinks />
        </aside>

        {/* Right column: collapsible 3D viewer above the chat. The viewer
            component is unmounted while collapsed so we don’t hold a WebGL
            context for nothing. The dispatcher's `openViewerPanel()` flips
            `viewerOpen` so the agent can request the panel programmatically. */}
        <section className="flex min-h-0 flex-col">
          <PlaygroundViewerPanel
            theme={PLAYGROUND_THEME}
            model={model}
            revision={modelRevision}
            open={viewerOpen}
            onToggle={() => setViewerOpen((o) => !o)}
            controllerRef={viewerRef}
          />
          <div className="flex min-h-0 flex-1 flex-col">
            <PlaygroundChat model={model} dispatchContext={getDispatchContext} />
          </div>
        </section>
      </div>
    </main>
  );
}

function TopBar({ onClose, hasModel }: { onClose: () => void; hasModel: boolean }): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between border-b border-stage-fg/10 px-5 py-3">
      <a href="/mcp" className="flex items-center gap-2 text-sm text-stage-fg/70 hover:text-stage-fg">
        <ArrowLeft size={14} />
        <span>{t('mcp.mcpPlayground.backToMcp')}</span>
      </a>
      <div className="flex items-center gap-3">
        <a
          href="/"
          className="hidden items-center gap-1 text-2xs uppercase tracking-stage-caps text-stage-fg/40 hover:text-stage-fg sm:inline-flex"
          style={mono}
        >
          {t('mcp.mcpPlayground.topBarViewerLink')}
        </a>
        <span style={{ ...mono, color: PAPER_DIM }} className="text-2xs uppercase tracking-stage-caps">
          {t('mcp.mcpPlayground.playgroundPath')}
        </span>
        {hasModel && (
          <button
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded border border-stage-fg/15 px-2 py-1 text-2xs hover:bg-stage-fg/5"
            style={{ ...mono, color: PAPER_DIM }}
          >
            <Trash2 size={11} /> {t('mcp.mcpPlayground.unload')}
          </button>
        )}
      </div>
    </div>
  );
}

function SampleList({
  samples,
  loadingId,
  activeId,
  onPick,
}: {
  samples: SampleEntry[];
  loadingId: string | null;
  activeId: string | null;
  onPick: (s: SampleEntry) => void;
}): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <span style={{ ...mono, color: PAPER_DIM }} className="text-2xs uppercase tracking-stage-caps">
        {t('mcp.mcpPlayground.sampleModels')}
      </span>
      <ul className="flex flex-col gap-1.5">
        {samples.map((s) => {
          const isActive = activeId === s.id;
          const isLoading = loadingId === s.id;
          return (
            <li key={s.id}>
              <button
                onClick={() => onPick(s)}
                disabled={loadingId !== null}
                className={cn(
                  'group flex w-full items-start justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition-colors',
                  isActive
                    ? 'border-stage-accent/60 bg-stage-accent/10'
                    : 'border-stage-fg/10 hover:bg-stage-fg/5',
                  loadingId !== null && !isLoading && 'opacity-50',
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium" style={{ color: PAPER }}>
                      {s.label}
                    </span>
                    {isLoading && <Spinner size="xs" style={{ color: ACCENT }} />}
                  </div>
                  <p className="mt-0.5 text-2xs" style={{ color: PAPER_DIM }}>
                    {s.blurb}
                  </p>
                </div>
                <span style={{ ...mono, color: PAPER_DIM }} className="shrink-0 text-2xs">
                  {formatFileBytes(s.approxBytes)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DropZone({
  onFile,
  disabled,
}: {
  onFile: (file: File) => void;
  disabled: boolean;
}): ReactNode {
  const { t } = useTranslation();
  const [hover, setHover] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    // HTML5 file dropzone wraps the accessible file <label>/<input>; drag/drop events require a container handler.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      aria-label={t('mcp.mcpPlayground.dropHint')}
      onDragOver={(e) => { e.preventDefault(); if (disabled) { if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; return; } setHover(true); }}
      onDragLeave={() => setHover(false)}
      onDrop={(e) => {
        e.preventDefault();
        setHover(false);
        if (disabled) return;
        const f = e.dataTransfer.files[0];
        if (f && /\.ifc(zip)?$/i.test(f.name)) onFile(f);
      }}
    >
      <label
        className={cn(
          'flex cursor-pointer flex-col items-center gap-1 rounded-md border-2 border-dashed px-3 py-4 text-center transition-colors',
          hover ? 'border-stage-accent/60 bg-stage-accent/10' : 'border-stage-fg/15 hover:border-stage-fg/25',
          disabled && 'pointer-events-none opacity-40',
        )}
        style={{ color: PAPER_DIM }}
      >
        <Upload size={14} />
        <span className="text-xs">{t('mcp.mcpPlayground.dropHint')}</span>
        <input
          ref={inputRef}
          type="file"
          accept=".ifc,.ifczip"
          className="hidden"
          disabled={disabled}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
          }}
        />
      </label>
    </section>
  );
}

function FooterLinks(): ReactNode {
  const { t } = useTranslation();
  return (
    <div className="mt-auto flex items-center justify-between gap-2 border-t border-stage-fg/10 pt-3 text-2xs" style={{ ...mono, color: PAPER_DIM }}>
      <a href="/mcp" className="hover:text-stage-fg">{t('mcp.mcpPlayground.footerTools')}</a>
      <a href="https://github.com/LTplus-AG/ifc-lite" className="hover:text-stage-fg">{t('mcp.mcpPlayground.footerGithub')}</a>
      <a href="https://www.npmjs.com/package/@ifc-lite/mcp" className="hover:text-stage-fg">{t('mcp.mcpPlayground.footerNpm')}</a>
      <a href="/" className="hover:text-stage-fg">{t('mcp.mcpPlayground.footerViewer')}</a>
    </div>
  );
}
