/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Document panel (#4594): a page over the model. Blocks on the left —
 * text with `{bindings}`, a logo, a chart from a dashboard, a BCF topic —
 * and the page on the right, resolved live. "Export PDF" prints it through
 * the report's jsPDF path; the document itself is a template saved as
 * `.ifclite-document.json` and re-opened on the next model revision.
 */
import '@/i18n/catalogues/document.register';
import '@/i18n/catalogues/assistant-lazy.register';
import { ContentStorageNotice } from '../ContentStorageNotice';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Plus } from 'lucide-react';
import type { ReportPageSetup } from '@ifc-lite/charts';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { localeCount } from '@/i18n/intlFormat';
import { beginActivity, finishActivity } from '@/lib/activity/activity-journal';
import { trackExportCompleted } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { downloadBlob, sanitizeFilename } from '@/lib/export/download';
import { blankDocument, DOCUMENT_PRESETS } from '@/lib/document/presets';
import { freshBlockId, freshListCopyId } from '@/lib/document/persistence';
import { LIST_PRESETS } from '@/lib/lists';
import { newChartSpec } from '@/lib/charts/presets';
import { largestBucketIds } from '@/lib/charts/buckets';
import { listCopyForDocument, TABLE_ROWS_DEFAULT, type DocumentBlock, type DocumentSpec } from '@/lib/document/types';
import { type DocumentPdfSeams } from '@/lib/document/generate-document-pdf';
import { exportPreparedDocument } from '@/lib/document/export-prepared-document';
import { AssistantAction } from '../assistant/AssistantAction';
import { BlockEditor } from './BlockEditor';
import { DocumentBlockList } from './DocumentBlockList';
import { useBlockSelection } from './useBlockSelection';
import { moveNativeDocumentBlocks, copyNativeDocumentBlock } from '@/lib/document/native-edit';
import { DocumentMenu } from './DocumentMenu';
import { DocumentPreview } from './DocumentPreview';
import { PageHeadingEditor } from './PageHeadingEditor';
import { AiReportRefresh } from './AiReportRefresh';
import { useDocumentData } from './useDocumentData';
import { useReportSources } from './useReportSources';

export interface DocumentPanelProps {
  /** Test seam: the PDF seams to print with instead of the browser's. */
  pdfSeams?: () => Promise<DocumentPdfSeams>;
}

/** Seeds a blank document when there is none and makes sure one is active; idempotent (StrictMode runs it twice). */
export function ensureActiveDocument(): void {
  const live = useViewerStore.getState();
  // Wait for hydration, then keep editing usable even when storage is refused.
  if (live.documentsStorage.phase === 'loading') return;
  if (live.documents.length === 0) {
    const seeded = blankDocument();
    void live.upsertDocument(seeded);
    live.setActiveDocumentId(seeded.id);
  } else if (!live.activeDocumentId || !live.documents.some((d) => d.id === live.activeDocumentId)) {
    live.setActiveDocumentId(live.documents[0].id);
  }
}

export function DocumentPanel({ pdfSeams }: DocumentPanelProps) {
  const { t, locale } = useTranslation();
  const documents = useViewerStore((s) => s.documents);
  const storage = useViewerStore((s) => s.documentsStorage);
  useEffect(() => {
    const state = useViewerStore.getState();
    void state.initializeDocuments();
    void state.initializeSavedClashReports();
  }, []);
  const activeDocumentId = useViewerStore((s) => s.activeDocumentId);
  const upsertDocument = useViewerStore((s) => s.upsertDocument);
  const deleteDocument = useViewerStore((s) => s.deleteDocument);
  const setActiveDocumentId = useViewerStore((s) => s.setActiveDocumentId);
  const dashboards = useViewerStore((s) => s.dashboards);
  const listDefinitions = useViewerStore((s) => s.listDefinitions);
  const idsValidationReport = useViewerStore((s) => s.idsValidationReport);
  const reportSources = useReportSources();
  const savedComparisons = useViewerStore((s) => s.savedComparisons);

  useEffect(() => { ensureActiveDocument(); }, [documents, activeDocumentId, storage.phase]);

  const document = useMemo(() => documents.find((d) => d.id === activeDocumentId) ?? null, [documents, activeDocumentId, storage.phase]);
  const data = useDocumentData(document);
  const charts = useMemo(() => dashboards.flatMap((d) => d.charts.map((chart) => ({ dashboard: d.name, chart }))), [dashboards]);
  const selection = useBlockSelection(document);
  const [busy, setBusy] = useState(false);

  // A write the browser refuses (storage blocked or full) keeps the edit in memory; the author must know before reload.
  const persistWarned = useRef(false);
  const warnUnsaved = useCallback((saved: boolean) => {
    if (saved) { persistWarned.current = false; return; }
    if (persistWarned.current) return;
    persistWarned.current = true;
    toast.error(t('document.panel.unsavedWarning'));
  }, [t]);
  const upsert = useCallback((next: DocumentSpec) => upsertDocument(next).then(warnUnsaved), [upsertDocument, warnUnsaved]);
  const remove = useCallback((id: string) => deleteDocument(id).then(warnUnsaved), [deleteDocument, warnUnsaved]);
  const update = upsert;
  // Editors pass intermediate values (a cleared number field); validation belongs to save and the agent path, not each keystroke.
  const setBlocks = useCallback((blocks: DocumentBlock[]) => { if (document) update({ ...document, blocks }); }, [document, update]);

  const moveBlocks = (ids: ReadonlySet<string>, beforeId: string | null): boolean => {
    const live = useViewerStore.getState();
    if (!document || live.activeDocumentId !== document.id) return false;
    const current = live.documents.find(entry => entry.id === document.id);
    if (!current) return false;
    const next = moveNativeDocumentBlocks(current, ids, beforeId, true);
    if (next === current) return false;
    void update(next);
    return true;
  };

  const copyBlock = (id: string): void => {
    const live = useViewerStore.getState();
    const current = live.documents.find((entry) => entry.id === live.activeDocumentId);
    if (!current || !current.blocks.some(block => block.id === id)) return;
    // The duplicate is the reviewer's own text; refresh only regenerates the original (#6918).
    const copy = copyNativeDocumentBlock(current, id, true);
    // Read current content so consecutive copies keep each other's staged durable writes.
    void update(copy.document);
    selection.selectOnly(copy.id);
  };

  const addBlock = (kind: Exclude<DocumentBlock['kind'], 'ids-report' | 'manual-report' | 'quality-gate'>): void => {
    if (!document) return;
    const id = freshBlockId();
    // A table starts as a copy of the first saved list, else the first preset (#5142). The copy cannot
    // keep a selection snapshot (see `ListTableSource.list`); say so when one is dropped.
    const seedList = listDefinitions[0] ?? LIST_PRESETS[0];
    if (kind === 'table' && seedList.expressIdsByModel) toast.info(t('document.block.tableSelectionDropped'));
    const block: DocumentBlock = kind === 'text' ? { kind, id, text: '', style: 'body' }
      : kind === 'table' ? { kind, id, source: { kind: 'list', list: listCopyForDocument(seedList, freshListCopyId()), fromListId: seedList.id }, maxRows: TABLE_ROWS_DEFAULT }
      : kind === 'image' ? { kind, id, dataUrl: '', height: 60, align: 'left' }
        : kind === 'chart' ? { kind, id, chart: charts[0]?.chart ? { ...charts[0].chart, id: freshBlockId() } : newChartSpec(), snapshot: false }
          : kind === 'page-break' ? { kind, id }
          : kind === 'spacer' ? { kind, id, height: 20 }
              : { kind, id, guid: [...data.topics.keys()][0] ?? '', snapshot: true };
    setBlocks([...document.blocks, block]);
    selection.selectOnly(id);
  };

  const addValidationReport = (): void => {
    if (!document) return;
    const block = reportSources.seed(freshBlockId());
    if (!block) return;
    setBlocks([...document.blocks, block]);
    selection.selectOnly(block.id);
  };

  const firstQualityReport = data.qualityGateReports.find(report => report.qualityGates?.rows.length);
  const addQualityGate = (): void => {
    if (!document || !firstQualityReport) return;
    const id = freshBlockId();
    setBlocks([...document.blocks, { kind: 'quality-gate', id, clashReportId: firstQualityReport.id, row: 0 }]);
    selection.selectOnly(id);
  };

  const addComparison = (): void => {
    if (!document || !savedComparisons[0]) return;
    const id = freshBlockId();
    setBlocks([...document.blocks, { kind: 'table', id, source: { kind: 'comparison', comparison: structuredClone(savedComparisons[0]) }, maxRows: TABLE_ROWS_DEFAULT }]);
    selection.selectOnly(id);
  };

  const exportPdf = useCallback(async () => {
    if (!document) return;
    setBusy(true);
    const job = beginActivity({ kind: 'export', title: 'activityTray.job.export', panel: 'document', subject: document.name });
    try {
      const seams = pdfSeams ? await pdfSeams() : undefined;
      const result = await exportPreparedDocument({
        document,
        labels: data.labels,
        bindings: data.bindings,
        aggregations: data.aggregations,
        chartMessages: data.chartMessages,
        chartErrors: data.chartErrors,
        qualityGateReports: data.qualityGateReports,
        snapshotIds: (blockId) => largestBucketIds(data.aggregations.get(blockId)),
        topics: data.topics,
        tables: data.tables,
      }, { seams });
      downloadBlob(result.blob, `${sanitizeFilename(document.name, { fallback: 'document' })}.pdf`);
      // Counts only — never the document's text or name.
      trackExportCompleted({ format: 'pdf', surface: 'document', page_count: result.pages, block_count: document.blocks.length, unresolved_count: result.unresolved.length, table_block_count: document.blocks.filter((b) => b.kind === 'table').length });
      const problems = [
        result.unresolved.length > 0 ? t('document.panel.problemUnresolved', localeCount(locale, result.unresolved.length)) : '',
        result.missingTopics.length > 0 ? t('document.panel.problemMissingTopics', localeCount(locale, result.missingTopics.length)) : '',
        result.snapshotFailures.length > 0 ? t('document.panel.problemSnapshotFailures', localeCount(locale, result.snapshotFailures.length)) : '',
        result.imageFailures.length > 0 ? t('document.panel.problemImageFailures', localeCount(locale, result.imageFailures.length)) : '',
        result.tableFailures.length > 0 ? t('document.panel.problemTables', localeCount(locale, result.tableFailures.length)) : '',
        (result.chartFailures?.length ?? 0) > 0 ? t('document.panel.problemCharts', localeCount(locale, result.chartFailures?.length ?? 0)) : '',
        result.qualityGateFailures?.length ? t('document.panel.problemQualityGates', localeCount(locale, result.qualityGateFailures.length)) : '',
      ].filter(Boolean);
      finishActivity(job, problems.length ? 'partial' : 'completed', problems.length ? { detail: problems.join(', ') } : {});
      const pages = localeCount(locale, result.pages);
      toast.success(problems.length > 0
        ? t('document.panel.exportSuccessWithProblems', { ...pages, problems: problems.join(', ') })
        : t('document.panel.exportSuccess', pages));
    } catch (err) {
      finishActivity(job, 'failed', { detail: err instanceof Error ? err.message : String(err) });
      console.error('[Documents] export failed', err);
      toast.error(err instanceof Error ? t('document.panel.exportFailedWithMessage', { message: err.message }) : t('document.panel.exportFailedGeneric'));
    } finally {
      setBusy(false);
    }
  }, [document, data, pdfSeams, t, locale]);

  // A table whose list is still running would print "not ready"; the export waits for it instead.
  const tablesResolving = useMemo(() => [...data.tables.values()].some((s) => s.status === 'resolving'), [data.tables]);

  const select = 'min-w-0 rounded border border-border bg-transparent px-1.5 py-0.5';

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" data-document-panel>
      <ContentStorageNotice status={storage} restore={() => useViewerStore.getState().restoreDocuments()} retry={() => useViewerStore.getState().retryDocumentsSave()} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5">
        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <select
          className={select}
          value={activeDocumentId ?? ''}
          onChange={(e) => {
            const preset = DOCUMENT_PRESETS.find((p) => `preset:${p.name}` === e.target.value);
            if (preset) {
              const created = preset.create();
              upsert(created);
              setActiveDocumentId(created.id);
            } else {
              setActiveDocumentId(e.target.value);
            }
          }}
          aria-label={t('document.panel.selectAriaLabel')}
        >
          {documents.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          <optgroup label="New from preset">
            {DOCUMENT_PRESETS.map((p) => <option key={p.name} value={`preset:${p.name}`}>{p.name}</option>)}
          </optgroup>
        </select>
        <DocumentMenu document={document} onUpsert={upsert} onDelete={remove} onActivate={setActiveDocumentId} />
        <label className="inline-flex items-center gap-1 text-muted-foreground">{t('document.panel.pageLabel')}
          <select className={select} value={document?.page.size ?? 'A4'} disabled={!document} onChange={(e) => document && update({ ...document, page: { ...document.page, size: e.target.value as ReportPageSetup['size'] } })} aria-label={t('document.panel.pageSizeAriaLabel')}>
            <option value="A4">{t('document.panel.pageSizeA4')}</option><option value="A3">{t('document.panel.pageSizeA3')}</option>
          </select>
          <select className={select} value={document?.page.orientation ?? 'portrait'} disabled={!document} onChange={(e) => document && update({ ...document, page: { ...document.page, orientation: e.target.value as ReportPageSetup['orientation'] } })} aria-label={t('document.panel.orientationAriaLabel')}>
            <option value="portrait">{t('document.panel.orientationPortrait')}</option><option value="landscape">{t('document.panel.orientationLandscape')}</option>
          </select>
        </label>
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={!document} title={t('document.addBlock.buttonTitle')}>
              <Plus className="mr-1 h-3.5 w-3.5" />{t('document.addBlock.button')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 text-xs">
            <DropdownMenuItem onSelect={() => addBlock('text')}>{t('document.addBlock.text')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('image')}>{t('document.addBlock.image')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('chart')}>{t('document.addBlock.chart')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('topic')} disabled={data.topics.size === 0} title={data.topics.size === 0 ? t('document.addBlock.topicDisabledTitle') : undefined}>{t('document.addBlock.topic')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('page-break')}>{t('document.addBlock.pageBreak')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('spacer')}>{t('document.addBlock.spacer')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={addComparison} disabled={savedComparisons.length === 0}>{t('document.block.tableSourceComparison')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => addBlock('table')}>{t('document.addBlock.table')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={addQualityGate} disabled={!firstQualityReport}
              title={firstQualityReport ? undefined : t('document.qualityGate.saveFirst')}>{t('document.block.kindQualityGate')}</DropdownMenuItem>
            {/* One entry for IDS, information-validation and manual reports (#6553); the block's source picker chooses which. */}
            <DropdownMenuItem onSelect={addValidationReport} disabled={!reportSources.available} title={reportSources.available ? undefined : t('document.addBlock.validationReportDisabledTitle')}>{t('document.addBlock.validationReport')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy || tablesResolving || !document || document.blocks.length === 0} aria-busy={tablesResolving || undefined} onClick={() => void exportPdf()} title={t('document.panel.exportTitle')} data-document-export>
          <FileText className="mr-1 h-3.5 w-3.5" />{busy ? t('document.panel.exportBusy') : tablesResolving ? t('document.panel.exportPreparingTables') : t('document.panel.exportIdle')}
        </Button>
        <AssistantAction />
      </div>

      {document && (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[420px] shrink-0 flex-col gap-2 overflow-y-auto overflow-x-hidden border-r border-border p-2" data-document-blocks>
            <PageHeadingEditor document={document} onChange={update} />
            {document.aiReport && <AiReportRefresh key={document.id} document={document} onChange={update} />}
            <DocumentBlockList key={document.id} document={document} selected={selection.ids} onToggle={selection.toggle}
              onSelectOnly={selection.selectOnly} onMove={moveBlocks}>
              {(block, index, edges) => <BlockEditor
                  block={block}
                  index={index}
                  count={document.blocks.length}
                  bindings={data.bindings}
                  topics={data.topics}
                  charts={charts}
                  idsValidationReport={idsValidationReport}
                  qualityGateReports={data.qualityGateReports}
                  onChange={(next) => setBlocks(document.blocks.map((b) => (b.id === block.id ? next : b)))}
                  onMove={(delta) => {
                    const target = index + delta;
                    if (target < 0 || target >= document.blocks.length) return;
                    moveBlocks(new Set([block.id]), delta < 0 ? document.blocks[target].id : document.blocks[target + 1]?.id ?? null);
                  }}
                  edges={edges}
                  onCopy={() => copyBlock(block.id)}
                  onRemove={() => setBlocks(document.blocks.filter((b) => b.id !== block.id))}
                />}
            </DocumentBlockList>
            {document.blocks.length === 0 && <div className="p-2 text-muted-foreground">{t('document.panel.emptyBlocks')}</div>}
          </div>
          <div className="min-w-0 flex-1 overflow-auto bg-muted/40">
            <DocumentPreview document={document} labels={data.labels} bindings={data.bindings} aggregations={data.aggregations} chartMessages={data.chartMessages} qualityGateReports={data.qualityGateReports} topics={data.topics} tables={data.tables} selectedBlockIds={selection.ids} onSelectBlock={selection.toggle} />
          </div>
        </div>
      )}
    </div>
  );
}
