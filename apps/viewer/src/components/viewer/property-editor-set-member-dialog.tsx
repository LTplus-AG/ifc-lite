/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared schema-aware dialog shell for `NewPropertyDialog` and
 * `AddQuantityDialog` (#5812): standard-vs-custom set picker, schema member
 * suggestions with custom fallback, and labelled `Field` bindings.
 */

import { useState, useCallback, useMemo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useDialogOpen, type DialogControl } from './useDialogOpen';
import { Badge } from '@/components/ui/badge';
import { useTranslation } from '@/i18n';
import { EDIT_TOOL_CLS } from './PropertyEditor';

export interface SchemaSetOption {
  name: string;
  description: string;
}

export interface SchemaMemberOption {
  name: string;
  description: string;
}

export interface SchemaSetMemberDialogProps<TSet extends SchemaSetOption, TMember extends SchemaMemberOption> {
  /** Opened from elsewhere, such as a menu: no button of its own. */
  control?: DialogControl;
  triggerLabel: string;
  triggerIcon: ReactNode;
  titleIcon: ReactNode;
  title: string;
  description: string;
  availableHint?: string;
  setLabel: string;
  customSetPlaceholder: string;
  selectSetPlaceholder: string;
  standardGroupLabel: string;
  memberLabel: string;
  selectMemberPlaceholder: string;
  customMemberPlaceholder: string;
  exampleMemberPlaceholder: string;
  validSets: readonly TSet[];
  existingSets: readonly string[];
  getMembersForSet: (setName: string) => readonly TMember[];
  formatSetDescription: (set: TSet) => string;
  formatMemberBadge: (member: TMember) => string;
  formatMemberDescription: (member: TMember) => string;
  onSelectMember?: (member: TMember, setValue: (next: string) => void) => void;
  onReset?: () => void;
  onSubmit: (submission: { effectiveSetName: string; effectiveMemberName: string; value: string }) => boolean;
  afterSetField?: (effectiveSetName: string) => ReactNode;
  extraFields?: ReactNode;
  renderValueField: (ctx: { value: string; setValue: (next: string) => void; memberName: string }) => ReactNode;
}

export function SchemaSetMemberDialog<TSet extends SchemaSetOption, TMember extends SchemaMemberOption>({
  control,
  triggerLabel,
  triggerIcon,
  titleIcon,
  title,
  description,
  availableHint,
  setLabel,
  customSetPlaceholder,
  selectSetPlaceholder,
  standardGroupLabel,
  memberLabel,
  selectMemberPlaceholder,
  customMemberPlaceholder,
  exampleMemberPlaceholder,
  validSets,
  existingSets,
  getMembersForSet,
  formatSetDescription,
  formatMemberBadge,
  formatMemberDescription,
  onSelectMember,
  onReset,
  onSubmit,
  afterSetField,
  extraFields,
  renderValueField,
}: SchemaSetMemberDialogProps<TSet, TMember>) {
  const { t } = useTranslation();

  const { open, setOpen } = useDialogOpen(control);
  const [setName, setSetName] = useState('');
  const [isCustomSet, setIsCustomSet] = useState(false);
  const [customSetName, setCustomSetName] = useState('');
  const [memberName, setMemberName] = useState('');
  const [customMemberName, setCustomMemberName] = useState('');
  const [value, setValue] = useState('');

  const { existingStandardSets, availableStandardSets } = useMemo(() => {
    const existing: TSet[] = [];
    const available: TSet[] = [];
    for (const def of validSets) {
      if (existingSets.includes(def.name)) existing.push(def);
      else available.push(def);
    }
    return { existingStandardSets: existing, availableStandardSets: available };
  }, [validSets, existingSets]);

  const existingCustomSets = useMemo(
    () => existingSets.filter((name) => !existingStandardSets.some((d) => d.name === name)),
    [existingSets, existingStandardSets],
  );

  const memberSuggestions = useMemo(
    () => (!setName || isCustomSet ? [] : getMembersForSet(setName)),
    [setName, isCustomSet, getMembersForSet],
  );

  const effectiveSetName = isCustomSet ? customSetName : setName;
  const effectiveMemberName = memberName || customMemberName;

  const resetForm = useCallback(() => {
    setSetName('');
    setCustomSetName('');
    setMemberName('');
    setCustomMemberName('');
    setValue('');
    setIsCustomSet(false);
    onReset?.();
  }, [onReset]);

  const handleMemberSelect = useCallback(
    (name: string) => {
      setMemberName(name);
      setCustomMemberName('');
      const match = memberSuggestions.find((m) => m.name === name);
      if (match) onSelectMember?.(match, setValue);
    },
    [memberSuggestions, onSelectMember],
  );

  const handleSubmit = useCallback(() => {
    if (!effectiveSetName || !effectiveMemberName) return;
    if (!onSubmit({ effectiveSetName, effectiveMemberName, value })) return;
    resetForm();
    setOpen(false);
  }, [effectiveSetName, effectiveMemberName, value, onSubmit, resetForm, setOpen]);

  const setToggle = (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 px-2 text-2xs"
      onClick={() => {
        setIsCustomSet(!isCustomSet);
        setSetName('');
        setCustomSetName('');
        setMemberName('');
        setCustomMemberName('');
      }}
    >
      {isCustomSet ? t('propertyEditor.shared.useStandard') : t('propertyEditor.shared.customName')}
    </Button>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) resetForm(); }}>
      {!control && <DialogTrigger asChild>
        <IconButton label={triggerLabel} className={EDIT_TOOL_CLS}>
          {triggerIcon}
        </IconButton>
      </DialogTrigger>}
      <DialogContent onCloseAutoFocus={control?.onCloseAutoFocus} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {titleIcon}
            {title}
          </DialogTitle>
          <DialogDescription>
            {description}
            {availableHint && (
              <span className="block mt-1 text-foreground">{availableHint}</span>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-4">
          <div className="space-y-2">
            {isCustomSet ? (
              <Field label={setLabel} labelAction={setToggle}>
                <Input
                  value={customSetName}
                  onChange={(e) => setCustomSetName(e.target.value)}
                  placeholder={customSetPlaceholder}
                  className="font-mono text-sm"
                />
              </Field>
            ) : (
              <Field label={setLabel} labelAction={setToggle}>
                <Select value={setName} onValueChange={(v) => { setSetName(v); setMemberName(''); setCustomMemberName(''); setValue(''); }}>
                  <SelectTrigger className="font-mono text-sm">
                    <SelectValue placeholder={selectSetPlaceholder} />
                  </SelectTrigger>
                  <SelectContent>
                    {existingStandardSets.length > 0 && (
                      <>
                        <div className="px-2 py-1.5 text-2xs font-bold uppercase tracking-wider text-muted-foreground">
                          {t('propertyEditor.shared.onElement')}
                        </div>
                        {existingStandardSets.map((def) => (
                          <SelectItem key={def.name} value={def.name}>
                            <div className="flex items-center gap-2">
                              <span>{def.name}</span>
                              <Badge variant="secondary" className="h-4 px-1 text-2xs">{t('propertyEditor.shared.existing')}</Badge>
                            </div>
                          </SelectItem>
                        ))}
                      </>
                    )}
                    {existingCustomSets.length > 0 && (
                      <>
                        <div className="px-2 py-1.5 text-2xs font-bold uppercase tracking-wider text-muted-foreground">
                          {t('propertyEditor.shared.existingCustom')}
                        </div>
                        {existingCustomSets.map((name) => (
                          <SelectItem key={name} value={name}>
                            <span>{name}</span>
                          </SelectItem>
                        ))}
                      </>
                    )}
                    {availableStandardSets.length > 0 && (
                      <>
                        <div className="px-2 py-1.5 text-2xs font-bold uppercase tracking-wider text-foreground">
                          {standardGroupLabel}
                        </div>
                        {availableStandardSets.map((def) => (
                          <SelectItem key={def.name} value={def.name}>
                            <div className="flex flex-col">
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{def.name}</span>
                                <Badge variant="outline" className="h-4 px-1 text-2xs border-line-strong text-foreground">{t('propertyEditor.shared.new')}</Badge>
                              </div>
                              <span className="text-2xs text-muted-foreground">{formatSetDescription(def)}</span>
                            </div>
                          </SelectItem>
                        ))}
                      </>
                    )}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {afterSetField?.(effectiveSetName)}
          </div>

          <div className="space-y-2">
            {memberSuggestions.length > 0 ? (
              <div className="space-y-2">
                <Field label={memberLabel}>
                  <Select value={memberName} onValueChange={handleMemberSelect}>
                    <SelectTrigger className="font-mono text-sm">
                      <SelectValue placeholder={selectMemberPlaceholder} />
                    </SelectTrigger>
                    <SelectContent>
                      {memberSuggestions.map((item) => (
                        <SelectItem key={item.name} value={item.name}>
                          <div className="flex flex-col">
                            <div className="flex items-center gap-2">
                              <span className="font-medium">{item.name}</span>
                              <Badge variant="secondary" className="h-4 px-1 text-2xs">{formatMemberBadge(item)}</Badge>
                            </div>
                            <span className="text-2xs text-muted-foreground">{formatMemberDescription(item)}</span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {!memberName && (
                  <Field label={memberLabel} labelClassName="sr-only">
                    <Input
                      value={customMemberName}
                      onChange={(e) => setCustomMemberName(e.target.value)}
                      placeholder={customMemberPlaceholder}
                      className="font-mono text-sm"
                    />
                  </Field>
                )}
              </div>
            ) : (
              <Field label={memberLabel}>
                <Input
                  value={customMemberName}
                  onChange={(e) => setCustomMemberName(e.target.value)}
                  placeholder={exampleMemberPlaceholder}
                  className="font-mono text-sm"
                />
              </Field>
            )}
          </div>

          {extraFields}
          {renderValueField({ value, setValue, memberName })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setOpen(false); resetForm(); }}>
            {t('common.cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={!effectiveSetName || !effectiveMemberName}>
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
