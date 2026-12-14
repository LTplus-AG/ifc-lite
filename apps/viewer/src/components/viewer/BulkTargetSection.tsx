/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Target picker for `BulkPropertyEditor`: the source select, the query model selector,
 * the live match count, and the query filter editor.
 */

import { Spinner } from '@/components/ui/spinner';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { FilterGroupEditor, type FilterGroupEditorProps, type FilterGroupEditorState } from './FilterGroupEditor';
import type { BulkTargetSource } from './bulk-targets';

export interface BulkTargetSectionProps {
  targetSource: BulkTargetSource;
  onTargetSourceChange: (source: BulkTargetSource) => void;
  selectedModelId: string;
  onSelectedModelChange: (modelId: string) => void;
  modelList: FilterGroupEditorProps['models'];
  liveMatchCount: number;
  isComputing: boolean;
  queryError: string | null;
  isExecuting: boolean;
  queryFilterState: FilterGroupEditorState;
  onQueryFilterChange: FilterGroupEditorProps['onChange'];
  schemaVersion: FilterGroupEditorProps['schemaVersion'];
}

export function BulkTargetSection({
  targetSource, onTargetSourceChange, selectedModelId, onSelectedModelChange, modelList, liveMatchCount,
  isComputing, queryError, isExecuting, queryFilterState, onQueryFilterChange, schemaVersion,
}: BulkTargetSectionProps) {
  const { t, locale } = useTranslation();
  const matchedBadge = (spinner: boolean) => (
    <Badge variant={liveMatchCount ? 'default' : 'secondary'}>
      {spinner && <Spinner size="xs" className="mr-1" />}
      {t('bulkPropertyEditor.matched', { count: liveMatchCount, countDisplay: formatLocaleNumber(locale, liveMatchCount) })}
    </Badge>
  );

  return (
    <>
      <div className="space-y-2">
        <Label className="text-sm font-medium">{t('bulkPropertyEditor.targetSource')}</Label>
        <Select value={targetSource} onValueChange={(value) => onTargetSourceChange(value as BulkTargetSource)}>
          <SelectTrigger aria-label={t('bulkPropertyEditor.targetSource')}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="selection">{t('bulkPropertyEditor.sourceSelection')}</SelectItem>
            <SelectItem value="search">{t('bulkPropertyEditor.sourceSearch')}</SelectItem>
            <SelectItem value="query">{t('bulkPropertyEditor.sourceQuery')}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Model selector */}
      {targetSource === 'query' && <Field label={t('common.model')}>
        <Select value={selectedModelId} onValueChange={onSelectedModelChange}>
          <SelectTrigger>
            <SelectValue placeholder={t('bulkPropertyEditor.selectModel')} />
          </SelectTrigger>
          <SelectContent>
            {modelList.map((m) => (
              <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>}

      <Separator />

      {targetSource === 'query' && <div className="space-y-3">
        <div className="flex items-center gap-2">
          {matchedBadge(isComputing)}
          {queryError && <span role="alert" className="text-sm text-destructive">{queryError}</span>}
        </div>
        {isExecuting ? <p className="text-xs text-muted-foreground">{t('bulkPropertyEditor.applying')}</p> : <FilterGroupEditor
          groups={queryFilterState.groups}
          activeGroup={queryFilterState.activeGroup}
          onChange={onQueryFilterChange}
          models={modelList}
          optionModelId={selectedModelId === '__legacy__' ? undefined : selectedModelId}
          schemaVersion={schemaVersion}
        />}
      </div>}

      {targetSource !== 'query' && matchedBadge(false)}
    </>
  );
}
