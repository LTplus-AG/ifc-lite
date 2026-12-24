/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Completed reports remain reviewable without reattaching historical renderer ids (#6506). */
import { ReportDeletionPreview } from '../ReportDeletionPreview';
import { SavedComparisonHistoryNotice } from './SavedComparisonHistoryNotice';
import { analysisStampOf, useAnalysisStaleness } from '@/hooks/useAnalysisStaleness';
import { useEffect, useState } from 'react';
import { useSavedComparisonFocus } from '@/lib/panels/evidence-focus';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import type { CompareResult } from '@/store/slices/compareSlice';
import { snapshotComparison, comparisonSummary, type SavedComparison } from '@/lib/compare/savedComparisons';
import { reportToCsv } from '@/lib/compare/exportReport';
import { downloadFile, sanitizeFilename } from '@/lib/export/download';

export function SavedComparisonLibrary({ result, running }: { result: CompareResult | null; running: boolean }) {
  const { t } = useTranslation();
  useEffect(() => { void useViewerStore.getState().initializeSavedComparisons(); }, []);
  const stale = useAnalysisStaleness(analysisStampOf(result));
  const saved = useViewerStore((s) => s.savedComparisons);
  const storage = useViewerStore((s) => s.savedComparisonsStorage);
  const models = useViewerStore((s) => s.models);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const save = useViewerStore((s) => s.saveComparison);
  const rename = useViewerStore((s) => s.renameSavedComparison);
  const [name, setName] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [renamed, setRenamed] = useState('');
  const [confirming, setConfirming] = useState<SavedComparison | null>(null);
  if (confirming && !saved.some(report => report.id === confirming.id) && storage.items[confirming.id] === 'saved') {
    setConfirming(null);
    setSelectedId('');
  }
  const requested = useSavedComparisonFocus(s => s.record);
  const [consumed, setConsumed] = useState<typeof requested>(null);
  // Each request selects its report once, as soon as that report has loaded.
  const requestedEntry = requested && requested !== consumed ? saved.find(item => item.id === requested.comparisonId) : undefined;
  if (requestedEntry) {
    setConsumed(requested); setConfirming(null); setSelectedId(requestedEntry.id); setRenamed(requestedEntry.name);
  }
  const selected = saved.find((c) => c.id === selectedId);
  const visibleRows = selected?.report.rows.slice(0, 100) ?? [];
  const requestedRow = requested?.comparisonId === selected?.id
    ? selected?.report.rows.find(row => (row.key ?? row.globalId) === requested?.key) : undefined;
  // The requested evidence is visible immediately, including rows beyond the display cap.
  if (requestedRow) {
    const prior = visibleRows.indexOf(requestedRow);
    if (prior >= 0) visibleRows.splice(prior, 1);
    visibleRows.unshift(requestedRow);
  }
  const canSave = !!result && !running && !stale && models.has(result.baseModelId) && models.has(result.headModelId)
    && (result.mutationVersion === undefined || result.mutationVersion === mutationVersion);
  const persisted = (ok: boolean): void => { if (!ok) toast.error(t('comparePanel.saved.storageFailed')); };
  const saveCurrent = async (): Promise<void> => {
    if (!canSave || !result) return;
    const snapshot = snapshotComparison(result, models, name);
    persisted(await save(snapshot));
    setConfirming(null);
    setSelectedId(snapshot.id);
    setRenamed(snapshot.name);
    setName('');
  };
  const download = (entry: SavedComparison, format: 'csv' | 'json'): void => {
    downloadFile(format === 'csv' ? reportToCsv(entry.report) : JSON.stringify(entry, null, 2),
      `${sanitizeFilename(entry.name, { fallback: 'comparison' })}.${format}`, format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json');
  };
  return (
    <section className="shrink-0 border-b px-3 py-2 text-xs space-y-2" aria-label={t('comparePanel.saved.title')} data-saved-comparisons>
      <div className="font-semibold">{t('comparePanel.saved.title')}</div>
      <SavedComparisonHistoryNotice />
      <div className="flex flex-wrap gap-2">
        <Input className="h-auto w-auto grow shrink basis-32 min-w-0 rounded border-border bg-background px-2 py-1 text-xs shadow-none" value={name} onChange={(e) => setName(e.target.value)}
          aria-label={t('comparePanel.saved.name')} placeholder={result ? `${result.baseName} → ${result.headName}` : t('comparePanel.saved.name')} />
        <Button size="sm" variant="outline" disabled={!canSave} onClick={saveCurrent}>{t('comparePanel.saved.save')}</Button>
      </div>
      <label className="flex flex-wrap items-center gap-2">{t('comparePanel.saved.pick')}
        <select className="grow shrink basis-32 min-w-0 rounded border bg-background px-2 py-1" value={selected?.id ?? ''} onChange={(e) => {
          setConfirming(null); setSelectedId(e.target.value); setRenamed(saved.find((c) => c.id === e.target.value)?.name ?? '');
        }}>
          <option value="">{t('comparePanel.saved.placeholder', { count: saved.length })}</option>
          {saved.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.report.baseModel} → {c.report.headModel}</option>)}
        </select>
      </label>
      {selected && <>
        <div className="space-y-1" data-saved-comparison-summary>{comparisonSummary(selected).map((line, i) => <p key={i}>{line}</p>)}</div>
        <div className="flex flex-wrap gap-2">
          <Input className="h-auto w-auto grow shrink basis-32 min-w-0 rounded border-border bg-background px-2 py-1 text-xs shadow-none" value={renamed} onChange={(e) => setRenamed(e.target.value)} aria-label={t('comparePanel.saved.renameName')} />
          <Button size="sm" variant="outline" disabled={!renamed.trim()} onClick={() => void rename(selected.id, renamed).then(persisted)}>{t('common.rename')}</Button>
          <Button size="sm" variant="outline" onClick={() => download(selected, 'csv')}>CSV</Button>
          <Button size="sm" variant="outline" onClick={() => download(selected, 'json')}>JSON</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirming(selected)}>{t('comparePanel.saved.delete')}</Button>
        </div>
        <p className="text-muted-foreground">{t('comparePanel.saved.hint', { count: selected.report.rows.length })}</p>
        <div className="max-h-48 overflow-auto">
          <table className="w-full text-left"><thead><tr><th>{t('document.table.column.globalId')}</th><th>{t('document.table.column.name')}</th><th>IfcType</th><th>{t('comparePanel.saved.change')}</th></tr></thead>
            <tbody>{visibleRows.map((row, i) => <tr key={i} data-original-comparison={row === requestedRow ? requested?.key : undefined} className={row === requestedRow ? 'bg-muted' : undefined}><td>{row.globalId}</td><td>{row.name}</td><td>{row.ifcType}</td><td>{row.change}</td></tr>)}</tbody>
          </table>
        </div>
      </>}
      {/* A staged tombstone must not unmount the captured confirmation owner. */}
      {confirming && <ReportDeletionPreview key={confirming.id} source={{ kind: 'compare', id: confirming.id }} report={confirming}
        onCancel={() => setConfirming(null)} onDeleted={() => { setConfirming(null); setSelectedId(''); }} storageFailed={() => persisted(false)} />}
    </section>
  );
}
