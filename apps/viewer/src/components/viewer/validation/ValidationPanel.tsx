/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ValidationPanel` — the Data validation panel (#5138 plan §6), the panel
 * that replaced the `ids` registry entry and closes #5138. Orchestrates
 * four states for the "Information validation" (rule-set) path — `empty`
 * (no rule set yet), `authoring`, `running`, `results` — while the "IDS
 * validation" path stays the existing, self-contained `IDSPanel` (embedded:
 * its own empty/loading/results sub-states are unchanged, only its outer
 * title/close chrome is suppressed in favour of this panel's own).
 *
 * The empty state (no source picked at all, no content on either side) is
 * the two entry cards. Once a source is picked — by an entry-card click, or
 * because one already has content on mount — a persistent header TOGGLE
 * (IDS validation | Information validation) stays visible so the user can
 * switch sources at any time without losing either side's state: `IDSPanel`
 * keeps its own document/report in the store regardless of which side is on
 * screen, and `useInformationValidation`'s rule-set/report state is equally
 * unaffected by which side is displayed.
 *
 * The third tab, "Manual validation" (#6401), is a checklist of verdicts
 * recorded by eye (`ManualValidationTab`). Its state lives in
 * `manualValidationSlice`, never in the shared `ValidationReport`, so it
 * neither replaces nor is replaced by an IDS or information run.
 */

import { useRef } from 'react';
import { useAssistantAction } from '../assistant/AssistantAction';
import { SavedValidationReports } from './SavedValidationReports';
import { DefinitionLibraryToolbar } from './DefinitionLibraryToolbar';
import { ClipboardCheck } from 'lucide-react';
import { PanelHeader } from '@/components/ui/panel-header';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useViewerStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { IDSPanel } from '@/components/viewer/IDSPanel';
import { IDSPanelResults } from '@/components/viewer/IDSPanelResults';
import { RuleSetEditor } from './RuleSetEditor';
import { ValidationPanelEmpty, InformationValidationEntry } from './ValidationPanel.empty';
import { IdsSummary } from './ValidationPanel.idsSummary';
import { useInformationValidation } from '@/hooks/validation/useInformationValidation';
import { useValidationResults } from '@/hooks/validation/useValidationResults';
import { useManualValidation } from '@/hooks/validation/useManualValidation';
import { ManualValidationTab } from './ManualValidationTab';
import type { RecentRuleSet } from '@/lib/validation/recent-rule-sets';
import {
  handIdsFileToPanel,
  setValidationSourceChoice as setActiveSource,
  useValidationSourceChoice,
  type ValidationSourceChoice,
} from '@/lib/validation/validation-source-choice';
import type { RuleModelPickerModel } from './RuleModelPicker';

type Source = ValidationSourceChoice;

interface ValidationPanelProps {
  onClose?: () => void;
}

export function ValidationPanel({ onClose }: ValidationPanelProps) {
  const { t } = useTranslation();
  const info = useInformationValidation();
  const results = useValidationResults();
  const manual = useManualValidation();
  const manualEditorKey = useViewerStore((state) => {
    const entry = state.manualLibrary.checklists.find(candidate => candidate.id === state.manualLibrary.activeId);
    return entry?.preferredModelFingerprint ? entry.id : 'manual-unbound';
  });
  const hasManualChecklists = useViewerStore((state) => state.manualLibrary.checklists.length > 0);
  const idsDocument = useViewerStore((s) => s.idsDocument);
  const definitions = useViewerStore((s) => s.validationDefinitions);
  const validationSource = useViewerStore((s) => s.validationSource);
  const storeModels = useViewerStore((s) => s.models);
  const assistant = useAssistantAction();
  const idsPickerRef = useRef<HTMLInputElement>(null);

  // Shared with the IDS tour (#5608), which puts the panel on its IDS side.
  const activeSource = useValidationSourceChoice((s) => s.choice);
  // Default, before any explicit pick: whichever side already has content,
  // IDS first, then Information, then Manual validation (#6401). All three
  // survive remounts. Once the user picks a source, the toggle drives it.
  const effectiveSource: Source | null =
    activeSource ?? ((idsDocument || definitions.entries.some(entry => entry.kind === 'ids')) ? 'ids'
      : (info.file || definitions.entries.some(entry => entry.kind === 'rules') || validationSource === 'rules') ? 'rules'
        : (manual.checklist || hasManualChecklists) ? 'manual' : null);

  const modelsForPicker: RuleModelPickerModel[] = [...storeModels.values()].map((m) => ({
    id: m.id, name: m.name, sourceFingerprint: m.sourceFingerprint,
  }));

  const handleLoadRecent = (entry: RecentRuleSet) => {
    info.loadFromRecent(entry);
    setActiveSource('rules');
  };

  const handleOpenRuleSetFile = async (file: File) => {
    const outcome = await info.openFromFile(file);
    if (outcome.ok) setActiveSource('rules');
    return outcome;
  };

  const handleImportIds = async (file: File) => {
    const outcome = await info.importIds(file);
    // Even a fully refused import switches to the rules side, where its
    // summary (every specification and why) is shown.
    setActiveSource('rules');
    return outcome;
  };

  const handleNewRuleSet = () => {
    info.newRuleSet();
    setActiveSource('rules');
  };

  const handleNewChecklist = () => {
    manual.newChecklist();
    setActiveSource('manual');
  };

  // The IDS entry card's "Load IDS file" (#8802). Safari only opens a file
  // picker from inside the click, so the click opens it first, then shows the
  // IDS side (cancelling leaves that side, its library and demo, on screen).
  // The input leads both returns below, so it stays mounted across that
  // switch; the IDS panel loads whatever file it is handed.
  const handleLoadIds = () => {
    idsPickerRef.current?.click();
    setActiveSource('ids');
  };
  const idsPicker = (
    <HiddenFileInput
      ref={idsPickerRef}
      accept=".ids,.xml"
      data-testid="validation-entry-ids-input"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) handIdsFileToPanel(file);
      }}
    />
  );

  const handleClose = onClose ? () => {
    useViewerStore.getState().clearValidationRuleSetDraft();
    onClose();
  } : undefined;

  // #6690: tabs, storage notices and expanded history must share a bounded
  // scroll area; otherwise their combined height can leave no results pane.
  const chrome = (
    // Native keyboard scrolling requires this scroll region to receive focus.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <section aria-label={t('validationPanel.title')} tabIndex={0}
      className="min-h-0 max-h-7/20 shrink-0 overflow-auto @max-3xs/panel:max-h-2/5 focus-visible:outline-2 focus-visible:outline-primary">
      <PanelHeader icon={<ClipboardCheck />} title={t('validationPanel.title')} actions={[assistant]} onClose={handleClose} />
      {effectiveSource !== null && <SourceToggle />}
      <SavedValidationReports />
    </section>
  );

  if (effectiveSource === null) {
    return (
      <>
      {idsPicker}
      <div className="h-full flex flex-col bg-background" data-validation-panel>
        {chrome}
        <ValidationPanelEmpty
          onLoadIds={handleLoadIds}
          onOpenRuleSetFile={handleOpenRuleSetFile}
          onImportIds={handleImportIds}
          onNewRuleSet={handleNewRuleSet}
          onLoadRecent={handleLoadRecent}
          recentRuleSets={info.recentRuleSets}
          error={info.error}
          manual={{
            onNew: handleNewChecklist,
            onOpenFile: async (file) => { if ((await manual.openFromFile(file)).ok) setActiveSource('manual'); },
            onLoadRecent: (entry) => { manual.loadFromRecent(entry); setActiveSource('manual'); },
            recent: manual.recent,
            error: manual.error,
          }}
        />
      </div>
      </>
    );
  }

  // Information validation (rule-set) sub-states.
  const hasResults = validationSource === 'rules' && results.report !== null && !info.editing && !info.running;

  return (
    <>
    {idsPicker}
    <Tabs value={effectiveSource} onValueChange={(value) => setActiveSource(value === 'ids' || value === 'manual' ? value : 'rules')} className="h-full flex flex-col bg-background" data-validation-panel>
      {chrome}
      <TabsContent value="ids" className="mt-0 flex-1 min-h-0 flex flex-col">
        <IDSPanel embedded />
      </TabsContent>
      <TabsContent value="rules" className="mt-0 flex-1 min-h-0 flex flex-col">
      {!hasResults && <DefinitionLibraryToolbar kind="rules" onNew={handleNewRuleSet} onImportFile={handleOpenRuleSetFile} />}
      {info.running ? (
        <RunningState progress={info.progress} totalRules={info.file?.rules.length ?? 0} onCancel={info.cancel} />
      ) : hasResults ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <IDSPanelResults
            summaryControls={<>
              <DefinitionLibraryToolbar kind="rules" onNew={handleNewRuleSet} onImportFile={handleOpenRuleSetFile} />
              <div className="p-2 border-b">
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => info.setEditing(true)}>
                  {t('validationPanel.editRules')}
                </Button>
              </div>
            </>}
            results={results}
            onEntityClick={(modelId, expressId) => results.focusEntity(modelId, expressId)}
          />
        </div>
      ) : info.file ? (
        <AuthoringState info={info} models={modelsForPicker} />
      ) : (
        <div className="flex-1 min-h-0 overflow-auto p-4">
          {info.idsSummary && <IdsSummary summary={info.idsSummary} onDismiss={info.dismissIdsSummary} />}
          <InformationValidationEntry
            onOpenRuleSetFile={handleOpenRuleSetFile}
            onImportIds={handleImportIds}
            onNewRuleSet={handleNewRuleSet}
            onLoadRecent={handleLoadRecent}
            recentRuleSets={info.recentRuleSets}
            error={info.error}
          />
        </div>
      )}
      </TabsContent>
      <TabsContent value="manual" className="mt-0 flex-1 min-h-0 flex flex-col">
        <ManualValidationTab key={manualEditorKey} manual={manual} />
      </TabsContent>
    </Tabs>
    </>
  );
}

/** Persistent source switch (issue #5138's core UX ask): visible in every
 *  non-empty state so the user can move between IDS validation and
 *  Information validation without losing either side's state. */
function SourceToggle() {
  const { t } = useTranslation();
  const options: [Source, TranslationKey][] = [
    ['ids', 'validationPanel.toggle.ids'],
    ['rules', 'validationPanel.toggle.rules'],
    ['manual', 'validationPanel.toggle.manual'],
  ];
  return (
    <TabsList className="flex h-auto flex-wrap justify-start gap-1 rounded-none border-b bg-transparent px-3 py-1.5 @max-3xs/panel:gap-0 @max-3xs/panel:px-2 @max-3xs/panel:py-1">
      {options.map(([source, labelKey]) => (
        <TabsTrigger
          key={source}
          value={source}
          className="px-2 py-1 @max-3xs/panel:h-auto @max-3xs/panel:px-1 @max-3xs/panel:text-2xs @max-3xs/panel:max-w-full @max-3xs/panel:justify-start @max-3xs/panel:whitespace-normal @max-3xs/panel:text-left @max-3xs/panel:wrap-anywhere"
        >
          {t(labelKey)}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

interface AuthoringStateProps {
  info: ReturnType<typeof useInformationValidation>;
  models: RuleModelPickerModel[];
}

function AuthoringState({ info, models }: AuthoringStateProps) {
  const { t } = useTranslation();
  if (!info.file) return null;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-auto p-3" {...tourAnchor(TOUR_ANCHORS.ruleEditor)}>
        <RuleSetEditor file={info.file} onChange={info.setFile} models={models} />
      </div>
      {info.error && <p role="alert" className="px-3 pb-1 text-xs text-danger">{info.error}</p>}
      {info.idsSummary && <IdsSummary summary={info.idsSummary} onDismiss={info.dismissIdsSummary} />}
      <div className="flex items-center gap-2 p-3 border-t">
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={info.save}>
          {t('common.save')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8"
          onClick={info.exportIds}
          disabled={info.file.rules.length === 0}
        >
          {t('validationPanel.exportIds')}
        </Button>
        <div className="flex-1" />
        <Button type="button" size="sm" className="h-8" onClick={() => { void info.run(); }} disabled={info.file.rules.length === 0}>
          {t('common.run')}
        </Button>
      </div>
    </div>
  );
}

interface RunningStateProps {
  progress: ReturnType<typeof useInformationValidation>['progress'];
  totalRules: number;
  onCancel: () => void;
}

/** Exported for direct testing (`ValidationPanel.i18n.test.tsx`): the real
 *  engine run this state renders during is async and transient, so a direct
 *  mount with a hand-built progress value is how its i18n keys get covered
 *  rather than racing a live run. */
export function RunningState({ progress, totalRules, onCancel }: RunningStateProps) {
  const { t } = useTranslation();
  const ruleNumber = progress ? Math.min(progress.ruleIndex + 1, totalRules) : 0;
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="p-4 flex flex-col gap-3">
      <div className="text-sm font-medium">
        {t('validationPanel.running.rule', { current: ruleNumber, total: totalRules })}
      </div>
      <div className="text-xs text-muted-foreground">
        {t(progress?.phase === 'applicability' ? 'validationPanel.running.applicability' : 'validationPanel.running.requirements')}
      </div>
      <Progress value={percent} className="h-2" />
      <Button type="button" size="sm" variant="outline" className="h-8 w-fit" onClick={onCancel}>
        {t('common.cancel')}
      </Button>
    </div>
  );
}
