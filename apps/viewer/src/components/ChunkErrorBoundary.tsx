/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { reportCorrelation } from '@/lib/error-reports/correlation';
import { offerErrorReport } from '@/lib/error-reports/context';
/**
 * Error boundary for `React.lazy` chunk roots.
 *
 * `Suspense` covers the pending state, not the failed one: when a lazy import
 * rejects, React re-throws it from the render phase, and with no boundary above
 * it React unmounts the entire tree. The user gets a blank page (issue #1941).
 *
 * The usual cause is deployment skew, a tab held open across a deploy that
 * rotated the chunk's content hash. `lib/chunk-version-skew.ts` reloads once per
 * tab for exactly that, but only with nothing open. In every other case this is
 * the difference between one dead panel and a dead application. It offers the
 * reload only when that can help: a newer version is live, or the connection is
 * back (#14702).
 *
 * Deliberately narrow: wrap the `lazy()` root, not the app. A boundary that
 * spans working UI would take that UI down with the chunk that failed.
 */

import { Component, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { posthog } from '@/lib/analytics';
import { reloadKeepingOpenModels } from '@/lib/reload-resume';
import { recoverMissingFile } from '@/lib/missing-file';
import { getDeploymentNotice, isStaleDeploymentError, subscribeStaleDeployment } from '@/lib/stale-deployment';
import { captureUnavailableChunk, ChunkBoundaryContext } from '@/lib/lazy-chunk';
import { isChunkLoadError } from '@/lib/chunk-load-error';

/**
 * Which surface the fallback paints on.
 *
 * `panel` (default) sits inside the viewer chrome and uses its theme tokens.
 * `night` is for the `/mcp` routes, which render OUTSIDE `ViewerLayout` on their
 * own near-black stage (`--stage-night` in `mcp/stage.css`) while the document root
 * may still be on the light theme. There, `text-muted-foreground`
 * resolves to a dark grey and the message is effectively invisible, so those
 * routes borrow the MCP palette instead.
 */
type ChunkErrorTone = 'panel' | 'night';

const CHUNK_LABEL_KEYS = {
  'BCF panel': 'bcf.panel.title',
  'Validation panel': 'validationPanel.title',
  'Lens panel': 'lensPanel.title',
  'Gantt panel': 'workspacePanels.bottom.gantt',
  'Lists panel': 'lists.panel.title',
  'Extensions panel': 'extensionsFlavors.extensionsPanel.heading',
  'Profiles': 'extensionsFlavors.flavorDialog.title',
  'Command palette': 'commandPalette.ariaLabel',
  'File tab': 'ribbon.tab.file',
  'View tab': 'ribbon.tab.view',
  'Elements tab': 'ribbon.tab.elements',
  'Analyze tab': 'ribbon.tab.analyze',
  'Author tab': 'ribbon.tab.author',
  'Bulk Property Editor': 'bulkPropertyEditor.title',
  'Data Connector': 'dataConnector.dialogTitle',
  'Compare models': 'comparePanel.panel.title',
  'Clash panel': 'clashPanel.title',
  'Linked records panel': 'semantic.title',
  'Appearance panel': 'viewerShell.chunkLabel.appearancePanel',
  'Parameter panel': 'viewerShell.chunkLabel.parameterPanel',
  'Charts panel': 'viewerShell.chunkLabel.chartsPanel',
  'Solar analysis': 'solarAnalysis.title',
  'Environment panel': 'viewportLighting.sunSkyPanel.header.title',
  'Site panel': 'ribbon.view.siteGroup',
  'Assistant panel': 'assistant.title',
  'Point cloud panel': 'pointCloudPanel.title',
  'Load report panel': 'loadReportPanel.title',
  'Review panel': 'reviewWorkspace.title',
  'IDS Studio panel': 'idsStudio.title',
  'Script panel': 'scriptPanel.header.defaultTitle',
  'Flow panel': 'viewerShell.chunkLabel.flowPanel',
  'Drawing panel': 'viewerShell.chunkLabel.drawingPanel',
  'Document panel': 'viewerShell.chunkLabel.documentPanel',
  'Render panel': 'ribbon.view.render',
  'Presentation panel': 'viewerShell.chunkLabel.presentationPanel',
  'InfluxDB 2': 'influx.title',
  'LCA panel': 'lcaPanel.title',
  'Layers panel': 'viewerShell.chunkLabel.layersPanel',
  'MCP page': 'viewerShell.chunkLabel.mcpPage',
  'MCP playground': 'viewerShell.chunkLabel.mcpPlayground',
  'RTE GPU witness': 'viewerShell.chunkLabel.rteGpuWitness',
  'Registry model': 'viewerShell.chunkLabel.registryModel',
  'Saved runs': 'compareAnalysis.reconcile.savedTitle',
  'Material layers': 'modelInspector.layers.title',
  'Storey manager': 'storeyManager.title',
  'Structural Analysis card': 'properties.structural.heading',
  'Task editor': 'properties.taskEdit.heading',
  'Raw STEP inspector': 'properties.panel.tab.rawStepTitle',
  'Structural derivation': 'commandPalette.tool.deriveStructural.label',
  'Viewer help': 'keyboardShortcuts.header.title',
  "What's New tab": 'keyboardShortcuts.tabs.whatsNew',
  'Room panel': 'workspacePanels.panel.collab',
  'Changes panel': 'changesPanel.title',
  'Change sets panel': 'changeSets.panel.title',
  'Placement panel': 'placementPanel.title',
  'Model panel': 'modelInspector.panel.title',
  'Plan view': 'modelWorkspace.plan.title',
  '3D view': 'classVisibility.viewHeading',
  'Hierarchy panel': 'hierarchy.panel.title',
  'Properties panel': 'properties.panel.title',
  'Zones panel': 'zonesPanel.header.title',
  'Cost panel': 'costPanel.title',
  'Measurements panel': 'measure.panel.title',
  'Settings': 'common.settings',
  'Libraries': 'searchModal.library.title',
} as const satisfies Record<string, TranslationKey>;

type ChunkLabel = keyof typeof CHUNK_LABEL_KEYS;

interface ChunkErrorBoundaryProps {
  /** What failed, in the user's words: "Layers panel", "MCP playground". */
  label: ChunkLabel;
  tone?: ChunkErrorTone;
  /**
   * `inline` fits the fallback on one row for fixed-height hosts such as the
   * 48px ribbon band, whose `overflow-y-hidden` would otherwise clip the
   * stacked message and its reload button.
   */
  layout?: 'block' | 'inline';
  children: ReactNode;
  /** Keep an overlay failure inside its dismissible overlay instead of panel flow. */
  renderFallback?: (fallback: ReactNode) => ReactNode;
}

interface ChunkErrorBoundaryState {
  error: Error | null;
}

export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  state: ChunkErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ChunkErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // This boundary wraps whole page subtrees, so it catches ANY render error
    // under them, not only a rejected lazy import. Classify before reporting:
    // filing a component crash under the chunk-skew context would mis-group a
    // real bug with an auto-recovered one, and the render path below would tell
    // the user their tab was out of date when it was not.
    const chunk = isStaleDeploymentError(error);
    console.error(`[chunk-boundary] "${this.props.label}" failed`, error, info);
    // The fallback says what failed; this finds out whether to offer a reload, also when a cached failure is shown again.
    if (chunk) void recoverMissingFile({ failure: error, shownByCaller: true });
    // Reported explicitly so it lands as HANDLED rather than as an uncaught
    // error-level exception. When a skew reload is in flight the before_send
    // gate in lib/chunk-version-skew.ts drops this as collateral; when no reload
    // is coming, it is a real dead end and worth hearing about.
    if (isChunkLoadError(error)) {
      captureUnavailableChunk(error, this.props.label);
      return;
    }
    const captured = posthog.captureException(error, {
      context: chunk ? 'lazy_chunk_boundary' : 'lazy_subtree_boundary',
      // `lazy_chunk`, not `chunk_label`: the analytics scrub deletes any key
      // with a `label` word (free text is where model names leak), so the
      // latter would have been dropped on the way out and this event would
      // have carried no indication of WHICH chunk died. The value is a fixed
      // string from the call sites in this repo, not user data.
      lazy_chunk: this.props.label,
    });
    if (!chunk) offerErrorReport({ errorCode: 'component_render_error', correlation: reportCorrelation(captured) });
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return <ChunkBoundaryContext.Provider value>{this.props.children}</ChunkBoundaryContext.Provider>;
    }
    const fallback = (
      <ChunkErrorFallback
        label={this.props.label}
        tone={this.props.tone}
        layout={this.props.layout}
        chunk={isStaleDeploymentError(error)}
      />
    );
    return this.props.renderFallback ? this.props.renderFallback(fallback) : fallback;
  }
}

/**
 * The fallback UI as its own function component: `ChunkErrorBoundary`
 * itself must stay a class (React only recognizes class components as
 * error boundaries), but hooks — `useTranslation` here — only work in
 * function components.
 */
function ChunkErrorFallback({
  label,
  tone,
  layout,
  chunk,
}: {
  label: ChunkLabel;
  tone: ChunkErrorTone | undefined;
  layout: 'block' | 'inline' | undefined;
  chunk: boolean;
}): ReactNode {
  const { t } = useTranslation();
  const notice = useSyncExternalStore(subscribeStaleDeployment, getDeploymentNotice, getDeploymentNotice);
  const reloadHelps = !chunk || notice === 'stale' || notice === 'reconnected';
  const night = tone === 'night';
  const translatedLabel = t(CHUNK_LABEL_KEYS[label]);
  const message = chunk ? t('viewerShell.chunkError.loadFailed', { label: translatedLabel }) : t('viewerShell.chunkError.crashed', { label: translatedLabel });
  const detail = !chunk ? t('viewerShell.chunkError.crashedDetail')
    : t(notice === 'stale' ? 'viewerShell.chunkError.loadFailedDetail'
      : notice === 'offline' ? 'viewerShell.staleDeployment.offline'
        : notice === 'reconnected' ? 'viewerShell.staleDeployment.reconnected' : 'viewerShell.missingFile.message');
  const reload = () => (chunk ? reloadKeepingOpenModels('user') : window.location.reload());
  if (layout === 'inline') {
    return (
      <div role="alert" className="flex h-full items-center gap-2 px-3 whitespace-nowrap">
        <span className="text-xs text-muted-foreground" title={detail}>{message}</span>
        {reloadHelps && <Button
          type="button"
          onClick={reload}
          variant="outline"
          size="sm"
        >
          <RefreshCw aria-hidden />
          {t('viewerShell.chunkError.reload')}
        </Button>}
      </div>
    );
  }
  return (
    <div
      // The fallback swaps in asynchronously, so without this a screen reader
      // user gets no notification that the view they asked for is not coming.
      role="alert"
      data-chunk-error=""
      // The Stage root scopes the `--stage-*` values the night tone reads.
      className={`flex h-full min-h-40 w-full flex-col items-center justify-center gap-2 px-4 text-center${night ? ' mcp-stage bg-stage-night' : ''}`}
    >
      <span
        // Weight and a rule in both tones; the night tone draws them in its own ink.
        className={`border-b-2 pb-1 font-mono text-xs font-medium ${night ? 'border-stage-paper text-stage-paper' : 'border-foreground text-foreground'}`}
      >
        {message}
      </span>
      <span
        className={night ? 'max-w-70 text-2xs' : 'max-w-70 text-2xs text-muted-foreground'}
        style={night ? { color: 'var(--stage-paper-dim)' } : undefined}
      >
        {detail}
      </span>
      {reloadHelps && <PlainButton
        // A stale chunk keeps the open models across the reload; a crash does
        // not, so reopening cannot replay whatever crashed.
        onClick={reload}
        className={
          night
            ? 'mt-1 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-2xs text-stage-paper transition-opacity hover:opacity-80'
            : 'mt-1 inline-flex items-center gap-1.5 border border-input px-2.5 py-1 font-mono text-2xs transition-colors hover:bg-accent'
        }
        style={night ? { borderColor: 'var(--stage-paper-dim)' } : undefined}
      >
        <RefreshCw className="h-3 w-3" aria-hidden />
        {t('viewerShell.chunkError.reload')}
      </PlainButton>}
    </div>
  );
}
