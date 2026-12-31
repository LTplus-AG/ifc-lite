/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Lock } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { localised, resolved, sameValue, type PanelInput, type StoredValue, type Values } from '@/lib/param-panel/definition';
import { fieldText, labelOf, limitsText, valueText, type PanelNote, type PanelText } from '@/lib/param-panel/panel-text';
import { readDecimal, stepDecimal, toSi } from '@/lib/param-panel/quantity';
import type { LockReason } from '@/lib/param-panel/session';

/** Typing is taken over after a pause, so the start of a longer number is not reported as an error. */
const PAUSE_MS = 400;
const UNSET = 'unset';

export interface ParamInputFieldProps {
  input: PanelInput;
  values: Values;
  lock?: LockReason;
  notes: readonly PanelNote[];
  /** Id of the notes of this input. */
  notesId: string;
  /** Ids of messages at other inputs that concern this one too. */
  linkedNotes: readonly string[];
  invalid: boolean;
  text: PanelText;
  unreadable: string | undefined;
  /** `undefined` unsets the input. */
  onChange(value: StoredValue | undefined): void;
  onUnreadable(typed: string): void;
  onTyping(id: string, pending: boolean): void;
}

interface ControlProps extends Pick<ParamInputFieldProps, 'input' | 'values' | 'text' | 'unreadable' | 'onChange' | 'onUnreadable' | 'onTyping'> {
  id: string;
  labelId: string;
  describedBy?: string;
  invalid: boolean;
}

/** One input of the panel: a control, or its value and why it cannot be changed. */
export function ParamInputField(props: ParamInputFieldProps) {
  const { input, values, lock, notes, notesId, linkedNotes, invalid, text } = props;
  const id = `${notesId}-control`;
  const hintId = `${notesId}-hint`;
  const descriptionId = `${notesId}-description`;
  const labelId = `${notesId}-label`;
  const description = localised(input.description, text.locale);
  const hint = lock ? undefined : limitsText(input, text);
  const describedBy = [description && descriptionId, hint && hintId, notes.length > 0 && notesId, ...linkedNotes].filter(Boolean).join(' ') || undefined;
  const label = labelOf(input, text);
  const control = { id, labelId, describedBy, invalid, input, values, text, unreadable: props.unreadable, onChange: props.onChange, onUnreadable: props.onUnreadable, onTyping: props.onTyping };
  return (
    <div className="flex flex-col gap-1 px-3 py-1.5 text-xs" data-param-input={input.id}>
      {lock ? (
        <fieldset aria-labelledby={labelId} aria-describedby={describedBy} className="m-0 flex min-w-0 items-start gap-2 border-0 p-0">
          <span id={labelId} title={description} className="min-w-0 flex-1 break-words text-muted-foreground">{label}</span>
          <span className="min-w-0 break-words text-right text-foreground">
            {props.unreadable ?? valueText(input, resolved(input, values), text)}
            {lock === 'type' || lock === 'fault'
              ? <span className="sr-only">, {text.t(`paramPanel.lock.${lock}`)}</span>
              : <span className="block text-2xs text-muted-foreground">{text.t(`paramPanel.lock.${lock}`)}</span>}
          </span>
          <Lock aria-hidden className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
        </fieldset>
      ) : (
        <>
          <label id={labelId} htmlFor={id} title={description} className="text-muted-foreground">{label}</label>
          <Control {...control} />
          {hint && <p id={hintId} className="text-2xs text-muted-foreground">{hint}</p>}
        </>
      )}
      {description && <span id={descriptionId} className="sr-only">{description}</span>}
      <div id={notesId} aria-live="polite" className="empty:hidden">
        {notes.map((note) => <NoteLine key={note.key} note={note} />)}
      </div>
    </div>
  );
}

export function NoteLine({ note }: { note: PanelNote }) {
  return <p className={note.severity === 'warning' ? 'text-xs text-status-warn' : 'text-xs font-medium text-foreground'}>{note.text}</p>;
}

function Control(props: ControlProps) {
  const { id, labelId, describedBy, invalid, input, values, text, onChange } = props;
  const value = resolved(input, values);
  if (input.kind === 'boolean' && !input.optional) {
    return <Checkbox id={id} aria-describedby={describedBy} aria-invalid={invalid || undefined} checked={value === true} onCheckedChange={onChange} />;
  }
  if (input.kind === 'choice' || input.kind === 'boolean') {
    const choices = input.kind === 'choice' ? (input.options ?? []).map((option) => option.value) : [true, false];
    const chosen = choices.findIndex((choice) => sameValue(choice, value));
    return (
      <Select
        value={chosen >= 0 ? String(chosen) : value === undefined && input.optional ? UNSET : ''}
        onValueChange={(next) => onChange(next === UNSET ? undefined : choices[Number(next)])}
      >
        <SelectTrigger id={id} aria-labelledby={`${labelId} ${id}`} aria-describedby={describedBy} aria-invalid={invalid || undefined} className="h-8 text-xs">
          <SelectValue placeholder={valueText(input, value, text)} />
        </SelectTrigger>
        <SelectContent>
          {input.optional && <SelectItem value={UNSET} className="text-xs">{text.t('paramPanel.notSet')}</SelectItem>}
          {choices.map((choice, index) => <SelectItem key={String(choice)} value={String(index)} className="text-xs">{valueText(input, choice, text)}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }
  return <TextControl {...props} />;
}

/** The value typed text stands for; null when it is none. */
function readText(input: PanelInput, typed: string): { value: StoredValue | undefined; q?: string } | null {
  if (input.kind === 'text') return { value: typed === '' ? undefined : typed.normalize('NFC') };
  if (!typed.trim()) return { value: undefined };
  const q = readDecimal(typed);
  if (q === undefined || (input.kind === 'integer' && !/^-?\d+$/.test(q))) return null;
  const value = toSi({ q, u: input.unit ?? '1' });
  return value === undefined ? null : { value, q };
}

function TextControl({ id, describedBy, invalid, input, values, text, unreadable, onChange, onUnreadable, onTyping }: ControlProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A check can hide or lock this control before its pending text commits.
  // Release only that pending edit, leaving committed validation errors intact.
  useEffect(() => () => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    onTyping(input.id, false);
  }, [input.id, onTyping]);
  const shown = draft ?? unreadable ?? fieldText(input, values);
  const numeric = input.kind !== 'text';

  function commit(typed: string): boolean {
    clearTimeout(timer.current);
    timer.current = undefined;
    const read = readText(input, typed);
    if (!read) onUnreadable(typed);
    else if (unreadable !== undefined || !sameValue(read.value, values[input.id])) onChange(read.value);
    else onTyping(input.id, false);
    return read !== null;
  }
  const settle = () => {
    if (draft !== null && commit(draft)) setDraft(null);
  };
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter') settle();
    const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : undefined;
    const step = input.step ?? (input.kind === 'integer' ? '1' : undefined);
    const q = numeric ? readText(input, shown)?.q : undefined;
    if (!direction || step === undefined || q === undefined) return;
    event.preventDefault();
    const next = stepDecimal(q, step, direction, input.min, input.max);
    setDraft(next);
    commit(next);
  }
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id} type="text" inputMode={numeric ? (input.kind === 'integer' ? 'numeric' : 'decimal') : undefined} autoComplete="off" spellCheck={false}
        className="h-8 text-xs tabular-nums" value={shown} placeholder={text.t('paramPanel.notSet')}
        aria-describedby={describedBy} aria-invalid={invalid || undefined}
        onChange={(event) => {
          const typed = event.target.value;
          onTyping(input.id, true);
          setDraft(typed);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => commit(typed), PAUSE_MS);
        }}
        onBlur={settle} onKeyDown={onKeyDown}
      />
      {input.unit && <span className="shrink-0 text-muted-foreground">{input.unit === 'deg' ? '°' : input.unit}</span>}
    </div>
  );
}
