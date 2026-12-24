/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The document's "…" menu (#4594): rename, duplicate, delete, and the
 * `.ifclite-document.json` file — the template you re-open on the next
 * revision of the model. Same shape as the dashboard menu.
 */
import { useRef } from 'react';
import { Copy, Download, MoreHorizontal, Pencil, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { toast } from '@/components/ui/toast';
import { DOCUMENT_FILE_SUFFIX, exportDocument, copyDocumentBlock, freshDocumentId } from '@/lib/document/persistence';
import { importDocument } from '@/lib/document/document-file';
import { refusalFrom, shownRefusal } from '@/lib/refusal';
import { useTranslation } from '@/i18n';
import type { DocumentSpec } from '@/lib/document/types';

export interface DocumentMenuProps {
  document: DocumentSpec | null;
  onUpsert: (document: DocumentSpec) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onActivate: (id: string) => void;
}

export function DocumentMenu({ document, onUpsert, onDelete, onActivate }: DocumentMenuProps) {
  const fileInput = useRef<HTMLInputElement | null>(null);
  const { t } = useTranslation();
  const { promptDialog } = useDialogs();

  const rename = async (): Promise<void> => {
    if (!document) return;
    const name = (await promptDialog({ description: t('documentMenu.namePrompt'), defaultValue: document.name }))?.trim();
    if (name && name !== document.name) await onUpsert({ ...document, name });
  };
  const duplicate = async (): Promise<void> => {
    if (!document) return;
    const copy: DocumentSpec = { ...document, id: freshDocumentId(), name: t('documentMenu.copySuffix', { name: document.name }), blocks: document.blocks.map(copyDocumentBlock) };
    await onUpsert(copy);
    onActivate(copy.id);
  };
  const onImportFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const imported = await importDocument(file);
      await onUpsert(imported);
      onActivate(imported.id);
      toast.success(t('documentMenu.imported', { name: imported.name }));
    } catch (err) {
      toast.error(t('documentMenu.importFailedWithReason', { reason: shownRefusal(refusalFrom(err), t) }));
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" aria-label={t('documentMenu.actions')} title={t('documentMenu.actionsTitle')}>
            <MoreHorizontal className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48 text-xs">
          <DropdownMenuItem disabled={!document} onSelect={rename}><Pencil className="h-3.5 w-3.5 mr-2" />{t('common.rename')}</DropdownMenuItem>
          <DropdownMenuItem disabled={!document} onSelect={duplicate}><Copy className="h-3.5 w-3.5 mr-2" />{t('common.duplicate')}</DropdownMenuItem>
          <DropdownMenuItem disabled={!document} onSelect={() => document && onDelete(document.id)}><Trash2 className="h-3.5 w-3.5 mr-2" />{t('common.delete')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!document} onSelect={() => document && exportDocument(document)}><Download className="h-3.5 w-3.5 mr-2" />{t('documentMenu.exportTemplate')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => fileInput.current?.click()}><Upload className="h-3.5 w-3.5 mr-2" />{t('documentMenu.importTemplate')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <HiddenFileInput
        ref={fileInput}
        accept={`${DOCUMENT_FILE_SUFFIX},.json`}
        data-document-import
        onChange={(e) => {
          void onImportFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </>
  );
}
