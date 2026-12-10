/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared model-selection hook and repeated option controls used across the
 * `ExportDialogShell`-hosted export dialogs (`GLB`, `KMZ`, `USD`, `Rhino`,
 * `Energy`, `CityJSON`).
 */

import { useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { AlertCircle, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export function useSelectedExportModel<T extends { id: string }>(
  models: readonly T[],
  fallbackToFirst = false,
) {
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const fallbackId = models[0]?.id ?? '';
  if (selectedModelId !== fallbackId && !models.some((m) => m.id === selectedModelId)) {
    setSelectedModelId(fallbackId);
  }
  const selectedModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? (fallbackToFirst ? models[0] : undefined),
    [models, selectedModelId, fallbackToFirst],
  );
  return { selectedModelId, setSelectedModelId, selectedModel };
}

export function ExportTriggerButton({
  label,
  icon,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & {
  label: string;
  icon?: ReactNode;
}) {
  return (
    <Button variant="outline" size="sm" {...props}>
      {icon ?? <Download className="h-4 w-4 mr-2" />}
      {label}
    </Button>
  );
}

export function ExportModelSelectRow<T extends { id: string; name: string }>({
  models,
  value,
  onValueChange,
  label,
  placeholder,
  disabled,
  maxLength = 32,
}: {
  models: readonly T[];
  value: string;
  onValueChange: (id: string) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  maxLength?: number;
}) {
  if (models.length <= 1) return null;
  return (
    <div className="flex items-center gap-4">
      <Label className="w-32">{label}</Label>
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {models.map((m) => (
            <SelectItem key={m.id} value={m.id} title={m.name}>
              {m.name.length > maxLength ? `${m.name.slice(0, maxLength)}…` : m.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function ExportSwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <Label>{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export function ExportMissingModelAlert({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <Alert>
      <AlertCircle className="h-4 w-4" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}
