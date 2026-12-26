/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast-store';
import { RangeInput } from '@/components/ui/range-input';
import { useTranslation } from '@/i18n';
import { PHOTOREAL_MAX_HDRI_BYTES, clearPhotorealHdri, setPhotorealHdri } from '@/lib/photoreal/photoreal-settings-store';
import { cn } from '@/lib/utils';

export function SettingSelect<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-2xs uppercase tracking-wider text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={(next) => {
        const option = options.find((entry) => entry.value === next);
        if (option) onChange(option.value);
      }}>
        <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function Slider({ label, value, neutral, range, step, format, resetTitle, onChange }: {
  label: string;
  value: number;
  neutral: number;
  range: readonly [number, number];
  step: number;
  format: (value: number) => string;
  resetTitle: string;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <span className="flex flex-wrap items-center justify-between gap-x-2 text-2xs uppercase tracking-wider text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        <Button
          type="button" variant="ghost" size="sm"
          onClick={() => onChange(neutral)}
          title={resetTitle}
          aria-label={resetTitle}
          className={cn('h-auto p-0 tabular-nums normal-case transition-colors', value !== neutral && 'text-foreground hover:text-primary')}
        >
          {format(value)}
        </Button>
      </span>
      <RangeInput
        id={id}
        min={range[0]}
        max={range[1]}
        step={step}
        value={value}
        aria-valuetext={format(value)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export function SettingSwitch({ label, hint, checked, onChange }: {
  label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 cursor-pointer" title={hint}>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
      <span className="flex min-w-0 flex-col">
        <span className="text-foreground">{label}</span>
        {hint && <span className="text-2xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

export function NumberField({ label, value, range, unit, onChange }: {
  label: string; value: number; range: readonly [number, number]; unit: string; onChange: (value: number) => void;
}) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-2xs uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className="flex items-center gap-1">
        <Input
          type="number"
          min={range[0]}
          max={range[1]}
          step={0.1}
          value={value}
          onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) onChange(v); }}
          className="w-20 bg-muted/40 rounded px-1.5 py-0.5 border text-right tabular-nums text-foreground"
        />
        <span className="text-muted-foreground">{unit}</span>
      </span>
    </label>
  );
}

/** Upload a Radiance `.hdr` environment, or clear the stored one. */
export function HdriPicker({ name }: { name: string | null }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File) => {
    setBusy(true);
    try {
      const refusal = await setPhotorealHdri(file.name, file);
      if (refusal === 'too-large') toast.error(t('renderPanel.light.hdriTooLarge', { size: PHOTOREAL_MAX_HDRI_BYTES / (1024 * 1024) }));
      else if (refusal === 'not-radiance') toast.error(t('renderPanel.light.hdriNotRadiance'));
    } catch (error) {
      console.error('[photoreal] HDRI file read failed', error);
      toast.error(t('ribbon.view.renderFailed', { reason: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={cn('grow basis-24 min-w-0 truncate', name ? 'text-foreground' : 'text-muted-foreground')} title={name ?? undefined}>
        {name ?? t('renderPanel.light.hdriNone')}
      </span>
      <HiddenFileInput
        ref={input}
        accept=".hdr,image/vnd.radiance"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void pick(file); }}
      />
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()} className="gap-1">
        <Upload className="h-3.5 w-3.5" />
        {name ? t('renderPanel.light.hdriReplace') : t('renderPanel.light.hdriUpload')}
      </Button>
      {name && (
        <IconButton disabled={busy} label={t('renderPanel.light.hdriClear')} className="h-6 w-6" onClick={() => { void clearPhotorealHdri(); }}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
      )}
    </div>
  );
}
