/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Target model picker, CSV drag-and-drop file input, and top-level error alert
 * split out of `DataConnector.tsx`.
 */

import { useCallback, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { AlertCircle, FileSpreadsheet, Upload } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';

interface DataConnectorUploadSectionProps {
  modelList: Array<{ id: string; name: string }>;
  selectedModelId: string;
  hasConnector: boolean;
  fileName: string;
  error: string | null;
  onModelChange: (modelId: string) => void;
  onFileSelect: (e: ChangeEvent<HTMLInputElement>) => void;
}

export function DataConnectorUploadSection({
  modelList,
  selectedModelId,
  hasConnector,
  fileName,
  error,
  onModelChange,
  onFileSelect,
}: DataConnectorUploadSectionProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const file = e.dataTransfer.files[0];
    if (!file || !file.name.endsWith('.csv')) return;

    // Reuse the same file-reading logic via a synthetic event
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    if (fileInputRef.current) {
      fileInputRef.current.files = dataTransfer.files;
      fileInputRef.current.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, []);

  return (
    <>
      {/* Model selector */}
      <div className="space-y-2">
        <Label className="text-sm font-medium">{t('dataConnector.targetModelLabel')}</Label>
        <Select value={selectedModelId} onValueChange={onModelChange}>
          <SelectTrigger>
            <SelectValue placeholder={t('dataConnector.selectModelPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {modelList.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedModelId && !hasConnector && (
          <p className="text-xs text-warn">
            {t('dataConnector.mutationViewUnavailableNote')}
          </p>
        )}
      </div>

      {/* File Upload - Drag and Drop Zone */}
      <div className="space-y-2">
        <Label className="text-sm font-medium">{t('dataConnector.csvFileLabel')}</Label>
        <HiddenFileInput
          ref={fileInputRef}
          accept=".csv"
          onChange={onFileSelect}
        />
        {!fileName ? (
          <PlainButton
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 cursor-pointer ${
              isDragging
                ? 'border-primary bg-primary/5'
                : 'border-muted-foreground/25 hover:border-muted-foreground/50 hover:bg-muted/50'
            }`}
          >
            <Upload className={`h-8 w-8 ${isDragging ? 'text-primary' : 'text-muted-foreground'}`} />
            <span className="text-center">
              <span className="block text-sm font-medium">
                {isDragging ? t('dataConnector.dropHereText') : t('dataConnector.dragDropText')}
              </span>
              <span className="block text-xs text-muted-foreground mt-1">
                {t('dataConnector.clickToBrowseText')}
              </span>
            </span>
          </PlainButton>
        ) : (
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="gap-1.5">
              <FileSpreadsheet className="h-3 w-3" />
              {fileName}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              {t('dataConnector.changeFileButton')}
            </Button>
          </div>
        )}
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>{t('common.error')}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">
            {error}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
