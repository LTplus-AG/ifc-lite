/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Data validation entry cards' one pattern (#8802 R3a): a heading with
 * its glyph, one line of explanation, and a single row of actions whose
 * first button is the card's main way in. Shared by the IDS, Information
 * and Manual validation cards so sibling cards never lay the same kind of
 * controls out differently.
 */

import { useRef, type ReactNode } from 'react';
import { FileJson } from 'lucide-react';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { PlainButton } from '@/components/ui/plain-button';
import { Button } from '@/components/ui/button';

/** One entry card's heading and explanation, shared by all three cards (#8802). */
export function EntryHeading({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="flex shrink-0 text-muted-foreground [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
        <h3 className="min-w-0 text-sm font-semibold">{title}</h3>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
    </>
  );
}

/** Text-link button paired with a hidden file input that resets after each selection. */
export function EntryFileLink({
  label, accept, testId, onSelect,
}: {
  label: string;
  accept: string;
  testId?: string;
  onSelect: (file: File) => unknown;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className={ENTRY_LINK} onClick={() => inputRef.current?.click()}>
        {label}
      </Button>
      <HiddenFileInput
        ref={inputRef}
        accept={accept}
        data-testid={testId}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void onSelect(file);
        }}
      />
    </>
  );
}

/** "Recent" file list shared by the Information and Manual validation entry cards. */
export function RecentEntryList<T extends { name: string }>({
  heading, entries, onLoad,
}: {
  heading: string;
  entries: readonly T[];
  onLoad: (entry: T) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="mt-3">
      <h4 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">{heading}</h4>
      <ul className="flex flex-col gap-1">
        {entries.map((entry) => (
          <li key={entry.name}>
            <PlainButton row
              className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs hover:bg-muted/60 truncate"
              onClick={() => onLoad(entry)}
            >
              <FileJson className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{entry.name}</span>
            </PlainButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The row of a card's actions: the first (with its glyph) is the card's main way in; the rest are quieter text buttons. */
export const ENTRY_ACTIONS = 'mt-3 flex flex-wrap items-center gap-x-3 gap-y-1';
export const ENTRY_BUTTON = 'h-7 gap-1 px-2 text-xs';
/** A secondary entry action as a text link (IFClite `ifl-btn--text`): no
 *  padding, so a wrapped link lines up with the button edge above it. */
const ENTRY_LINK = 'h-7 px-0 text-xs underline decoration-line-strong underline-offset-4 hover:bg-transparent hover:decoration-foreground';
