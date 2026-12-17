/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getOrCreateMutationView } from '@/sdk/adapters/mutation-view';
import { useToolDialog, type ToolDialogProps } from './useToolDialog';
/**
 * Data Connector UI - Import data from CSV files and map to IFC properties
 *
 * Full integration with CsvConnector from @ifc-lite/mutations. "Review as
 * changes" (#6912) is the primary action; the direct import stays secondary
 * for Express ID / property matches, one-row-to-many writes and large tables.
 */

import { useState, useCallback, useMemo, useRef, useEffect, type ChangeEvent } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { canMutateData } from '@/store/mutation-permission';
import { useMutationDenialReason } from '@/hooks/useMutationDenialReason';
import { defaultAuthoringModelId } from '@/lib/model-placement/history';
import { PropertyValueType } from '@ifc-lite/data';
import {
  CsvConnector,
  type CsvRow,
  type MatchResult,
  type ImportStats,
  type ImportProgress,
} from '@ifc-lite/mutations';
import type { ChangeConversion } from '@/lib/actions/change-conversion';
import { tableRowsOf, tableToModelChanges } from '@/lib/actions/table-changes';
import type { TableMapping } from '@/lib/actions/table-mapping';
import { useTableSuggestion } from './useTableSuggestion';
import { ChangeReviewDialog } from './actions/ChangeReviewDialog';
import { TableMappingCard } from './actions/TableMappingCard';
import { DataConnectorMappings, type MappingRow } from './DataConnectorMappings';
import { DataConnectorUploadSection } from './DataConnectorUploadSection';
import { DataConnectorPreviewAndMatch, DataConnectorStatusAlerts } from './DataConnectorPreviewAndMatch';
import { DataConnectorFooter, DataConnectorHeader } from './DataConnectorDialogChrome';
import {
  buildCsvDataMapping,
  buildPreviewData,
  COLUMN_TYPES,
  computeMatchStats,
  filterAutoDetectedMappings,
  parseCsvDraft,
  REVIEW_KEYS,
  type CsvColumn,
  type MatchType,
} from './data-connector-helpers';
import { useAuthoringOperation } from './authoring-operation';
import { mutationViewIdentity } from '@/utils/configureMutationView';
import { importCsvDraft } from './import-csv-draft';

export function DataConnector(props: ToolDialogProps) {
  const { t } = useTranslation();
  const models = useViewerStore(s => s.models);
  // Also get legacy single-model state for backward compatibility
  const legacyIfcDataStore = useViewerStore((s) => s.ifcDataStore);
  const legacyGeometryResult = useViewerStore((s) => s.geometryResult);

  const fileReadGeneration = useRef(0);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const { trigger } = props;
  const [open, setOpen] = useToolDialog(props);
  const activeModelId = useViewerStore(s => s.activeModelId);
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  // Importing data edits properties in place, like the Properties panel (#9296).
  // Read reactively: a transient gate (a layer publish, #12340) clears without another change to the model.
  const editDenial = useMutationDenialReason(selectedModelId, 'data');
  const canEditInSession = editDenial === null;

  // Raw CSV content
  const [csvContent, setCsvContent] = useState<string>('');
  const [fileName, setFileName] = useState<string>('');

  // Parsed CSV data for preview
  const [parsedRows, setParsedRows] = useState<CsvRow[]>([]);
  const [csvColumns, setCsvColumns] = useState<CsvColumn[]>([]);

  // Matching configuration
  const [matchType, setMatchType] = useState<MatchType>('globalId');
  const [matchColumn, setMatchColumn] = useState<string>('');
  const [matchPset, setMatchPset] = useState<string>('');
  const [matchProp, setMatchProp] = useState<string>('');

  // Property mappings
  const [mappings, setMappings] = useState<MappingRow[]>([]);

  // Results
  const [matchResults, setMatchResults] = useState<MatchResult[] | null>(null);
  const [importStats, setImportStats] = useState<ImportStats | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Track whether config changed since last import (disables button after success)
  const [importDirty, setImportDirty] = useState(true);
  // Reviewed import (P15): the conversion under review and an AI-drafted mapping being edited.
  const [review, setReview] = useState<ChangeConversion | null>(null);
  const [aiMapping, setAiMapping] = useState<TableMapping | null>(null);

  // Get list of models - includes both federated models and legacy single-model
  const modelList = useMemo(() => {
    const list = Array.from(models.values()).map((m) => ({
      id: m.id,
      name: m.name,
    }));

    // If no models in Map but legacy data exists, add a synthetic entry
    if (list.length === 0 && legacyIfcDataStore) {
      list.push({
        id: '__legacy__',
        name: 'Current Model',
      });
    }

    return list;
  }, [models, legacyIfcDataStore]);

  // Get selected model's data - supports both federated and legacy mode
  const selectedModel = useMemo(() => {
    if (selectedModelId === '__legacy__' && legacyIfcDataStore && legacyGeometryResult) {
      // Return a synthetic FederatedModel-like object for legacy mode
      return {
        id: '__legacy__',
        name: 'Current Model',
        ifcDataStore: legacyIfcDataStore,
        geometryResult: legacyGeometryResult,
        visible: true,
        collapsed: false,
      };
    }
    return models.get(selectedModelId);
  }, [models, selectedModelId, legacyIfcDataStore, legacyGeometryResult]);

  // Default to the active model: Undo replays the active model's history (#5958).
  if (open && !modelList.some(model => model.id === selectedModelId)) {
    const fallbackId = defaultAuthoringModelId(modelList, activeModelId);
    if (fallbackId !== selectedModelId) setSelectedModelId(fallbackId);
  }
  const selectedMutationView = useViewerStore((s) => s.getMutationView(selectedModelId));
  const selectedView = mutationViewIdentity(selectedMutationView ?? undefined);
  const isCurrent = useAuthoringOperation(open, selectedModelId, selectedModel?.ifcDataStore, selectedView);
  const isDraftCurrent = useCallback(() => isCurrent() && draftGeneration === fileReadGeneration.current, [isCurrent, draftGeneration]);
  if (useChanged([isDraftCurrent])) { setIsProcessing(false); setImportProgress(null); }
  if (useChanged([selectedModelId, selectedModel?.ifcDataStore, selectedView])) {
    setImportDirty(true); setImportStats(null); setMatchResults(null); setAiMapping(null); setReview(null); setError(null);
  }

  // Ensure mutation view exists for selected model
  useEffect(() => {
    if (!open || !selectedModel?.ifcDataStore || !selectedModelId) return;
    getOrCreateMutationView(useViewerStore, selectedModelId);
  }, [open, selectedModel?.ifcDataStore, selectedModelId]);

  // Create CsvConnector instance
  const csvConnector = useMemo(() => {
    if (!selectedModel?.ifcDataStore || !selectedMutationView) return null;

    const dataStore = selectedModel.ifcDataStore;

    return new CsvConnector(
      dataStore.entities,
      selectedMutationView,
      dataStore.strings || null,
      () => isDraftCurrent() && canMutateData(useViewerStore.getState(), selectedModelId)
    );
  }, [isDraftCurrent, selectedModel, selectedModelId, selectedMutationView]);

  // Parse CSV file
  const handleFileSelect = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const generation = ++fileReadGeneration.current;
    setDraftGeneration(generation);
    const reader = new FileReader();
    reader.onload = (event) => {
      if (!isCurrent() || generation !== fileReadGeneration.current) return;
      const text = event.target?.result as string;
      if (typeof text !== 'string') return;

      // Publish the accepted file and its payload together. A retired read must
      // leave the previous draft intact, including the filename shown to users.
      setFileName(file.name);
      setMatchResults(null);
      setImportStats(null);
      setError(null);
      setImportDirty(true);
      setAiMapping(null);
      setCsvContent(text);
      setParsedRows([]); setCsvColumns([]); setMappings([]); setMatchColumn('');

      const parsed = parseCsvDraft(text);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setParsedRows(parsed.rows);
      setCsvColumns(parsed.columns);

      if (parsed.detectedMatchColumn) {
        setMatchColumn(parsed.detectedMatchColumn);
        setMatchType('globalId');
      }
      if (!csvConnector) return;

      const headers = parsed.columns.map((c) => c.name);
      const filteredMappings = filterAutoDetectedMappings(csvConnector.autoDetectMappings(headers));
      if (filteredMappings.length > 0) setMappings(filteredMappings);
    };

    reader.readAsText(file);
    e.target.value = ''; // Reset input
  }, [csvConnector, isCurrent]);

  // Re-parse when model changes and we have content
  const handleModelChange = useCallback((modelId: string) => {
    setSelectedModelId(modelId);
    setMatchResults(null);
    setImportStats(null);
    setError(null);
    setImportDirty(true);
    setAiMapping(null);
  }, []);

  // Add a mapping row
  const addMapping = useCallback(() => {
    setMappings((prev) => [
      ...prev,
      {
        id: `mapping_${Date.now()}`,
        sourceColumn: '',
        targetPset: 'Pset_Custom',
        targetProperty: '',
        valueType: PropertyValueType.String,
      },
    ]);
  }, []);

  // Remove a mapping
  const removeMapping = useCallback((id: string) => {
    setMappings((prev) => prev.filter((m) => m.id !== id));
  }, []);

  // Update a mapping
  const updateMapping = useCallback(
    (id: string, field: keyof MappingRow, value: string | number) => {
      setMappings((prev) =>
        prev.map((m) => (m.id === id ? { ...m, [field]: value } : m))
      );
    },
    []
  );

  // Auto-detect mappings
  const handleAutoDetect = useCallback(() => {
    if (!csvConnector || csvColumns.length === 0) return;

    const headers = csvColumns.map((c) => c.name);
    setMappings(filterAutoDetectedMappings(csvConnector.autoDetectMappings(headers)));
  }, [csvConnector, csvColumns]);

  // Build DataMapping from UI state
  const buildDataMapping = useCallback(
    () => buildCsvDataMapping(matchColumn, matchType, matchPset, matchProp, mappings),
    [matchColumn, matchType, matchPset, matchProp, mappings],
  );

  // Preview matches using CsvConnector.preview
  const handlePreview = useCallback(() => {
    if (!csvConnector || !csvContent || !matchColumn) return;

    setIsProcessing(true);
    setMatchResults(null);
    setImportStats(null);
    setError(null);

    try {
      const dataMapping = buildDataMapping();
      if (!dataMapping) {
        setError('Invalid mapping configuration');
        setIsProcessing(false);
        return;
      }

      // Use CsvConnector preview method
      const preview = csvConnector.preview(csvContent, dataMapping);

      setParsedRows(preview.rows);
      setMatchResults(preview.matches);
    } catch (err) {
      console.error('Preview failed:', err);
      setError(`Preview failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setIsProcessing(false);
    }
  }, [csvConnector, csvContent, matchColumn, buildDataMapping]);

  // Import using CsvConnector.importAsync for non-blocking progress
  const handleImport = () => importCsvDraft({
    connector: csvConnector, content: csvContent, canEdit: canEditInSession, modelId: selectedModelId,
    isCurrent: isDraftCurrent, mapping: buildDataMapping, processing: setIsProcessing, stats: setImportStats,
    progress: setImportProgress, error: setError, dirty: setImportDirty,
  });

  const tableRows = useMemo(() => tableRowsOf(csvConnector, csvContent), [csvConnector, csvContent]);
  const headers = useMemo(() => csvColumns.map((c) => c.name), [csvColumns]);
  const reviewKey = REVIEW_KEYS[matchType];
  // Review as changes: the same mapping, converted to checked changes with the model's current values expected.
  const handleReview = useCallback(() => {
    if (!reviewKey || !matchColumn) return;
    const columns = mappings.filter((m) => (m.sourceColumn || m.targetProperty) && COLUMN_TYPES[m.valueType]) // blank halves refuse as invalid-mapping
      .map((m) => ({ column: m.sourceColumn, target: 'property' as const, pset: m.targetPset, name: m.targetProperty, valueType: COLUMN_TYPES[m.valueType]! }));
    const mapping: TableMapping = { version: 1, kind: 'table.mapping', title: t('tableChanges.importTitle', { file: fileName }),
      identity: { column: matchColumn, key: reviewKey }, columns };
    setReview(tableToModelChanges(useViewerStore.getState(), { modelId: selectedModelId, rows: tableRows, mapping }));
  }, [reviewKey, matchColumn, mappings, fileName, selectedModelId, tableRows, t]);
  const { suggesting, handleSuggest } = useTableSuggestion({ isDraftCurrent, selectedModelId, headers, tableRows,
    setAiMapping, setError, t });

  // Scroll to bottom of the body area — double rAF ensures DOM is painted
  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollAreaRef.current?.scrollTo({
          top: scrollAreaRef.current.scrollHeight,
          behavior: 'smooth',
        });
      });
    });
  }, []);

  // Auto-scroll when import completes; errors remain visible at the top.
  useEffect(() => {
    if (importStats) scrollToBottom();
  }, [importStats, scrollToBottom]);

  // Auto-scroll when progress first appears (so user sees the bar)
  const prevProgressRef = useRef<ImportProgress | null>(null);
  useEffect(() => {
    if (importProgress && !prevProgressRef.current) scrollToBottom();
    prevProgressRef.current = importProgress;
  }, [importProgress, scrollToBottom]);

  // Mark config dirty when match/mapping settings change after a completed import
  if (useChanged([matchType, matchColumn, matchPset, matchProp, mappings]) && importStats) setImportDirty(true);

  // Stats from match results
  const matchStats = useMemo(() => computeMatchStats(matchResults), [matchResults]);

  // Convert parsed rows to array for table display
  const previewData = useMemo(() => buildPreviewData(parsedRows, csvColumns), [parsedRows, csvColumns]);

  // Derive the current step for the step indicator
  const currentStep = useMemo(() => {
    if (importStats) return 3;
    if (csvColumns.length > 0 && matchColumn && mappings.length > 0) return 2;
    if (csvColumns.length > 0) return 1;
    return 0;
  }, [csvColumns.length, matchColumn, mappings.length, importStats]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {(props.open === undefined || trigger) && <DialogTrigger asChild>
        {trigger || (
          <Button variant="outline" size="sm">
            <Upload className="h-4 w-4 mr-2" />
            {t('dataConnector.triggerButton')}
          </Button>
        )}
      </DialogTrigger>}
      <DialogContent onCloseAutoFocus={props.onCloseAutoFocus} className="sm:max-w-4xl max-h-[85vh] flex flex-col p-0 gap-0">
        <DataConnectorHeader currentStep={currentStep} />

        {/* Scrollable Body */}
        <div ref={scrollAreaRef} className="flex-1 overflow-y-auto px-6 py-4">
          <div className="space-y-6">
            <DataConnectorUploadSection
              modelList={modelList}
              selectedModelId={selectedModelId}
              hasConnector={!!csvConnector}
              fileName={fileName}
              error={error}
              onModelChange={handleModelChange}
              onFileSelect={handleFileSelect}
            />
            {csvColumns.length > 0 && (
              <>
                <DataConnectorPreviewAndMatch
                  csvColumns={csvColumns}
                  previewData={previewData}
                  parsedRowCount={parsedRows.length}
                  matchType={matchType}
                  matchColumn={matchColumn}
                  matchPset={matchPset}
                  matchProp={matchProp}
                  onMatchTypeChange={setMatchType}
                  onMatchColumnChange={setMatchColumn}
                  onMatchPsetChange={setMatchPset}
                  onMatchPropChange={setMatchProp}
                />

                <Separator />

                {/* Property Mappings */}
                <DataConnectorMappings csvColumns={csvColumns} mappings={mappings} canAutoDetect={!!csvConnector}
                  onAutoDetect={handleAutoDetect} onAdd={addMapping} onRemove={removeMapping} updateMapping={updateMapping}
                  onSuggest={csvConnector ? () => void handleSuggest() : undefined} suggesting={suggesting} />

                {aiMapping && <TableMappingCard modelId={selectedModelId} headers={headers} rows={tableRows}
                  mapping={aiMapping} onChange={setAiMapping} onReview={setReview} onDiscard={() => setAiMapping(null)} />}
                {!reviewKey && <p className="text-xs text-muted-foreground">{t('tableChanges.reviewUnsupportedKey')}</p>}

                <DataConnectorStatusAlerts
                  matchStats={matchStats}
                  importProgress={importProgress}
                  importStats={importStats}
                />
              </>
            )}
          </div>
        </div>

        <DataConnectorFooter
          canPreview={Boolean(csvConnector && csvContent && matchColumn && !isProcessing)}
          canReview={Boolean(csvConnector && csvContent && matchColumn && reviewKey && mappings.length > 0 && !isProcessing)}
          canImport={Boolean(canEditInSession && csvConnector && csvContent && matchColumn && mappings.length > 0 && !isProcessing && importDirty)}
          isProcessing={isProcessing}
          editDenial={editDenial}
          importProgress={importProgress}
          matchStats={matchStats}
          onPreview={handlePreview}
          onReview={handleReview}
          onImport={handleImport}
        />
        <ChangeReviewDialog conversion={review} origin={`csv:${fileName}`} onClose={() => setReview(null)} />
      </DialogContent>
    </Dialog>
  );
}
