/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Edit" in the properties: marks every value that can be changed, with a frame and its pencil.
 * Changing a value never depends on it: a click on the value opens it either way, and the
 * pencil of a row also shows under the pointer, with keyboard focus and on a touch screen.
 */

import { createContext, useContext } from 'react';
import { PenLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

interface EditMarks { shown: boolean; toggle: () => void }
export const EditMarksContext = createContext<EditMarks>({ shown: false, toggle: () => {} });

/** The word at the head of the properties. */
export function EditMarksButton() {
  const { t } = useTranslation();
  const { shown, toggle } = useContext(EditMarksContext);
  return (
    <Button variant="toggle" size="sm" aria-pressed={shown} title={t('propertyEditor.edit.title')} className="h-6 shrink-0 gap-1 px-2 text-xs" onClick={toggle}>
      <PenLine className="h-3 w-3" aria-hidden="true" />
      {t('propertyEditor.edit.label')}
    </Button>
  );
}

/** Classes of an editable value and of its pencil, in a row that is a `group/edit`. */
export function useEditMarks(): { value: string; pencil: string } {
  const { shown } = useContext(EditMarksContext);
  return {
    value: shown ? 'rounded-sm outline-1 outline-offset-2 outline-border' : '',
    pencil: shown ? 'text-foreground' : 'text-ink-3 opacity-0 transition-opacity group-hover/edit:opacity-100 group-hover/edit:text-foreground focus-visible:opacity-100 focus-visible:text-foreground [@media(hover:none)]:opacity-100',
  };
}
