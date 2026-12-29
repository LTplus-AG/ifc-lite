/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A titled group of controls inside a Settings section, and one labelled
 *  row in it. Shared so every section reads the same. */

import type { ReactNode } from 'react';
import { Radio } from '@/components/ui/radio';
import { ACTIVE_STATE_CLASS } from '@/components/ui/active-state';

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
      <div className="space-y-3 rounded-md border p-3">{children}</div>
    </section>
  );
}

export function SettingsRow({ label, hint, hintRole, htmlFor, icon, compactChoice = false, children }: {
  label: string;
  hint?: string;
  /** `status` when the hint reports the outcome of an action, so it is announced. */
  hintRole?: 'status';
  /** The control's id, so clicking the label focuses / toggles it. Omit for
   *  a `SettingsChoice`, which names itself with its own legend. */
  htmlFor?: string;
  /** Decorative; the label carries the meaning. */
  icon?: ReactNode;
  /** Keep short choices beside their label, wrapping long translations. */
  compactChoice?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={compactChoice
      ? 'flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-4'
      : 'flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center sm:gap-4'}>
      <div className="flex min-w-0 items-start gap-2">
        {icon && <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true">{icon}</span>}
        <div className="min-w-0">
          {htmlFor
            ? <label htmlFor={htmlFor} className="text-sm">{label}</label>
            : <span className="text-sm" aria-hidden="true">{label}</span>}
          {hint && <p role={hintRole} className="text-xs text-muted-foreground">{hint}</p>}
        </div>
      </div>
      <div className="max-w-full shrink-0">{children}</div>
    </div>
  );
}

/** A small exclusive choice: native radio inputs drawn as a segmented
 *  control, so keyboard arrows and screen readers work as for any radio set. */
export function SettingsChoice<T extends string>({ id, label, value, options, onChange }: {
  id: string;
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset id={id} className="inline-flex max-w-full flex-wrap rounded-md border p-0.5">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={`inline-flex cursor-pointer items-center justify-center rounded px-2.5 py-1 text-xs max-sm:min-h-11 max-sm:min-w-11 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
            value === option.value ? ACTIVE_STATE_CLASS : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <Radio
            name={id}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only size-px"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
